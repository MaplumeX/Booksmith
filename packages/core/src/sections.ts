/**
 * Source-offset-aware XHTML section slicing and heading metrics for EPUB chapters.
 * Works accurately on both formatted multi-line XHTML and minified single-line XHTML
 * without mutating or re-serializing source text.
 */

export interface HeadingSourceSpan {
  /** 0-based order among all `<h1>`–`<h6>` tags in document order. */
  index: number
  /** Heading level 1..6. */
  level: number
  /** 0-based character offset of the opening `<hN` tag in the source XHTML. */
  startOffset: number
  /** 0-based character offset immediately after `</hN>` (or self-closing `/>`). */
  endOffset: number
  /** 1-based line number of the opening `<hN` tag. */
  line: number
}

export interface HeadingSectionMetric {
  startOffset: number
  endOffset: number
  /** 1-based line number of the last non-whitespace content in this heading's section. */
  endLine: number
  /** Visible character count of body content under this heading (excluding the heading text itself). */
  charCount: number
}

export interface AnchorSourceSpan {
  id: string
  tag: string
  /** 0-based offset of the opening tag carrying this id/name. */
  startOffset: number
  /** 0-based offset immediately after the opening tag's `>`. */
  tagEndOffset: number
  /** 0-based offset immediately after the matching closing tag (for container tags like section/article/aside), if found. */
  elementEndOffset?: number
  /** 1-based line number of the opening tag. */
  line: number
  /** If this anchor sits on or inside an `<h1>`–`<h6>` heading, that heading's 0-based index. */
  enclosingHeadingIndex?: number
}

const SKIPPED_SUBTREE_TAGS = new Set(['head', 'style', 'script'])
const WRAPPER_OPEN_TAGS = new Set(['section', 'article', 'div', 'header', 'aside'])
const SEMANTIC_CONTAINER_TAGS = new Set(['section', 'article', 'aside'])

function decodeBasicXmlEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (full, dec?: string, hex?: string, named?: string) => {
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    switch (named) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      case 'nbsp':
      case 'ensp':
      case 'emsp':
      case 'thinsp':
        return ' '
      default:
        return ' '
    }
  })
}

export function countVisibleXhtmlChars(xhtml: string): number {
  const stripped = xhtml
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '')
  return decodeBasicXmlEntities(stripped).replace(/\s+/g, '').length
}

export function offsetToLine(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, offset))
  let line = 1
  for (let i = 0; i < clamped; i += 1) {
    if (text[i] === '\n') line += 1
  }
  return line
}

export function lastContentLineInSpan(text: string, startOffset: number, endOffset: number): number {
  const start = Math.max(0, Math.min(text.length, startOffset))
  let end = Math.max(start, Math.min(text.length, endOffset))
  while (end > start && /\s/.test(text[end - 1]!)) {
    end -= 1
  }
  return offsetToLine(text, Math.max(start, end - 1))
}

function findTagEnd(xhtml: string, tagStart: number): number {
  let end = tagStart + 1
  while (end < xhtml.length) {
    const ch = xhtml[end]
    if (ch === '"' || ch === "'") {
      end += 1
      while (end < xhtml.length && xhtml[end] !== ch) end += 1
      if (end < xhtml.length) end += 1
      continue
    }
    if (ch === '>') {
      return end + 1
    }
    end += 1
  }
  return xhtml.length
}

function skipSpecialNode(xhtml: string, i: number): number | null {
  if (xhtml.startsWith('<!--', i)) {
    const end = xhtml.indexOf('-->', i + 4)
    return end >= 0 ? end + 3 : xhtml.length
  }
  if (xhtml.startsWith('<![CDATA[', i)) {
    const end = xhtml.indexOf(']]>', i + 9)
    return end >= 0 ? end + 3 : xhtml.length
  }
  if (xhtml.startsWith('<?', i)) {
    const end = xhtml.indexOf('?>', i + 2)
    return end >= 0 ? end + 2 : xhtml.length
  }
  if (/^<!DOCTYPE\b/i.test(xhtml.slice(i, i + 12))) {
    const end = xhtml.indexOf('>', i + 9)
    return end >= 0 ? end + 1 : xhtml.length
  }
  return null
}

function parseTagMeta(rawTag: string): { tagLower: string; isClosing: boolean; isSelfClosing: boolean } {
  const isClosing = rawTag.startsWith('</')
  const isSelfClosing = !isClosing && /\/\s*>$/.test(rawTag)
  const nameMatch = /^<\/?\s*(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/.exec(rawTag)
  return {
    tagLower: nameMatch?.[1]?.toLowerCase() ?? '',
    isClosing,
    isSelfClosing,
  }
}

function findMatchingClosingTagEnd(xhtml: string, tagLower: string, afterOpenOffset: number): number | null {
  let depth = 1
  let i = afterOpenOffset
  while (i < xhtml.length) {
    const skipped = skipSpecialNode(xhtml, i)
    if (skipped !== null) {
      i = skipped
      continue
    }
    if (xhtml[i] !== '<') {
      const nextLt = xhtml.indexOf('<', i + 1)
      i = nextLt >= 0 ? nextLt : xhtml.length
      continue
    }
    const end = findTagEnd(xhtml, i)
    const { tagLower: foundTag, isClosing, isSelfClosing } = parseTagMeta(xhtml.slice(i, end))
    if (foundTag === tagLower) {
      if (isClosing) {
        depth -= 1
        if (depth === 0) return end
      } else if (!isSelfClosing) {
        depth += 1
      }
    }
    i = end
  }
  return null
}

/** Finds the inner `[contentStart, contentEnd)` range of `<body>...</body>`, falling back to full document. */
export function findBodySpan(xhtml: string): { contentStart: number; contentEnd: number } {
  let contentStart = -1
  let contentEnd = -1
  let i = 0

  while (i < xhtml.length) {
    const skipped = skipSpecialNode(xhtml, i)
    if (skipped !== null) {
      i = skipped
      continue
    }
    if (xhtml[i] !== '<') {
      const nextLt = xhtml.indexOf('<', i + 1)
      i = nextLt >= 0 ? nextLt : xhtml.length
      continue
    }
    const end = findTagEnd(xhtml, i)
    const { tagLower, isClosing, isSelfClosing } = parseTagMeta(xhtml.slice(i, end))
    if (!isClosing && !isSelfClosing && SKIPPED_SUBTREE_TAGS.has(tagLower)) {
      const closeEnd = findMatchingClosingTagEnd(xhtml, tagLower, end)
      i = closeEnd ?? xhtml.length
      continue
    }
    if (tagLower === 'body') {
      if (!isClosing && contentStart < 0) {
        contentStart = end
        if (isSelfClosing) {
          contentEnd = end
          break
        }
      } else if (isClosing && contentStart >= 0) {
        contentEnd = i
        break
      }
    }
    i = end
  }

  if (contentStart >= 0) {
    return {
      contentStart,
      contentEnd: contentEnd >= contentStart ? contentEnd : xhtml.length,
    }
  }
  return { contentStart: 0, contentEnd: xhtml.length }
}

/**
 * Scans all `<h1>`–`<h6>` tags outside comments/CDATA/head/style/script in document order,
 * returning exact source offsets and 1-based opening line numbers.
 */
export function findHeadingSpans(xhtml: string): HeadingSourceSpan[] {
  const spans: HeadingSourceSpan[] = []
  let line = 1
  let i = 0

  const advance = (end: number) => {
    while (i < end && i < xhtml.length) {
      if (xhtml[i] === '\n') line += 1
      i += 1
    }
  }

  while (i < xhtml.length) {
    const skipped = skipSpecialNode(xhtml, i)
    if (skipped !== null) {
      advance(skipped)
      continue
    }
    if (xhtml[i] !== '<') {
      if (xhtml[i] === '\n') line += 1
      i += 1
      continue
    }
    const tagStart = i
    const tagLine = line
    const tagEnd = findTagEnd(xhtml, i)
    const { tagLower, isClosing, isSelfClosing } = parseTagMeta(xhtml.slice(tagStart, tagEnd))

    if (!isClosing && !isSelfClosing && SKIPPED_SUBTREE_TAGS.has(tagLower)) {
      const closeEnd = findMatchingClosingTagEnd(xhtml, tagLower, tagEnd)
      advance(closeEnd ?? xhtml.length)
      continue
    }

    const hMatch = !isClosing ? /^h([1-6])$/.exec(tagLower) : null
    if (hMatch) {
      const level = Number(hMatch[1])
      let endOffset = tagEnd
      if (!isSelfClosing) {
        const closeEnd = findMatchingClosingTagEnd(xhtml, tagLower, tagEnd)
        if (closeEnd !== null) endOffset = closeEnd
      }
      spans.push({
        index: spans.length,
        level,
        startOffset: tagStart,
        endOffset,
        line: tagLine,
      })
      // Advance only past the opening tag (not past endOffset) so line numbers stay accurate even
      // for malformed nested tags, while still matching DOM walk order.
      advance(tagEnd)
      continue
    }

    advance(tagEnd)
  }

  return spans
}

/**
 * Trims trailing whitespace and any unclosed wrapper opening tags (`<section>`, `<div>`, etc.)
 * sitting immediately before a section end boundary so sliced raw XHTML does not spill into
 * the next section's container tag.
 */
export function trimSectionEndBoundary(xhtml: string, startOffset: number, rawEndOffset: number): number {
  let end = Math.max(startOffset, Math.min(xhtml.length, rawEndOffset))

  while (end > startOffset) {
    let cursor = end
    while (cursor > startOffset && /\s/.test(xhtml[cursor - 1]!)) {
      cursor -= 1
    }
    if (cursor <= startOffset || xhtml[cursor - 1] !== '>') {
      end = cursor
      break
    }
    const tagStart = xhtml.lastIndexOf('<', cursor - 1)
    if (tagStart < startOffset) {
      end = cursor
      break
    }
    const rawTag = xhtml.slice(tagStart, cursor)
    if (rawTag.startsWith('<!--') || rawTag.startsWith('</') || rawTag.startsWith('<?') || rawTag.startsWith('<!')) {
      end = cursor
      break
    }
    const { tagLower, isClosing, isSelfClosing } = parseTagMeta(rawTag)
    if (!isClosing && !isSelfClosing && WRAPPER_OPEN_TAGS.has(tagLower)) {
      end = tagStart
      continue
    }
    end = cursor
    break
  }

  return end
}

/**
 * Computes exact section bounds, ending source line, and visible body character count
 * for each `<h1>`–`<h6>` heading in an XHTML document.
 */
export function computeHeadingSectionMetrics(xhtml: string): {
  spans: HeadingSourceSpan[]
  metrics: Map<number, HeadingSectionMetric>
} {
  const spans = findHeadingSpans(xhtml)
  const body = findBodySpan(xhtml)
  const metrics = new Map<number, HeadingSectionMetric>()

  for (let i = 0; i < spans.length; i += 1) {
    const current = spans[i]!
    let rawEnd = body.contentEnd
    for (let j = i + 1; j < spans.length; j += 1) {
      if (spans[j]!.level <= current.level) {
        rawEnd = spans[j]!.startOffset
        break
      }
    }
    const endOffset = trimSectionEndBoundary(xhtml, current.startOffset, rawEnd)
    const bodyStart = Math.min(current.endOffset, endOffset)
    const charCount = countVisibleXhtmlChars(xhtml.slice(bodyStart, endOffset))
    const endLine = lastContentLineInSpan(xhtml, current.startOffset, endOffset)
    metrics.set(current.index, {
      startOffset: current.startOffset,
      endOffset,
      endLine,
      charCount,
    })
  }

  return { spans, metrics }
}

/**
 * Locates an `#id` (or `<a name="...">`) target in XHTML, returning its exact tag offset,
 * optional enclosing `<h1..h6>` heading index, and container closing offset when on
 * `<section>` / `<article>` / `<aside>`.
 */
export function findAnchorSpan(xhtml: string, rawAnchorId: string): AnchorSourceSpan | null {
  const target = rawAnchorId.trim()
  if (!target) return null
  let decoded = target
  try {
    decoded = decodeURIComponent(target)
  } catch {
    decoded = target
  }

  const attrPattern = /\b(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  const headingSpans = findHeadingSpans(xhtml)
  let line = 1
  let i = 0

  const advance = (end: number) => {
    while (i < end && i < xhtml.length) {
      if (xhtml[i] === '\n') line += 1
      i += 1
    }
  }

  while (i < xhtml.length) {
    const skipped = skipSpecialNode(xhtml, i)
    if (skipped !== null) {
      advance(skipped)
      continue
    }
    if (xhtml[i] !== '<') {
      if (xhtml[i] === '\n') line += 1
      i += 1
      continue
    }
    const tagStart = i
    const tagLine = line
    const tagEnd = findTagEnd(xhtml, i)
    const rawTag = xhtml.slice(tagStart, tagEnd)
    const { tagLower, isClosing, isSelfClosing } = parseTagMeta(rawTag)

    if (!isClosing && !isSelfClosing && SKIPPED_SUBTREE_TAGS.has(tagLower)) {
      const closeEnd = findMatchingClosingTagEnd(xhtml, tagLower, tagEnd)
      advance(closeEnd ?? xhtml.length)
      continue
    }

    if (!isClosing && tagLower) {
      attrPattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = attrPattern.exec(rawTag)) !== null) {
        const attrName = (match[1] ?? '').toLowerCase()
        if (attrName === 'name' && tagLower !== 'a') continue
        const attrValue = (match[2] ?? match[3] ?? '').trim()
        if (attrValue === target || attrValue === decoded) {
          const enclosingHeading = headingSpans.find(
            (h) => tagStart >= h.startOffset && tagStart < h.endOffset,
          )
          let elementEndOffset: number | undefined
          if (!isSelfClosing && SEMANTIC_CONTAINER_TAGS.has(tagLower)) {
            const closeEnd = findMatchingClosingTagEnd(xhtml, tagLower, tagEnd)
            if (closeEnd !== null) elementEndOffset = closeEnd
          }
          return {
            id: attrValue,
            tag: tagLower,
            startOffset: tagStart,
            tagEndOffset: tagEnd,
            ...(elementEndOffset !== undefined ? { elementEndOffset } : {}),
            line: tagLine,
            ...(enclosingHeading ? { enclosingHeadingIndex: enclosingHeading.index } : {}),
          }
        }
      }
    }

    advance(tagEnd)
  }

  return null
}
