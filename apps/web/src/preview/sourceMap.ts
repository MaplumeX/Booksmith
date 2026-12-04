// Sidecar on-demand source-DOM mapping avoids injecting offset attributes into preview DOM,
// which would invalidate `patchDocument`'s `isEqualNode` diff and rebuild MathML/SVG nodes on edits.
// See ADR 2026-12-04-code-preview-bidirectional-sync.

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
const FOREIGN_ROOT_TAGS = new Set(['math', 'svg'])

export interface SourceTextSegment {
  start: number
  end: number
  raw: string
}

export interface SourceElementNode {
  tag: string
  openStart: number
  openEnd: number
  closeStart: number
  closeEnd: number
  selfClosing: boolean
  children: SourceElementNode[]
  textSegments: SourceTextSegment[]
  parent: SourceElementNode | null
}

export interface DomNodeLike {
  readonly nodeType: number
  readonly nodeValue?: string | null
  readonly parentElement?: DomElementLike | null
  readonly childNodes: ArrayLike<DomNodeLike>
}

export interface DomElementLike extends DomNodeLike {
  readonly tagName: string
  readonly localName?: string
  hasAttribute?: (name: string) => boolean
}

export interface DomSourceAlignment<E extends DomElementLike = DomElementLike> {
  domToSource: Map<E, SourceElementNode>
  sourceToDom: Map<SourceElementNode, E>
}

export interface SourceLocation {
  sourceOffset: number
  line: number
  column: number
  elementStart: number
  elementEnd: number
}

function domTagName(el: DomElementLike): string {
  return (el.localName || el.tagName || '').toLowerCase()
}

function isEditorUiElement(el: DomElementLike): boolean {
  return Boolean(el.hasAttribute?.('data-booksmith-ui'))
}

function skipQuoted(text: string, start: number, quote: string): number {
  let index = start + 1
  while (index < text.length && text[index] !== quote) index += 1
  return index < text.length ? index + 1 : text.length
}

function readTagEnd(text: string, start: number): { end: number; selfClosing: boolean } {
  let index = start
  while (index < text.length) {
    const ch = text[index]
    if (ch === '"' || ch === "'") {
      index = skipQuoted(text, index, ch)
      continue
    }
    if (ch === '>') {
      let prev = index - 1
      while (prev > start && /\s/.test(text[prev]!)) prev -= 1
      return { end: index + 1, selfClosing: prev >= start && text[prev] === '/' }
    }
    index += 1
  }
  return { end: text.length, selfClosing: false }
}

function findBodyBounds(xhtml: string): {
  openStart: number
  openEnd: number
  closeStart: number
  closeEnd: number
} | null {
  let index = 0
  let openStart = -1
  let openEnd = -1

  while (index < xhtml.length) {
    if (xhtml.startsWith('<!--', index)) {
      const end = xhtml.indexOf('-->', index + 4)
      index = end >= 0 ? end + 3 : xhtml.length
      continue
    }
    if (xhtml.startsWith('<![CDATA[', index)) {
      const end = xhtml.indexOf(']]>', index + 9)
      index = end >= 0 ? end + 3 : xhtml.length
      continue
    }
    if (xhtml.startsWith('<?', index)) {
      const end = xhtml.indexOf('?>', index + 2)
      index = end >= 0 ? end + 2 : xhtml.length
      continue
    }
    if (xhtml[index] !== '<') {
      index += 1
      continue
    }

    const match = /^<body(?=[\s/>])/i.exec(xhtml.slice(index))
    if (match) {
      openStart = index
      openEnd = readTagEnd(xhtml, index + 1).end
      break
    }

    const rawMatch = /^<(script|style|textarea|title)(?=[\s/>])/i.exec(xhtml.slice(index))
    if (rawMatch?.[1]) {
      const tag = rawMatch[1].toLowerCase()
      const tagEnd = readTagEnd(xhtml, index + 1)
      index = tagEnd.end
      if (!tagEnd.selfClosing) {
        const closeRe = new RegExp(`</${tag}\\s*>`, 'i')
        const closeMatch = closeRe.exec(xhtml.slice(index))
        index = closeMatch ? index + closeMatch.index + closeMatch[0].length : xhtml.length
      }
      continue
    }

    index = readTagEnd(xhtml, index + 1).end
  }

  if (openStart < 0 || openEnd < 0) return null

  const lower = xhtml.toLowerCase()
  const closeStart = lower.lastIndexOf('</body>')
  if (closeStart >= openEnd) {
    return { openStart, openEnd, closeStart, closeEnd: closeStart + '</body>'.length }
  }
  return { openStart, openEnd, closeStart: xhtml.length, closeEnd: xhtml.length }
}

/**
 * Parses the `<body>` slice of an XHTML/HTML chapter into a resilient tree of source element spans
 * and direct text segments. Tolerates unclosed or half-typed tags during live editing.
 */
export function parseBodySourceTree(xhtml: string): SourceElementNode | null {
  const bounds = findBodyBounds(xhtml)
  if (!bounds) return null

  const root: SourceElementNode = {
    tag: 'body',
    openStart: bounds.openStart,
    openEnd: bounds.openEnd,
    closeStart: bounds.closeStart,
    closeEnd: bounds.closeEnd,
    selfClosing: false,
    children: [],
    textSegments: [],
    parent: null,
  }

  const stack: SourceElementNode[] = [root]
  let foreignDepth = 0
  let index = bounds.openEnd
  const limit = bounds.closeStart

  const pushText = (start: number, end: number) => {
    if (end <= start) return
    const current = stack[stack.length - 1]!
    current.textSegments.push({ start, end, raw: xhtml.slice(start, end) })
  }

  while (index < limit) {
    const nextLt = xhtml.indexOf('<', index)
    if (nextLt < 0 || nextLt >= limit) {
      pushText(index, limit)
      break
    }

    if (nextLt > index) {
      pushText(index, nextLt)
      index = nextLt
    }

    if (xhtml.startsWith('<!--', index)) {
      const end = xhtml.indexOf('-->', index + 4)
      index = end >= 0 && end + 3 <= limit ? end + 3 : limit
      continue
    }
    if (xhtml.startsWith('<![CDATA[', index)) {
      const end = xhtml.indexOf(']]>', index + 9)
      const contentEnd = end >= 0 && end <= limit ? end : limit
      pushText(index + 9, contentEnd)
      index = end >= 0 && end + 3 <= limit ? end + 3 : limit
      continue
    }
    if (xhtml.startsWith('<?', index)) {
      const end = xhtml.indexOf('?>', index + 2)
      index = end >= 0 && end + 2 <= limit ? end + 2 : limit
      continue
    }

    const slice = xhtml.slice(index, limit)

    // Closing tag
    const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:_-]*)\s*>/.exec(slice)
    if (closeMatch?.[1]) {
      const closeTag = closeMatch[1].toLowerCase()
      const closeStart = index
      const closeEnd = index + closeMatch[0].length
      index = closeEnd

      // Find nearest matching open element on the stack (never pop root `body`).
      let matchIdx = -1
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i]!.tag === closeTag) {
          matchIdx = i
          break
        }
      }
      if (matchIdx >= 1) {
        for (let i = stack.length - 1; i >= matchIdx; i -= 1) {
          const popped = stack.pop()!
          if (FOREIGN_ROOT_TAGS.has(popped.tag) && foreignDepth > 0) foreignDepth -= 1
          if (i === matchIdx) {
            popped.closeStart = closeStart
            popped.closeEnd = closeEnd
          } else {
            popped.closeStart = closeStart
            popped.closeEnd = closeStart
          }
        }
      }
      continue
    }

    // Opening tag
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9:_-]*)(?=[\s/>]|$)/.exec(slice)
    if (openMatch?.[1]) {
      const tag = openMatch[1].toLowerCase()
      const openStart = index
      const tagInfo = readTagEnd(xhtml, index + 1)
      const openEnd = Math.min(tagInfo.end, limit)
      index = openEnd

      const parent = stack[stack.length - 1]!
      const isVoid = foreignDepth === 0 && VOID_HTML_TAGS.has(tag)
      const isSelfClosing = isVoid || tagInfo.selfClosing

      const node: SourceElementNode = {
        tag,
        openStart,
        openEnd,
        closeStart: openEnd,
        closeEnd: openEnd,
        selfClosing: isSelfClosing,
        children: [],
        textSegments: [],
        parent,
      }
      parent.children.push(node)

      if (!isSelfClosing && RAW_TEXT_TAGS.has(tag)) {
        const closeRe = new RegExp(`</${tag}\\s*>`, 'i')
        const closeFound = closeRe.exec(xhtml.slice(index, limit))
        if (closeFound) {
          const rawCloseStart = index + closeFound.index
          const rawCloseEnd = rawCloseStart + closeFound[0].length
          if (rawCloseStart > index) {
            node.textSegments.push({ start: index, end: rawCloseStart, raw: xhtml.slice(index, rawCloseStart) })
          }
          node.closeStart = rawCloseStart
          node.closeEnd = rawCloseEnd
          index = rawCloseEnd
        } else {
          if (limit > index) {
            node.textSegments.push({ start: index, end: limit, raw: xhtml.slice(index, limit) })
          }
          node.closeStart = limit
          node.closeEnd = limit
          index = limit
        }
        continue
      }

      if (!isSelfClosing) {
        stack.push(node)
        if (FOREIGN_ROOT_TAGS.has(tag)) foreignDepth += 1
      }
      continue
    }

    // Stray `<` inside text (e.g., mid-edit): treat as text character and move on.
    pushText(index, index + 1)
    index += 1
  }

  // Close any unclosed elements gracefully at `</body>`.
  while (stack.length > 1) {
    const popped = stack.pop()!
    popped.closeStart = limit
    popped.closeEnd = limit
  }

  return root
}

function directChildElements<E extends DomElementLike>(el: E, unwrapTbody: boolean): E[] {
  const result: E[] = []
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const child = el.childNodes[i]!
    if (child.nodeType !== 1) continue
    const childEl = child as E
    if (isEditorUiElement(childEl)) continue
    if (unwrapTbody && domTagName(childEl) === 'tbody') {
      result.push(...directChildElements(childEl, false))
      continue
    }
    result.push(childEl)
  }
  return result
}

function collectPreorderElements<E extends DomElementLike>(root: E, out: E[]): void {
  for (let i = 0; i < root.childNodes.length; i += 1) {
    const child = root.childNodes[i]!
    if (child.nodeType !== 1) continue
    const childEl = child as E
    if (isEditorUiElement(childEl)) continue
    out.push(childEl)
    collectPreorderElements(childEl, out)
  }
}

function collectPreorderSource(root: SourceElementNode, out: SourceElementNode[]): void {
  for (const child of root.children) {
    out.push(child)
    collectPreorderSource(child, out)
  }
}

const ALIGN_LOOKAHEAD = 6

/**
 * Aligns a rendered preview `<body>` DOM tree with the parsed source tree without requiring any
 * DOM attributes. Handles browser-synthesized `<tbody>` wrappers inside `<table>` and recovers
 * cleanly from HTML5 error recovery (such as self-closing non-void XHTML tags).
 */
export function alignBodyDomWithSource<E extends DomElementLike>(
  body: E,
  sourceRoot: SourceElementNode,
): DomSourceAlignment<E> {
  const domToSource = new Map<E, SourceElementNode>()
  const sourceToDom = new Map<SourceElementNode, E>()

  const pair = (domEl: E, srcNode: SourceElementNode) => {
    domToSource.set(domEl, srcNode)
    sourceToDom.set(srcNode, domEl)
  }

  const alignChildren = (domEl: E, srcNode: SourceElementNode) => {
    const unwrapTbody =
      domTagName(domEl) === 'table' && !srcNode.children.some((child) => child.tag === 'tbody')
    const domKids = directChildElements(domEl, unwrapTbody)
    const srcKids = srcNode.children

    let di = 0
    let si = 0

    while (di < domKids.length && si < srcKids.length) {
      const dEl = domKids[di]!
      const sNode = srcKids[si]!
      if (domTagName(dEl) === sNode.tag) {
        pair(dEl, sNode)
        alignChildren(dEl, sNode)
        di += 1
        si += 1
        continue
      }

      // Search a small window for the closest tag match to recover from inserted/missing tags.
      let bestCost = Number.POSITIVE_INFINITY
      let bestD = -1
      let bestS = -1
      const maxD = Math.min(domKids.length - 1, di + ALIGN_LOOKAHEAD)
      const maxS = Math.min(srcKids.length - 1, si + ALIGN_LOOKAHEAD)
      for (let nd = di; nd <= maxD; nd += 1) {
        const tag = domTagName(domKids[nd]!)
        for (let ns = si; ns <= maxS; ns += 1) {
          if (tag === srcKids[ns]!.tag) {
            const cost = nd - di + (ns - si)
            if (cost < bestCost) {
              bestCost = cost
              bestD = nd
              bestS = ns
            }
          }
        }
      }

      if (bestD >= 0 && bestS >= 0) {
        di = bestD
        si = bestS
      } else {
        di += 1
        si += 1
      }
    }
  }

  pair(body, sourceRoot)
  alignChildren(body, sourceRoot)

  // Secondary flat preorder pass for any nodes reparented by HTML5 error recovery (e.g. `<a id="x"/>`).
  const allDom: E[] = []
  collectPreorderElements(body, allDom)
  const unmatchedDom = allDom.filter((el) => !domToSource.has(el))
  if (unmatchedDom.length > 0) {
    const allSrc: SourceElementNode[] = []
    collectPreorderSource(sourceRoot, allSrc)
    const unmatchedSrc = allSrc.filter((node) => !sourceToDom.has(node))

    let di = 0
    let si = 0
    while (di < unmatchedDom.length && si < unmatchedSrc.length) {
      const dEl = unmatchedDom[di]!
      const sNode = unmatchedSrc[si]!
      if (domTagName(dEl) === sNode.tag) {
        pair(dEl, sNode)
        di += 1
        si += 1
        continue
      }

      let found = false
      const maxD = Math.min(unmatchedDom.length - 1, di + ALIGN_LOOKAHEAD)
      const maxS = Math.min(unmatchedSrc.length - 1, si + ALIGN_LOOKAHEAD)
      let bestCost = Number.POSITIVE_INFINITY
      let bestD = -1
      let bestS = -1
      for (let nd = di; nd <= maxD; nd += 1) {
        const tag = domTagName(unmatchedDom[nd]!)
        for (let ns = si; ns <= maxS; ns += 1) {
          if (tag === unmatchedSrc[ns]!.tag) {
            const cost = nd - di + (ns - si)
            if (cost < bestCost) {
              bestCost = cost
              bestD = nd
              bestS = ns
              found = true
            }
          }
        }
      }

      if (found) {
        di = bestD
        si = bestS
      } else {
        di += 1
        si += 1
      }
    }
  }

  return { domToSource, sourceToDom }
}

/** Converts a character offset in `text` (LF or CRLF) to 1-based `{ line, column }`. */
export function offsetToLineColumn(text: string, sourceOffset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(sourceOffset, text.length))
  let line = 1
  let column = 1
  for (let i = 0; i < clamped; i += 1) {
    const ch = text[i]
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      line += 1
      column = 1
    } else if (ch === '\n') {
      line += 1
      column = 1
    } else {
      column += 1
    }
  }
  return { line, column }
}

function findDeepestSourceNode(node: SourceElementNode, offset: number): SourceElementNode | null {
  if (offset < node.openStart || offset > node.closeEnd) return null
  for (const child of node.children) {
    if (offset >= child.openStart && offset <= child.closeEnd) {
      return findDeepestSourceNode(child, offset) ?? child
    }
  }
  return node
}

/**
 * Resolves a character offset in raw chapter XHTML to the corresponding preview DOM element.
 * Returns `null` when the offset falls outside `<body>` (e.g. inside `<head>`).
 */
export function findPreviewElementForOffset<E extends DomElementLike>(
  body: E,
  xhtml: string,
  sourceOffset: number,
): E | null {
  const sourceRoot = parseBodySourceTree(xhtml)
  if (!sourceRoot) return null
  if (sourceOffset < sourceRoot.openStart || sourceOffset > sourceRoot.closeEnd) return null

  const { sourceToDom } = alignBodyDomWithSource(body, sourceRoot)
  let target = findDeepestSourceNode(sourceRoot, sourceOffset)

  // If the click landed on blank space directly between top-level blocks in `<body>`,
  // jump to the nearest following sibling block (or last preceding block at EOF).
  if (target === sourceRoot && sourceRoot.children.length > 0) {
    const next = sourceRoot.children.find((child) => child.openStart >= sourceOffset)
    target = next ?? sourceRoot.children[sourceRoot.children.length - 1]!
  }

  while (target && target !== sourceRoot) {
    const domEl = sourceToDom.get(target)
    if (domEl) return domEl
    target = target.parent
  }

  return null
}

const NAMED_ENTITY_LENGTH_TWO = new Set<string>()

function decodeSimpleEntity(entity: string): string | null {
  const numMatch = /^&#(\d+);$/.exec(entity)
  if (numMatch?.[1]) {
    const cp = Number.parseInt(numMatch[1], 10)
    if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
      try {
        return String.fromCodePoint(cp)
      } catch {
        return null
      }
    }
  }
  const hexMatch = /^&#x([0-9a-fA-F]+);$/i.exec(entity)
  if (hexMatch?.[1]) {
    const cp = Number.parseInt(hexMatch[1], 16)
    if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
      try {
        return String.fromCodePoint(cp)
      } catch {
        return null
      }
    }
  }
  switch (entity) {
    case '&amp;':
      return '&'
    case '&lt;':
      return '<'
    case '&gt;':
      return '>'
    case '&quot;':
      return '"'
    case '&apos;':
      return "'"
    case '&nbsp;':
      return '\u00a0'
    case '&mdash;':
      return '\u2014'
    case '&ndash;':
      return '\u2013'
    case '&hellip;':
      return '\u2026'
    case '&lsquo;':
      return '\u2018'
    case '&rsquo;':
      return '\u2019'
    case '&ldquo;':
      return '\u201c'
    case '&rdquo;':
      return '\u201d'
    default:
      if (/^&[a-zA-Z][a-zA-Z0-9]+;$/.test(entity)) {
        return NAMED_ENTITY_LENGTH_TWO.has(entity) ? '  ' : ' '
      }
      return null
  }
}

function decodeRawSegmentText(raw: string): string {
  let out = ''
  let i = 0
  while (i < raw.length) {
    if (raw[i] === '\r' && raw[i + 1] === '\n') {
      out += '\n'
      i += 2
      continue
    }
    if (raw[i] === '&') {
      const semi = raw.indexOf(';', i + 1)
      if (semi > i && semi - i <= 24) {
        const entity = raw.slice(i, semi + 1)
        const decoded = decodeSimpleEntity(entity)
        if (decoded !== null) {
          out += decoded
          i = semi + 1
          continue
        }
      }
    }
    out += raw[i]
    i += 1
  }
  return out
}

/**
 * Maps a character offset inside a decoded DOM `Text` node back into the raw XHTML text segment,
 * accounting for CRLF normalization and XML/HTML character entities.
 */
export function mapDecodedOffsetToRawSegment(raw: string, decodedOffset: number): number {
  const target = Math.max(0, decodedOffset)
  let rawIdx = 0
  let decodedIdx = 0

  while (rawIdx < raw.length && decodedIdx < target) {
    if (raw[rawIdx] === '\r' && raw[rawIdx + 1] === '\n') {
      rawIdx += 2
      decodedIdx += 1
      continue
    }
    if (raw[rawIdx] === '&') {
      const semi = raw.indexOf(';', rawIdx + 1)
      if (semi > rawIdx && semi - rawIdx <= 24) {
        const entity = raw.slice(rawIdx, semi + 1)
        const decoded = decodeSimpleEntity(entity)
        if (decoded !== null) {
          rawIdx = semi + 1
          decodedIdx += decoded.length
          continue
        }
      }
    }
    rawIdx += 1
    decodedIdx += 1
  }

  return rawIdx
}

function resolveSegmentForTextNode<E extends DomElementLike>(
  domEl: E,
  srcNode: SourceElementNode,
  caretTextNode: DomNodeLike,
): SourceTextSegment | null {
  if (srcNode.textSegments.length === 0) return null

  const textValue = caretTextNode.nodeValue ?? ''
  let textIndex = -1
  let seen = 0
  for (let i = 0; i < domEl.childNodes.length; i += 1) {
    const child = domEl.childNodes[i]!
    if (child.nodeType !== 3) continue
    if (child === caretTextNode) {
      textIndex = seen
      break
    }
    seen += 1
  }

  const normalizedTarget = textValue.replace(/\r\n?/g, '\n')
  if (textIndex >= 0 && textIndex < srcNode.textSegments.length) {
    const candidate = srcNode.textSegments[textIndex]!
    if (decodeRawSegmentText(candidate.raw) === normalizedTarget) {
      return candidate
    }
  }

  // Fallback: match by exact decoded text or trimmed non-empty content.
  for (const seg of srcNode.textSegments) {
    if (decodeRawSegmentText(seg.raw) === normalizedTarget) {
      return seg
    }
  }

  const trimmedTarget = normalizedTarget.trim()
  if (trimmedTarget.length > 0) {
    for (const seg of srcNode.textSegments) {
      if (decodeRawSegmentText(seg.raw).trim() === trimmedTarget) {
        return seg
      }
    }
  }

  if (textIndex >= 0 && textIndex < srcNode.textSegments.length) {
    return srcNode.textSegments[textIndex]!
  }
  return srcNode.textSegments[0] ?? null
}

/**
 * Resolves a clicked DOM element (and optional caret text node + offset) in the preview iframe
 * back to the corresponding character offset and 1-based `{ line, column }` in raw XHTML.
 */
export function findSourceLocationForDomClick<E extends DomElementLike>(
  body: E,
  xhtml: string,
  clickedElement: E | null,
  caret?: { node: DomNodeLike; offset: number } | null,
): SourceLocation | null {
  const sourceRoot = parseBodySourceTree(xhtml)
  if (!sourceRoot) return null

  const { domToSource } = alignBodyDomWithSource(body, sourceRoot)

  // Prefer the caret's parent element when the caret landed inside a direct text child of a nested element.
  let startEl: E | null = clickedElement
  if (caret?.node.nodeType === 3 && caret.node.parentElement) {
    startEl = caret.node.parentElement as E
  }

  let cursor: E | null = startEl
  let matchedEl: E | null = null
  let matchedSrc: SourceElementNode | null = null
  while (cursor) {
    const src = domToSource.get(cursor)
    if (src && src !== sourceRoot) {
      matchedEl = cursor
      matchedSrc = src
      break
    }
    if (cursor === body) break
    cursor = (cursor.parentElement as E | null | undefined) ?? null
  }

  if (!matchedSrc || !matchedEl) return null

  let sourceOffset = matchedSrc.openStart
  if (caret && caret.node.nodeType === 3 && caret.node.parentElement === matchedEl) {
    const segment = resolveSegmentForTextNode(matchedEl, matchedSrc, caret.node)
    if (segment) {
      const localOffset = mapDecodedOffsetToRawSegment(segment.raw, caret.offset)
      sourceOffset = Math.min(segment.end, segment.start + localOffset)
    }
  }

  const { line, column } = offsetToLineColumn(xhtml, sourceOffset)
  return {
    sourceOffset,
    line,
    column,
    elementStart: matchedSrc.openStart,
    elementEnd: matchedSrc.closeEnd,
  }
}
