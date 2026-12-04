import { detectDominantEol, extractBodyBounds } from './chapterSplit'
import { dirname, resolvePath, splitFragment } from './path'
import { collectDocumentIds } from './references'
import type { EpubArchive, EpubPackage } from './types'

/**
 * Zero-dependency EPUB 3 footnote & endnote engine: namespace guard, bidirectional insertion,
 * legacy-book compatible scanning, in-place body updates, safe reference removal, and single-chapter
 * or book-wide sequential renumbering.
 * See ADR 2026-12-04-epub3-footnote-workflow.
 */

export const EPUB_OPS_NS = 'http://www.idpf.org/2007/ops'

export type FootnoteNumberStyle = 'bracket' | 'plain' | 'circled' | 'asterisk'

export const FOOTNOTE_NUMBER_STYLES: ReadonlyArray<{
  id: FootnoteNumberStyle
  label: string
  example: string
}> = [
  { id: 'bracket', label: '方括号数字', example: '[1]' },
  { id: 'plain', label: '纯数字上标', example: '1' },
  { id: 'circled', label: '带圈数字', example: '①' },
  { id: 'asterisk', label: '星号标记', example: '*' },
]

export interface ScannedFootnote {
  /** 1-based ordinal in document order. */
  index: number
  /** The `id` attribute of the inline `<a epub:type="noteref">` (may be null on legacy books). */
  refId: string | null
  /** Target definition `id` (fragment without `#`). */
  defId: string
  /** Raw `href` value on the inline reference link. */
  href: string
  /** Resolved target archive path when `chapterPath` is supplied (null for same-file `#id`). */
  targetPath: string | null
  /** Visible text label inside the reference link (e.g. `[1]`). */
  label: string
  /** Whether the definition lives inside this chapter and can be edited in place. */
  editableInChapter: boolean
  /** Plain-text body of the footnote definition (backlink stripped), or null if external/missing. */
  bodyText: string | null
}

const CIRCLED_DIGITS = [
  '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳',
  '㉑', '㉒', '㉓', '㉔', '㉕', '㉖', '㉗', '㉘', '㉙', '㉚',
  '㉛', '㉜', '㉝', '㉞', '㉟', '㊱', '㊲', '㊳', '㊴', '㊵',
  '㊶', '㊷', '㊸', '㊹', '㊺', '㊻', '㊼', '㊽', '㊾', '㊿',
]

export function isFootnoteNumberStyle(value: string): value is FootnoteNumberStyle {
  return value === 'bracket' || value === 'plain' || value === 'circled' || value === 'asterisk'
}

/** Formats a 1-based footnote ordinal into `[1]`, `1`, `①`, or `*` / `**` / `***`. */
export function formatFootnoteLabel(index: number, style: FootnoteNumberStyle = 'bracket'): string {
  const n = Math.max(1, Math.floor(index))
  switch (style) {
    case 'plain':
      return String(n)
    case 'circled':
      return CIRCLED_DIGITS[n - 1] ?? `(${n})`
    case 'asterisk':
      return n <= 3 ? '*'.repeat(n) : `*${n}`
    case 'bracket':
    default:
      return `[${n}]`
  }
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
}

function stripTags(html: string): string {
  return decodeXmlEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function extractAttr(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  if (!match) return null
  return decodeXmlEntities(match[1] ?? match[2] ?? '')
}

function skipQuoted(text: string, start: number, quote: string): number {
  let index = start + 1
  while (index < text.length && text[index] !== quote) index += 1
  return index < text.length ? index + 1 : text.length
}

function readTagEnd(xml: string, start: number): { end: number; selfClosing: boolean } {
  let index = start
  while (index < xml.length) {
    const ch = xml[index]
    if (ch === '"' || ch === "'") {
      index = skipQuoted(xml, index, ch)
      continue
    }
    if (ch === '>') {
      let prev = index - 1
      while (prev > start && /\s/.test(xml[prev] ?? '')) prev -= 1
      return { end: index + 1, selfClosing: xml[prev] === '/' }
    }
    index += 1
  }
  return { end: xml.length, selfClosing: false }
}

/**
 * Ensures the root `<html ...>` element declares `xmlns:epub="http://www.idpf.org/2007/ops"`.
 * Without it, inserting `epub:type="noteref"` breaks strict XML well-formedness on chapters
 * created by `createEmptyEpub` or EPUB 2 exports. See ADR 2026-12-04-epub3-footnote-workflow.
 */
export function ensureEpubNamespace(xhtml: string): string {
  const htmlMatch = /<html\b([^>]*)>/i.exec(xhtml)
  if (!htmlMatch || htmlMatch.index === undefined) return xhtml
  const attrs = htmlMatch[1] ?? ''
  if (/\bxmlns:epub\s*=/i.test(attrs)) return xhtml
  const insertAt = htmlMatch.index + '<html'.length + attrs.length
  return `${xhtml.slice(0, insertAt)} xmlns:epub="${EPUB_OPS_NS}"${xhtml.slice(insertAt)}`
}

interface ElementSpan {
  tag: string
  start: number
  openEnd: number
  closeStart: number
  end: number
  openTag: string
  innerXml: string
}

/** Finds the outermost matching element span whose opening tag has `id="<targetId>"` (or `xml:id`). */
function findElementById(xml: string, targetId: string): ElementSpan | null {
  const escapedId = targetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const idAttrPattern = new RegExp(`\\b(?:xml:)?id\\s*=\\s*(?:"${escapedId}"|'${escapedId}')`, 'i')

  let index = 0
  while (index < xml.length) {
    if (xml.startsWith('<!--', index)) {
      const end = xml.indexOf('-->', index + 4)
      index = end >= 0 ? end + 3 : xml.length
      continue
    }
    if (xml.startsWith('<![CDATA[', index)) {
      const end = xml.indexOf(']]>', index + 9)
      index = end >= 0 ? end + 3 : xml.length
      continue
    }
    if (xml[index] !== '<') {
      index += 1
      continue
    }
    if (xml.startsWith('</', index) || xml.startsWith('<?', index) || xml.startsWith('<!', index)) {
      const tag = readTagEnd(xml, index + 2)
      index = tag.end
      continue
    }
    const openMatch = /^<([A-Za-z_][\w:.-]*)(?=[\s/>])/.exec(xml.slice(index))
    if (!openMatch?.[1]) {
      index += 1
      continue
    }
    const tagName = openMatch[1]
    const lowerTag = tagName.toLowerCase()
    const tagInfo = readTagEnd(xml, index + 1 + tagName.length)
    const openTag = xml.slice(index, tagInfo.end)

    if (!idAttrPattern.test(openTag)) {
      index = tagInfo.end
      continue
    }

    if (tagInfo.selfClosing) {
      return {
        tag: lowerTag,
        start: index,
        openEnd: tagInfo.end,
        closeStart: tagInfo.end,
        end: tagInfo.end,
        openTag,
        innerXml: '',
      }
    }

    let depth = 1
    let cursor = tagInfo.end
    while (cursor < xml.length && depth > 0) {
      if (xml.startsWith('<!--', cursor)) {
        const end = xml.indexOf('-->', cursor + 4)
        cursor = end >= 0 ? end + 3 : xml.length
        continue
      }
      if (xml.startsWith('<![CDATA[', cursor)) {
        const end = xml.indexOf(']]>', cursor + 9)
        cursor = end >= 0 ? end + 3 : xml.length
        continue
      }
      if (xml[cursor] !== '<') {
        cursor += 1
        continue
      }
      if (xml.startsWith('</', cursor)) {
        const closeMatch = /^<\/([A-Za-z_][\w:.-]*)\s*>/.exec(xml.slice(cursor))
        if (closeMatch?.[1]) {
          if (closeMatch[1].toLowerCase() === lowerTag) {
            depth -= 1
            if (depth === 0) {
              return {
                tag: lowerTag,
                start: index,
                openEnd: tagInfo.end,
                closeStart: cursor,
                end: cursor + closeMatch[0].length,
                openTag,
                innerXml: xml.slice(tagInfo.end, cursor),
              }
            }
          }
          cursor += closeMatch[0].length
          continue
        }
      }
      const nestedOpen = /^<([A-Za-z_][\w:.-]*)(?=[\s/>])/.exec(xml.slice(cursor))
      if (nestedOpen?.[1]) {
        const nestedTag = readTagEnd(xml, cursor + 1 + nestedOpen[1].length)
        if (!nestedTag.selfClosing && nestedOpen[1].toLowerCase() === lowerTag) depth += 1
        cursor = nestedTag.end
        continue
      }
      cursor += 1
    }
    return null
  }
  return null
}

/** Finds `<section ... epub:type="footnotes" ...>...</section>` inside `<body>`. */
function findFootnotesSection(xml: string): ElementSpan | null {
  const sectionPattern = /<section\b[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = sectionPattern.exec(xml)) !== null) {
    const openTag = match[0]
    const epubType = extractAttr(openTag, 'epub:type') ?? ''
    const classAttr = extractAttr(openTag, 'class') ?? ''
    if (!/\bfootnotes\b/i.test(epubType) && !/\bfootnotes\b/i.test(classAttr)) continue
    const start = match.index
    const openEnd = start + openTag.length
    let depth = 1
    let cursor = openEnd
    while (cursor < xml.length && depth > 0) {
      if (xml.startsWith('<!--', cursor)) {
        const end = xml.indexOf('-->', cursor + 4)
        cursor = end >= 0 ? end + 3 : xml.length
        continue
      }
      if (xml[cursor] !== '<') {
        cursor += 1
        continue
      }
      if (xml.startsWith('</section', cursor)) {
        const closeMatch = /^<\/section\s*>/i.exec(xml.slice(cursor))
        if (closeMatch) {
          depth -= 1
          if (depth === 0) {
            return {
              tag: 'section',
              start,
              openEnd,
              closeStart: cursor,
              end: cursor + closeMatch[0].length,
              openTag,
              innerXml: xml.slice(openEnd, cursor),
            }
          }
          cursor += closeMatch[0].length
          continue
        }
      }
      if (/^<section(?=[\s/>])/i.test(xml.slice(cursor))) {
        const nested = readTagEnd(xml, cursor + 8)
        if (!nested.selfClosing) depth += 1
        cursor = nested.end
        continue
      }
      cursor += 1
    }
  }
  return null
}

interface FootnoteRefMatch {
  start: number
  end: number
  supStart: number
  supEnd: number
  wrappedInSup: boolean
  openTag: string
  innerXml: string
  refId: string | null
  href: string
  defId: string
  targetPath: string | null
}

function isLegacyFootnoteRef(openTag: string, href: string, wrappedInSup: boolean, innerText: string): boolean {
  const epubType = extractAttr(openTag, 'epub:type') ?? ''
  if (/\bnoteref\b/i.test(epubType)) return true
  const role = extractAttr(openTag, 'role') ?? ''
  if (/\bdoc-noteref\b/i.test(role)) return true
  const cls = extractAttr(openTag, 'class') ?? ''
  if (/\b(?:noteref|footnote-ref|fnref)\b/i.test(cls)) return true
  const { fragment } = splitFragment(href)
  if (!fragment) return false
  if (wrappedInSup && /^(?:fn|note|footnote|endnote)[-_]?\d+/i.test(fragment)) return true
  if (wrappedInSup && /^(?:\[\d+\]|\d+|[①-㊿]|\*+)$/.test(innerText.trim())) return true
  return false
}

function scanFootnoteRefs(xhtml: string, chapterPath?: string): FootnoteRefMatch[] {
  const body = extractBodyBounds(xhtml)
  if (!body) return []
  const footnotesSec = findFootnotesSection(xhtml)
  const out: FootnoteRefMatch[] = []

  const anchorPattern = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  anchorPattern.lastIndex = body.openEnd
  let match: RegExpExecArray | null
  while ((match = anchorPattern.exec(xhtml)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (end > body.closeStart) break
    // Never treat backrefs inside `<section epub:type="footnotes">` as inline references.
    if (footnotesSec && start >= footnotesSec.start && end <= footnotesSec.end) continue

    const openEnd = match[0].indexOf('>') + 1
    const openTag = match[0].slice(0, openEnd)
    const innerXml = match[1] ?? ''
    const href = (extractAttr(openTag, 'href') ?? '').trim()
    if (!href) continue

    const cls = extractAttr(openTag, 'class') ?? ''
    if (/\b(?:footnote-backref|backref)\b/i.test(cls)) continue

    const { path: rawFile, fragment } = splitFragment(href)
    if (!fragment) continue

    // Check if immediately wrapped in `<sup>...</sup>`
    const beforeSlice = xhtml.slice(Math.max(body.openEnd, start - 64), start)
    const supOpenMatch = /<sup(?:\s[^>]*)?>\s*$/i.exec(beforeSlice)
    const afterSlice = xhtml.slice(end, Math.min(body.closeStart, end + 32))
    const supCloseMatch = /^\s*<\/sup>/i.exec(afterSlice)
    const wrappedInSup = Boolean(supOpenMatch && supCloseMatch)

    if (!isLegacyFootnoteRef(openTag, href, wrappedInSup, stripTags(innerXml))) continue

    let targetPath: string | null = null
    if (rawFile && chapterPath) {
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawFile) && !rawFile.startsWith('//')) {
        try {
          const resolved = resolvePath(dirname(chapterPath), rawFile)
          targetPath = resolved === chapterPath ? null : resolved
        } catch {
          targetPath = rawFile
        }
      } else {
        continue
      }
    } else if (rawFile) {
      targetPath = rawFile
    }

    const refId = extractAttr(openTag, 'id') ?? extractAttr(openTag, 'xml:id')
    out.push({
      start,
      end,
      supStart: wrappedInSup && supOpenMatch ? start - supOpenMatch[0].length : start,
      supEnd: wrappedInSup && supCloseMatch ? end + supCloseMatch[0].length : end,
      wrappedInSup,
      openTag,
      innerXml,
      refId,
      href,
      defId: fragment,
      targetPath,
    })
  }
  return out
}

function extractDefinitionBodyText(defSpan: ElementSpan, refId: string | null): string {
  // Remove backlink `<a>` pointing back to `#refId` or marked with `footnote-backref` before reading text.
  let cleaned = defSpan.innerXml.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, (anchor) => {
    const cls = extractAttr(anchor, 'class') ?? ''
    const href = (extractAttr(anchor, 'href') ?? '').trim()
    if (/\b(?:footnote-backref|backref)\b/i.test(cls)) return ''
    if (refId && href === `#${refId}`) return ''
    if (/^[↩↵↑←↖]+$/.test(stripTags(anchor))) return ''
    return anchor
  })
  cleaned = cleaned.replace(/^\s*<span\b[^>]*class\s*=\s*["'][^"']*footnote-num[^"']*["'][^>]*>[\s\S]*?<\/span>/i, '')
  return stripTags(cleaned)
}

/** Scans a chapter for EPUB 3 and legacy footnotes, returning them in reading order. */
export function scanChapterFootnotes(xhtml: string, chapterPath?: string): ScannedFootnote[] {
  const refs = scanFootnoteRefs(xhtml, chapterPath)
  return refs.map((ref, idx) => {
    let bodyText: string | null = null
    let editableInChapter = false
    if (ref.targetPath === null) {
      const def = findElementById(xhtml, ref.defId)
      if (def) {
        bodyText = extractDefinitionBodyText(def, ref.refId)
        editableInChapter = true
      }
    }
    return {
      index: idx + 1,
      refId: ref.refId,
      defId: ref.defId,
      href: ref.href,
      targetPath: ref.targetPath,
      label: stripTags(ref.innerXml),
      editableInChapter,
      bodyText,
    }
  })
}

const ISLAND_TAG_NAMES = new Set(['math', 'svg', 'video', 'audio'])

/** Aligns an insertion offset inside `<body>` so it never splits an XML tag or protection island. */
function alignOffsetSafely(xhtml: string, rawOffset: number): number {
  const body = extractBodyBounds(xhtml)
  if (!body) throw new Error('当前文档缺少有效的 <body> 标签，无法插入脚注。')

  const clamped = Math.max(body.openEnd, Math.min(body.closeStart, rawOffset))
  let index = body.openEnd
  while (index < body.closeStart) {
    if (xhtml.startsWith('<!--', index)) {
      const end = xhtml.indexOf('-->', index + 4)
      const next = end >= 0 ? end + 3 : body.closeStart
      if (clamped > index && clamped < next) return next
      index = next
      continue
    }
    if (xhtml.startsWith('<![CDATA[', index)) {
      const end = xhtml.indexOf(']]>', index + 9)
      const next = end >= 0 ? end + 3 : body.closeStart
      if (clamped > index && clamped < next) return next
      index = next
      continue
    }
    if (xhtml[index] !== '<') {
      index += 1
      continue
    }
    const openMatch = /^<([A-Za-z_][\w:.-]*)(?=[\s/>])/.exec(xhtml.slice(index))
    const tag = readTagEnd(xhtml, index + 1)
    if (openMatch?.[1] && ISLAND_TAG_NAMES.has(openMatch[1].toLowerCase()) && !tag.selfClosing) {
      // Find end of protection island
      const target = openMatch[1].toLowerCase()
      let depth = 1
      let cursor = tag.end
      while (cursor < body.closeStart && depth > 0) {
        if (xhtml[cursor] !== '<') {
          cursor += 1
          continue
        }
        const closeMatch = new RegExp(`^</${target}\\s*>`, 'i').exec(xhtml.slice(cursor))
        if (closeMatch) {
          depth -= 1
          cursor += closeMatch[0].length
          continue
        }
        const nested = new RegExp(`^<${target}(?=[\\s/>])`, 'i').exec(xhtml.slice(cursor))
        if (nested) {
          const nt = readTagEnd(xhtml, cursor + 1)
          if (!nt.selfClosing) depth += 1
          cursor = nt.end
          continue
        }
        cursor = readTagEnd(xhtml, cursor + 1).end
      }
      if (clamped > index && clamped < cursor) return cursor
      index = cursor
      continue
    }
    if (clamped > index && clamped < tag.end) return tag.end
    index = tag.end
  }
  // Never nest a new footnote reference inside an existing footnote reference (`<sup><a ...>`).
  for (const ref of scanFootnoteRefs(xhtml)) {
    if (clamped >= ref.supStart && clamped < ref.supEnd) {
      return ref.supEnd
    }
  }
  return clamped
}

function allocateFootnoteIds(existingIds: ReadonlySet<string>, startNum: number): {
  num: number
  refId: string
  defId: string
} {
  let num = Math.max(1, startNum)
  while (existingIds.has(`fn-${num}`) || existingIds.has(`fnref-${num}`)) {
    num += 1
  }
  return { num, refId: `fnref-${num}`, defId: `fn-${num}` }
}

export interface InsertFootnoteOptions {
  offset: number
  bodyText: string
  style?: FootnoteNumberStyle
}

export interface InsertFootnoteResult {
  xhtml: string
  refId: string
  defId: string
  label: string
  index: number
}

/**
 * Inserts a bidirectional EPUB 3 footnote at `offset` and appends its `<aside epub:type="footnote">`
 * into the chapter-end `<section epub:type="footnotes">`, ensuring `xmlns:epub` on `<html>`.
 */
export function insertFootnoteAtOffset(
  xhtml: string,
  options: InsertFootnoteOptions,
): InsertFootnoteResult {
  const eol = detectDominantEol(xhtml)
  const style = options.style ?? 'bracket'
  const bodyText = options.bodyText.trim() || '请输入注释内容。'

  const withNs = ensureEpubNamespace(xhtml)
  const nsDelta = withNs.length - xhtml.length
  const safeOffset = alignOffsetSafely(withNs, options.offset + nsDelta)

  const existingRefs = scanFootnoteRefs(withNs)
  const existingIds = collectDocumentIds(withNs)
  const { num, refId, defId } = allocateFootnoteIds(existingIds, existingRefs.length + 1)
  const label = formatFootnoteLabel(num, style)

  const refMarkup = `<sup><a epub:type="noteref" id="${refId}" href="#${defId}">${escapeXmlText(label)}</a></sup>`
  const asideMarkup = `  <aside epub:type="footnote" id="${defId}">${eol}    <p>${escapeXmlText(bodyText)} <a href="#${refId}" class="footnote-backref" aria-label="返回正文">↩</a></p>${eol}  </aside>`

  // Insert reference first, then append definition into chapter-end footnotes section.
  const withRef = `${withNs.slice(0, safeOffset)}${refMarkup}${withNs.slice(safeOffset)}`
  const existingSection = findFootnotesSection(withRef)

  let finalXhtml: string
  if (existingSection) {
    const needsLeadingEol =
      existingSection.innerXml.length > 0 && !existingSection.innerXml.endsWith('\n')
    const insertion = `${needsLeadingEol ? eol : ''}${asideMarkup}${eol}`
    finalXhtml = `${withRef.slice(0, existingSection.closeStart)}${insertion}${withRef.slice(existingSection.closeStart)}`
  } else {
    const body = extractBodyBounds(withRef)
    if (!body) throw new Error('当前文档缺少有效的 <body> 标签，无法插入脚注。')
    const sectionBlock = `${eol}<section epub:type="footnotes" class="footnotes">${eol}${asideMarkup}${eol}</section>${eol}`
    finalXhtml = `${withRef.slice(0, body.closeStart)}${sectionBlock}${withRef.slice(body.closeStart)}`
  }

  return {
    xhtml: finalXhtml,
    refId,
    defId,
    label,
    index: existingRefs.length + 1,
  }
}

/** Updates the text body of an in-chapter footnote definition while preserving its backlink. */
export function updateFootnoteBody(
  xhtml: string,
  defId: string,
  nextBodyText: string,
  refId?: string | null,
): { xhtml: string; updated: boolean } {
  const def = findElementById(xhtml, defId)
  if (!def) return { xhtml, updated: false }

  const eol = detectDominantEol(xhtml)
  const escaped = escapeXmlText(nextBodyText.trim())

  // Preserve existing backref link if present, otherwise synthesize one if refId is known.
  let backrefMarkup = ''
  const backrefMatch = /<a\b[^>]*>[\s\S]*?<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = backrefMatch.exec(def.innerXml)) !== null) {
    const anchor = m[0]
    const cls = extractAttr(anchor, 'class') ?? ''
    const href = (extractAttr(anchor, 'href') ?? '').trim()
    if (
      /\b(?:footnote-backref|backref)\b/i.test(cls) ||
      (refId && href === `#${refId}`) ||
      /^[↩↵↑←↖]+$/.test(stripTags(anchor))
    ) {
      backrefMarkup = anchor
      break
    }
  }
  if (!backrefMarkup && refId) {
    backrefMarkup = `<a href="#${escapeXmlAttr(refId)}" class="footnote-backref" aria-label="返回正文">↩</a>`
  }

  const suffix = backrefMarkup ? ` ${backrefMarkup}` : ''
  const replacementInner =
    def.tag === 'p'
      ? `${escaped}${suffix}`
      : `${eol}    <p>${escaped}${suffix}</p>${eol}  `

  const nextXhtml = `${xhtml.slice(0, def.openEnd)}${replacementInner}${xhtml.slice(def.closeStart)}`
  return { xhtml: nextXhtml, updated: nextXhtml !== xhtml }
}

export interface RemoveFootnoteOptions {
  /** When true, also removes the matching in-chapter footnote definition (and empty footnotes section). */
  deleteDefinition?: boolean
}

/**
 * Removes an inline footnote reference (`<sup><a ...>` or `<a ...>`).
 * Defaults to keeping the footnote definition intact so handwritten notes are never lost silently.
 */
export function removeFootnoteReference(
  xhtml: string,
  matcher: { refId?: string | null; defId?: string },
  options: RemoveFootnoteOptions = {},
): { xhtml: string; removedRef: boolean; removedDefinition: boolean } {
  const refs = scanFootnoteRefs(xhtml)
  const target = refs.find((r) => {
    if (matcher.refId && r.refId === matcher.refId) return true
    if (matcher.defId && r.defId === matcher.defId) return true
    return false
  })
  if (!target) return { xhtml, removedRef: false, removedDefinition: false }

  let next = `${xhtml.slice(0, target.supStart)}${xhtml.slice(target.supEnd)}`
  let removedDefinition = false

  if (options.deleteDefinition && target.targetPath === null) {
    const def = findElementById(next, target.defId)
    if (def) {
      // Remove surrounding whitespace/newline cleanly on the definition's lines.
      let delStart = def.start
      while (delStart > 0 && (next[delStart - 1] === ' ' || next[delStart - 1] === '\t')) delStart -= 1
      let delEnd = def.end
      if (next.startsWith('\r\n', delEnd)) delEnd += 2
      else if (next[delEnd] === '\n') delEnd += 1
      next = `${next.slice(0, delStart)}${next.slice(delEnd)}`
      removedDefinition = true

      const sec = findFootnotesSection(next)
      if (sec && sec.innerXml.trim() === '') {
        let sStart = sec.start
        while (sStart > 0 && (next[sStart - 1] === ' ' || next[sStart - 1] === '\t')) sStart -= 1
        let sEnd = sec.end
        if (next.startsWith('\r\n', sEnd)) sEnd += 2
        else if (next[sEnd] === '\n') sEnd += 1
        next = `${next.slice(0, sStart)}${next.slice(sEnd)}`
      }
    }
  }

  return { xhtml: next, removedRef: true, removedDefinition }
}

function replaceAttrValue(tag: string, attrName: string, nextValue: string): string {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(\\b${escaped}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, 'i')
  if (re.test(tag)) {
    return tag.replace(re, `$1"${escapeXmlAttr(nextValue)}"`)
  }
  return tag.replace(/\/?>$/, (end) => ` ${attrName}="${escapeXmlAttr(nextValue)}"${end}`)
}

export interface RenumberChapterResult {
  xhtml: string
  footnoteCount: number
  nextStartIndex: number
  idRemap: Map<string, string>
}

/**
 * Renumbers all footnotes in a single chapter sequentially starting at `startIndex`, updating
 * inline reference labels, `id`/`href` pairs, and matching in-chapter definitions + backlinks
 * using two-phase placeholder IDs to avoid swap collisions.
 */
export function renumberChapterFootnotes(
  xhtml: string,
  options: { style?: FootnoteNumberStyle; startIndex?: number; chapterPath?: string } = {},
): RenumberChapterResult {
  const style = options.style ?? 'bracket'
  const startIndex = Math.max(1, Math.floor(options.startIndex ?? 1))
  const refs = scanFootnoteRefs(xhtml, options.chapterPath)
  if (refs.length === 0) {
    return { xhtml, footnoteCount: 0, nextStartIndex: startIndex, idRemap: new Map() }
  }

  const idRemap = new Map<string, string>()
  const tempToken = `__bsfn_${Date.now().toString(36)}_`

  interface PlanItem {
    ordinal: number
    label: string
    oldRefId: string | null
    oldDefId: string
    newRefId: string
    newDefId: string
    tempRefId: string
    tempDefId: string
    sameChapterDef: boolean
    start: number
    end: number
    openTag: string
  }

  const plans: PlanItem[] = refs.map((ref, idx) => {
    const ordinal = startIndex + idx
    const newRefId = `fnref-${ordinal}`
    const newDefId = `fn-${ordinal}`
    const sameChapterDef = ref.targetPath === null && Boolean(findElementById(xhtml, ref.defId))
    if (sameChapterDef && ref.defId !== newDefId) {
      idRemap.set(ref.defId, newDefId)
    }
    if (ref.refId && ref.refId !== newRefId) {
      idRemap.set(ref.refId, newRefId)
    }
    return {
      ordinal,
      label: formatFootnoteLabel(ordinal, style),
      oldRefId: ref.refId,
      oldDefId: ref.defId,
      newRefId,
      newDefId,
      tempRefId: `${tempToken}ref_${idx}`,
      tempDefId: `${tempToken}def_${idx}`,
      sameChapterDef,
      start: ref.start,
      end: ref.end,
      openTag: ref.openTag,
    }
  })

  // Phase 1: rewrite inline refs from right to left using temp IDs (preserving offsets).
  let working = xhtml
  for (let i = plans.length - 1; i >= 0; i -= 1) {
    const item = plans[i]!
    let nextOpen = replaceAttrValue(item.openTag, 'id', item.tempRefId)
    if (item.sameChapterDef) {
      nextOpen = replaceAttrValue(nextOpen, 'href', `#${item.tempDefId}`)
    }
    const replacement = `${nextOpen}${escapeXmlText(item.label)}</a>`
    working = `${working.slice(0, item.start)}${replacement}${working.slice(item.end)}`
  }

  // Phase 2: rewrite in-chapter definitions + backlinks to temp IDs so swaps never collide.
  for (const item of plans) {
    if (!item.sameChapterDef) continue
    const def = findElementById(working, item.oldDefId)
    if (!def) continue
    const nextOpen = replaceAttrValue(def.openTag, 'id', item.tempDefId)
    let nextInner = def.innerXml
    if (item.oldRefId) {
      const escapedOld = item.oldRefId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      nextInner = nextInner.replace(
        new RegExp(`(\\bhref\\s*=\\s*)(?:"#${escapedOld}"|'#${escapedOld}')`, 'gi'),
        `$1"#${item.tempRefId}"`,
      )
    }
    working = `${working.slice(0, def.start)}${nextOpen}${nextInner}${working.slice(def.closeStart)}`
  }

  // Phase 3: swap temp IDs to final sequential IDs.
  for (const item of plans) {
    working = working.split(item.tempRefId).join(item.newRefId)
    if (item.sameChapterDef) {
      working = working.split(item.tempDefId).join(item.newDefId)
    }
  }

  return {
    xhtml: working,
    footnoteCount: plans.length,
    nextStartIndex: startIndex + plans.length,
    idRemap,
  }
}

export interface RenumberBookFootnotesResult {
  files: Map<string, string>
  changedPaths: string[]
  totalFootnotes: number
}

/**
 * Renumbers footnotes across every spine chapter in reading order, either continuously across the
 * entire book (`scope: 'book'`) or restarting from 1 per chapter (`scope: 'per-chapter'`).
 */
export function renumberBookFootnotes(args: {
  files: ReadonlyMap<string, string>
  pkg: EpubPackage
  archive: EpubArchive
  style?: FootnoteNumberStyle
  scope?: 'book' | 'per-chapter'
}): RenumberBookFootnotesResult {
  const { files, pkg, style = 'bracket', scope = 'book' } = args
  const spinePaths = pkg.spine
    .map((id) => pkg.manifest.find((item) => item.id === id)?.path)
    .filter((p): p is string => typeof p === 'string' && files.has(p))

  const nextFiles = new Map(files)
  const changed = new Set<string>()
  let cursor = 1
  let totalFootnotes = 0

  for (const chapterPath of spinePaths) {
    const current = nextFiles.get(chapterPath)
    if (current === undefined) continue
    const startIndex = scope === 'book' ? cursor : 1
    const res = renumberChapterFootnotes(current, { style, startIndex, chapterPath })
    totalFootnotes += res.footnoteCount
    cursor = res.nextStartIndex
    if (res.xhtml !== current) {
      nextFiles.set(chapterPath, res.xhtml)
      changed.add(chapterPath)
    }
    // Propagate any cross-file anchor references pointing to renamed definition IDs in this chapter.
    if (res.idRemap.size > 0) {
      for (const [oldId, newId] of res.idRemap) {
        const escapedOld = oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const crossPattern = new RegExp(`(\\bhref\\s*=\\s*)(["'])([^"'#]+)#${escapedOld}\\2`, 'gi')
        for (const [otherPath, otherText] of nextFiles) {
          if (otherPath === chapterPath) continue
          if (!/\.(?:xhtml|html|htm|ncx)$/i.test(otherPath)) continue
          const updatedOther = otherText.replace(crossPattern, (full, prefix, quote, filePart) => {
            try {
              if (resolvePath(dirname(otherPath), filePart) === chapterPath) {
                return `${prefix}${quote}${filePart}#${newId}${quote}`
              }
            } catch {
              // ignore malformed href
            }
            return full
          })
          if (updatedOther !== otherText) {
            nextFiles.set(otherPath, updatedOther)
            changed.add(otherPath)
          }
        }
      }
    }
  }

  return {
    files: nextFiles,
    changedPaths: Array.from(changed),
    totalFootnotes,
  }
}
