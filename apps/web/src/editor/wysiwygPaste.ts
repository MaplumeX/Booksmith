/**
 * Pure zero-dependency HTML & plain-text paste sanitizer for WYSIWYG mode.
 * Strips foreign inline styles, Office/Word junk tags, unknown classes, and unsafe URLs while
 * preserving clean EPUB semantic structure (and internal Booksmith classes on same-doc paste).
 * See ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */

export const INTERNAL_CLIPBOARD_MARKER = 'data-booksmith-internal="true"'

const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'style',
  'head',
  'title',
  'meta',
  'link',
  'noscript',
  'iframe',
  'object',
  'embed',
  'svg',
  'canvas',
  'xml',
  'template',
  'form',
  'input',
  'button',
  'select',
  'textarea',
])

const ALLOWED_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'pre',
  'code',
  'strong',
  'em',
  'sup',
  'sub',
  'del',
  'mark',
  'ruby',
  'rt',
  'rp',
  'a',
  'br',
  'hr',
  'img',
  'figure',
  'figcaption',
])

const TAG_ALIASES: Record<string, string> = {
  b: 'strong',
  i: 'em',
  s: 'del',
  strike: 'del',
}

const VOID_TAGS = new Set(['br', 'hr', 'img'])
const BLOCK_CONTAINERS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'pre',
  'figure',
  'figcaption',
  'hr',
])

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('#')) return true
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith('//')) {
    return true
  }
  return /^(?:https?|mailto):/i.test(trimmed)
}

function extractAttr(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i').exec(attrs)
  if (!match) return null
  return decodeBasicEntities(match[1] ?? match[2] ?? match[3] ?? '')
}

function sanitizeClassAttr(raw: string): string {
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(t) && !/^Mso/i.test(t) && !/^Apple-/i.test(t))
  return Array.from(new Set(tokens)).join(' ')
}

function skipQuoted(text: string, start: number, quote: string): number {
  let index = start + 1
  while (index < text.length && text[index] !== quote) index += 1
  return index < text.length ? index + 1 : text.length
}

function readTagEnd(html: string, start: number): { end: number; selfClosing: boolean } {
  let index = start
  while (index < html.length) {
    const ch = html[index]
    if (ch === '"' || ch === "'") {
      index = skipQuoted(html, index, ch)
      continue
    }
    if (ch === '>') {
      let prev = index - 1
      while (prev > start && /\s/.test(html[prev] ?? '')) prev -= 1
      return { end: index + 1, selfClosing: html[prev] === '/' }
    }
    index += 1
  }
  return { end: html.length, selfClosing: false }
}

/** Converts plain text into clean `<p>` paragraphs (preserving single newlines as `<br />`). */
export function plainTextToHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!normalized.trim()) return ''
  const paragraphs = normalized.split(/\n{2,}/)
  if (paragraphs.length === 1) {
    const lines = paragraphs[0]!.split('\n')
    if (lines.length === 1) return escapeHtml(lines[0]!)
    return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')
  }
  return paragraphs
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${para.split('\n').map(escapeHtml).join('<br />')}</p>`)
    .join('')
}

/**
 * Sanitizes pasted HTML into clean EPUB-safe XHTML markup.
 * External clipboard HTML has all inline styles and classes stripped; internal Booksmith pastes
 * (`preserveClasses: true` or carrying `data-booksmith-internal="true"`) retain clean CSS classes.
 */
export function sanitizePastedHtml(
  rawHtml: string,
  options: { preserveClasses?: boolean } = {},
): string {
  const preserveClasses = options.preserveClasses ?? rawHtml.includes(INTERNAL_CLIPBOARD_MARKER)
  // Strip Word/browser HTML fragment comments (`<!--StartFragment-->`, conditional `<!--[if ...]-->`).
  const input = rawHtml.replace(/<!--[\s\S]*?-->/g, '')

  interface Frame {
    sourceTag: string
    emittedTag: string | null
  }

  const stack: Frame[] = []
  let out = ''
  let dropDepth = 0
  let dropTagName = ''
  let index = 0

  while (index < input.length) {
    if (input[index] !== '<') {
      const nextLt = input.indexOf('<', index)
      const end = nextLt >= 0 ? nextLt : input.length
      if (dropDepth === 0) {
        out += input.slice(index, end)
      }
      index = end
      continue
    }

    // Closing tag
    if (input.startsWith('</', index)) {
      const closeMatch = /^<\/([A-Za-z][A-Za-z0-9:_-]*)\s*>/.exec(input.slice(index))
      if (!closeMatch?.[1]) {
        index += 1
        continue
      }
      const rawName = closeMatch[1].toLowerCase()
      index += closeMatch[0].length

      if (dropDepth > 0) {
        if (rawName === dropTagName) {
          dropDepth -= 1
          if (dropDepth === 0) dropTagName = ''
        }
        continue
      }

      // Pop matching frame from stack
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s]!.sourceTag === rawName) {
          while (stack.length > s) {
            const popped = stack.pop()!
            if (popped.emittedTag) out += `</${popped.emittedTag}>`
          }
          break
        }
      }
      continue
    }

    // Processing instruction or doctype
    if (input.startsWith('<?', index) || input.startsWith('<!', index)) {
      const { end } = readTagEnd(input, index + 2)
      index = end
      continue
    }

    const openMatch = /^<([A-Za-z][A-Za-z0-9:_-]*)(?=[\s/>])/.exec(input.slice(index))
    if (!openMatch?.[1]) {
      if (dropDepth === 0) out += '&lt;'
      index += 1
      continue
    }

    const rawName = openMatch[1].toLowerCase()
    const tag = readTagEnd(input, index + 1 + openMatch[1].length)
    const attrs = input.slice(index + 1 + openMatch[1].length, tag.end - (tag.selfClosing ? 2 : 1))
    index = tag.end

    if (dropDepth > 0) {
      if (!tag.selfClosing && rawName === dropTagName) dropDepth += 1
      continue
    }

    if (DROP_WITH_CONTENT_TAGS.has(rawName)) {
      if (!tag.selfClosing) {
        dropDepth = 1
        dropTagName = rawName
      }
      continue
    }

    const normalized = TAG_ALIASES[rawName] ?? rawName

    // Convert plain text-line `<div>` into `<p>` only when it is not an internal marker wrapper
    // and does not wrap block children (`<p>`, `<h1>`–`<h6>`, `<ul>`, `<div>`, etc.).
    let emitted: string | null = null
    if (ALLOWED_TAGS.has(normalized)) {
      emitted = normalized
    } else if (rawName === 'div') {
      const insideBlock = stack.some((f) => f.emittedTag !== null && BLOCK_CONTAINERS.has(f.emittedTag))
      const isInternalWrapper = attrs.includes('data-booksmith-internal')
      const restUntilClose = input.slice(index, input.toLowerCase().indexOf('</div>', index) >= 0 ? input.toLowerCase().indexOf('</div>', index) : input.length)
      const wrapsBlockChild = /<(?:p|div|h[1-6]|blockquote|ul|ol|pre|figure|hr)\b/i.test(restUntilClose)
      emitted = insideBlock || isInternalWrapper || wrapsBlockChild ? null : 'p'
    }

    if (emitted && VOID_TAGS.has(emitted)) {
      if (emitted === 'img') {
        const src = extractAttr(attrs, 'src')?.trim() ?? ''
        const booksmithSrc = preserveClasses ? (extractAttr(attrs, 'data-booksmith-src')?.trim() ?? '') : ''
        const isEmbeddedImage = /^data:image\//i.test(src) || /^blob:/i.test(src)
        const isSafeInternalSrc =
          preserveClasses &&
          Boolean(src) &&
          !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src) &&
          !src.startsWith('//')
        if (isEmbeddedImage || isSafeInternalSrc || booksmithSrc) {
          const keptAttrs: string[] = []
          if (src) keptAttrs.push(`src="${escapeAttr(src)}"`)
          if (booksmithSrc) keptAttrs.push(`data-booksmith-src="${escapeAttr(booksmithSrc)}"`)
          const alt = extractAttr(attrs, 'alt')
          if (alt !== null) keptAttrs.push(`alt="${escapeAttr(alt)}"`)
          if (preserveClasses) {
            const cls = extractAttr(attrs, 'class')
            if (cls) {
              const cleanCls = sanitizeClassAttr(cls)
              if (cleanCls) keptAttrs.push(`class="${escapeAttr(cleanCls)}"`)
            }
          }
          out += `<img ${keptAttrs.join(' ')} />`
        }
        continue
      }
      out += `<${emitted} />`
      continue
    }

    if (emitted) {
      const keptAttrs: string[] = []
      if (emitted === 'a') {
        const href = extractAttr(attrs, 'href')
        if (href && isSafeHref(href)) {
          keptAttrs.push(`href="${escapeAttr(href.trim())}"`)
        } else {
          // Drop unsafe/empty <a> wrapper while preserving inner text.
          if (!tag.selfClosing) stack.push({ sourceTag: rawName, emittedTag: null })
          continue
        }
      }
      if (preserveClasses) {
        const cls = extractAttr(attrs, 'class')
        if (cls) {
          const cleanCls = sanitizeClassAttr(cls)
          if (cleanCls) keptAttrs.push(`class="${escapeAttr(cleanCls)}"`)
        }
      }

      const attrStr = keptAttrs.length > 0 ? ` ${keptAttrs.join(' ')}` : ''
      if (tag.selfClosing) {
        out += `<${emitted}${attrStr}></${emitted}>`
      } else {
        out += `<${emitted}${attrStr}>`
        stack.push({ sourceTag: rawName, emittedTag: emitted })
      }
    } else if (!tag.selfClosing) {
      stack.push({ sourceTag: rawName, emittedTag: null })
    }
  }

  while (stack.length > 0) {
    const popped = stack.pop()!
    if (popped.emittedTag) out += `</${popped.emittedTag}>`
  }

  // Collapse empty wrapper paragraphs produced by Office `<p><o:p>&nbsp;</o:p></p>` noise.
  return out
    .replace(/<p>(?:\s|&nbsp;|\u00A0)*<\/p>/gi, '')
    .trim()
}
