import { isIslandTagName } from './wysiwygXhtml'

/**
 * Pure selection, class-list, and DOM mutation primitives for the WYSIWYG chapter editor.
 * See ADR 2026-11-20-wysiwyg-editing-mode and ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */

export type BlockTag = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'pre'
export type InlineTag = 'strong' | 'em' | 'code' | 'sup' | 'sub' | 'del' | 'mark'
export type ListTag = 'ul' | 'ol'

export const ALIGN_CLASSES = ['align-left', 'align-center', 'align-right', 'align-justify'] as const
export type AlignClass = (typeof ALIGN_CLASSES)[number]

export const INDENT_CLASSES = ['noindent', 'hanging-indent'] as const
export type IndentClass = (typeof INDENT_CLASSES)[number]

export const IMAGE_WIDTH_CLASSES = ['img-w100', 'img-w80', 'img-w60', 'img-w40'] as const
export type ImageWidthClass = (typeof IMAGE_WIDTH_CLASSES)[number]

const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'blockquote', 'li', 'pre', 'figcaption'])
const CONVERTIBLE_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div'])
const INLINE_FORMAT_TAGS = new Set(['strong', 'b', 'em', 'i', 'code', 'sup', 'sub', 'u', 's', 'del', 'strike', 'mark'])
const INLINE_EQUIVALENTS: Record<InlineTag, string[]> = {
  strong: ['strong', 'b'],
  em: ['em', 'i'],
  code: ['code'],
  sup: ['sup'],
  sub: ['sub'],
  del: ['del', 's', 'strike'],
  mark: ['mark'],
}

/** Splits an HTML `class` attribute into deduplicated valid tokens. */
export function parseClassTokens(raw: string | null | undefined): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/\s+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * Toggles one mutually-exclusive class inside `group` (e.g. align-left/center/right/justify).
 * Passing the currently active class or `null` clears every class in `group`.
 */
export function toggleExclusiveClassInList(
  existing: readonly string[],
  group: readonly string[],
  target: string | null,
): string[] {
  const groupSet = new Set(group)
  const hadTarget = target !== null && existing.includes(target)
  const filtered = existing.filter((cls) => !groupSet.has(cls))
  if (target && !hadTarget) {
    filtered.push(target)
  }
  return filtered
}

/** Toggles a single class token in a class list. */
export function toggleClassInList(existing: readonly string[], className: string): string[] {
  const clean = className.trim()
  if (!clean) return [...existing]
  if (existing.includes(clean)) return existing.filter((c) => c !== clean)
  return [...existing, clean]
}

export function applyClassTokens(el: Element, tokens: readonly string[]): void {
  const clean = parseClassTokens(tokens.join(' '))
  if (clean.length === 0) el.removeAttribute('class')
  else el.setAttribute('class', clean.join(' '))
}

export function findAncestor(
  node: Node | null,
  boundary: Element,
  predicate: (el: Element) => boolean,
): Element | null {
  let current: Node | null = node
  while (current && current !== boundary) {
    if (current.nodeType === 1 && predicate(current as Element)) {
      return current as Element
    }
    current = current.parentNode
  }
  return null
}

export function findIslandAncestor(node: Node | null, body: Element): Element | null {
  return findAncestor(
    node,
    body,
    (el) => el.hasAttribute('data-booksmith-island') || isIslandTagName(el.tagName),
  )
}

export function findBlockAncestor(node: Node | null, body: Element): Element | null {
  return findAncestor(node, body, (el) => BLOCK_TAGS.has(el.tagName.toLowerCase()))
}

export function currentBlockTag(selection: Selection | null, body: Element): BlockTag | 'other' {
  if (!selection || selection.rangeCount === 0) return 'p'
  const blockquote = findAncestor(selection.anchorNode, body, (el) => el.tagName.toLowerCase() === 'blockquote')
  const pre = findAncestor(selection.anchorNode, body, (el) => el.tagName.toLowerCase() === 'pre')
  if (pre) return 'pre'
  const block = findBlockAncestor(selection.anchorNode, body)
  if (!block) return blockquote ? 'blockquote' : 'p'
  const tag = block.tagName.toLowerCase()
  if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') return tag
  if (tag === 'blockquote' || blockquote) return 'blockquote'
  if (tag === 'p') return 'p'
  return 'other'
}

export function currentListTag(selection: Selection | null, body: Element): ListTag | null {
  if (!selection || selection.rangeCount === 0) return null
  const list = findAncestor(selection.anchorNode, body, (el) => {
    const t = el.tagName.toLowerCase()
    return t === 'ul' || t === 'ol'
  })
  if (!list) return null
  return list.tagName.toLowerCase() as ListTag
}

export function isInlineActive(selection: Selection | null, body: Element, tag: InlineTag): boolean {
  if (!selection || selection.rangeCount === 0) return false
  const names = INLINE_EQUIVALENTS[tag]
  return Boolean(findAncestor(selection.anchorNode, body, (el) => names.includes(el.tagName.toLowerCase())))
}

export function getBlockClasses(selection: Selection | null, body: Element): string[] {
  if (!selection || selection.rangeCount === 0) return []
  const block = findBlockAncestor(selection.anchorNode, body)
  if (!block) return []
  return parseClassTokens(block.getAttribute('class'))
}

export function setBlockClasses(selection: Selection, body: Element, classes: readonly string[]): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.startContainer, body)) return false
  const block = findBlockAncestor(range.startContainer, body)
  if (!block) return false
  applyClassTokens(block, classes)
  return true
}

export function toggleBlockExclusiveClass(
  selection: Selection,
  body: Element,
  group: readonly string[],
  target: string | null,
): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.startContainer, body)) return false
  const block = findBlockAncestor(range.startContainer, body)
  if (!block) return false
  const current = parseClassTokens(block.getAttribute('class'))
  const next = toggleExclusiveClassInList(current, group, target)
  applyClassTokens(block, next)
  return true
}

export function toggleBlockClass(selection: Selection, body: Element, className: string): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.startContainer, body)) return false
  const block = findBlockAncestor(range.startContainer, body)
  if (!block) return false
  const current = parseClassTokens(block.getAttribute('class'))
  const next = toggleClassInList(current, className)
  applyClassTokens(block, next)
  return true
}

function selectEndOf(doc: Document, selection: Selection, el: Element): void {
  const nextRange = doc.createRange()
  nextRange.selectNodeContents(el)
  nextRange.collapse(false)
  selection.removeAllRanges()
  selection.addRange(nextRange)
}

function unwrapElement(el: Element): void {
  const parent = el.parentNode
  if (!parent) return
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el)
  }
  parent.removeChild(el)
}

/** Converts the block containing the caret/selection to `p`, `h1`–`h4`, `blockquote`, or `pre`. */
export function setBlockTag(doc: Document, selection: Selection, body: Element, targetTag: BlockTag): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.startContainer, body)) return false

  // Blockquote wrapping / unwrapping
  if (targetTag === 'blockquote') {
    const existingQuote = findAncestor(range.startContainer, body, (el) => el.tagName.toLowerCase() === 'blockquote')
    if (existingQuote) {
      const firstChild = existingQuote.firstElementChild
      unwrapElement(existingQuote)
      if (firstChild) selectEndOf(doc, selection, firstChild)
      return true
    }
    const block = findBlockAncestor(range.startContainer, body)
    const quote = doc.createElement('blockquote')
    if (block && block.parentNode) {
      block.parentNode.insertBefore(quote, block)
      quote.appendChild(block)
      selectEndOf(doc, selection, block)
      return true
    }
    const p = doc.createElement('p')
    if (!range.collapsed) p.appendChild(range.extractContents())
    else p.appendChild(doc.createElement('br'))
    quote.appendChild(p)
    range.insertNode(quote)
    selectEndOf(doc, selection, p)
    return true
  }

  // Code block (`<pre><code>...</code></pre>`)
  if (targetTag === 'pre') {
    const existingPre = findAncestor(range.startContainer, body, (el) => el.tagName.toLowerCase() === 'pre')
    if (existingPre) return false
    const block = findBlockAncestor(range.startContainer, body)
    const pre = doc.createElement('pre')
    const code = doc.createElement('code')
    if (block && block.parentNode && CONVERTIBLE_BLOCK_TAGS.has(block.tagName.toLowerCase())) {
      code.textContent = block.textContent ?? ''
      pre.appendChild(code)
      block.parentNode.replaceChild(pre, block)
      selectEndOf(doc, selection, code)
      return true
    }
    code.textContent = !range.collapsed ? range.toString() : ''
    if (!range.collapsed) range.deleteContents()
    pre.appendChild(code)
    range.insertNode(pre)
    selectEndOf(doc, selection, code)
    return true
  }

  // Switching out of `<pre>` back to `<p>` / heading
  const existingPre = findAncestor(range.startContainer, body, (el) => el.tagName.toLowerCase() === 'pre')
  if (existingPre && existingPre.parentNode) {
    const replacement = doc.createElement(targetTag)
    replacement.textContent = existingPre.textContent ?? ''
    existingPre.parentNode.replaceChild(replacement, existingPre)
    selectEndOf(doc, selection, replacement)
    return true
  }

  // Switching out of `<blockquote>` when choosing `<p>`
  const existingQuote = findAncestor(range.startContainer, body, (el) => el.tagName.toLowerCase() === 'blockquote')
  if (existingQuote && targetTag === 'p') {
    const innerBlock = findBlockAncestor(range.startContainer, existingQuote)
    if (innerBlock && innerBlock.tagName.toLowerCase() === 'p') {
      unwrapElement(existingQuote)
      selectEndOf(doc, selection, innerBlock)
      return true
    }
  }

  const block = findBlockAncestor(range.startContainer, body)
  if (!block) {
    const container = doc.createElement(targetTag)
    if (!range.collapsed) {
      container.appendChild(range.extractContents())
      range.insertNode(container)
    } else {
      container.appendChild(doc.createElement('br'))
      range.insertNode(container)
    }
    selectEndOf(doc, selection, container)
    return true
  }

  const currentTag = block.tagName.toLowerCase()
  if (currentTag === targetTag) return false
  if (!CONVERTIBLE_BLOCK_TAGS.has(currentTag)) return false

  const replacement = doc.createElement(targetTag)
  for (const attr of Array.from(block.attributes)) {
    replacement.setAttribute(attr.name, attr.value)
  }
  while (block.firstChild) {
    replacement.appendChild(block.firstChild)
  }
  block.parentNode?.replaceChild(replacement, block)
  selectEndOf(doc, selection, replacement)
  return true
}

/** Toggles or switches an unordered (`<ul>`) / ordered (`<ol>`) list around the current block. */
export function toggleList(doc: Document, selection: Selection, body: Element, listTag: ListTag): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.startContainer, body)) return false

  const existingList = findAncestor(range.startContainer, body, (el) => {
    const t = el.tagName.toLowerCase()
    return t === 'ul' || t === 'ol'
  })

  if (existingList && existingList.parentNode) {
    const existingTag = existingList.tagName.toLowerCase() as ListTag
    if (existingTag !== listTag) {
      // Switch `<ul>` <-> `<ol>` in place
      const replacement = doc.createElement(listTag)
      for (const attr of Array.from(existingList.attributes)) {
        replacement.setAttribute(attr.name, attr.value)
      }
      while (existingList.firstChild) replacement.appendChild(existingList.firstChild)
      existingList.parentNode.replaceChild(replacement, existingList)
      const firstLi = replacement.querySelector('li')
      if (firstLi) selectEndOf(doc, selection, firstLi)
      return true
    }

    // Same list type: unwrap current `<li>` back into a `<p>`
    const li = findAncestor(range.startContainer, existingList, (el) => el.tagName.toLowerCase() === 'li')
    if (!li) return false
    const p = doc.createElement('p')
    while (li.firstChild) p.appendChild(li.firstChild)
    if (!p.firstChild) p.appendChild(doc.createElement('br'))

    const siblings = Array.from(existingList.children)
    const idx = siblings.indexOf(li)
    if (siblings.length <= 1) {
      existingList.parentNode.replaceChild(p, existingList)
    } else if (idx === 0) {
      existingList.parentNode.insertBefore(p, existingList)
      li.remove()
    } else if (idx === siblings.length - 1) {
      existingList.parentNode.insertBefore(p, existingList.nextSibling)
      li.remove()
    } else {
      const tailList = doc.createElement(existingTag)
      for (let i = idx + 1; i < siblings.length; i += 1) {
        tailList.appendChild(siblings[i]!)
      }
      li.remove()
      existingList.parentNode.insertBefore(p, existingList.nextSibling)
      existingList.parentNode.insertBefore(tailList, p.nextSibling)
    }
    selectEndOf(doc, selection, p)
    return true
  }

  const block = findBlockAncestor(range.startContainer, body)
  const list = doc.createElement(listTag)
  const li = doc.createElement('li')
  if (block && block.parentNode && CONVERTIBLE_BLOCK_TAGS.has(block.tagName.toLowerCase())) {
    while (block.firstChild) li.appendChild(block.firstChild)
    list.appendChild(li)
    block.parentNode.replaceChild(list, block)
  } else {
    if (!range.collapsed) li.appendChild(range.extractContents())
    else li.appendChild(doc.createElement('br'))
    list.appendChild(li)
    range.insertNode(list)
  }
  selectEndOf(doc, selection, li)
  return true
}

/** Indents the current `<li>` into a nested list inside its previous sibling `<li>`. */
export function indentListItem(doc: Document, selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  const li = findAncestor(selection.anchorNode, body, (el) => el.tagName.toLowerCase() === 'li')
  if (!li || !li.parentElement) return false
  const parentList = li.parentElement
  const listTag = parentList.tagName.toLowerCase()
  if (listTag !== 'ul' && listTag !== 'ol') return false

  const prevLi = li.previousElementSibling
  if (!prevLi || prevLi.tagName.toLowerCase() !== 'li') return false

  let subList = Array.from(prevLi.children).find((el) => el.tagName.toLowerCase() === listTag)
  if (!subList) {
    subList = doc.createElement(listTag)
    prevLi.appendChild(subList)
  }
  subList.appendChild(li)
  selectEndOf(doc, selection, li)
  return true
}

/** Outdents a nested `<li>` one level up (or unwraps top-level `<li>` into `<p>`). */
export function outdentListItem(doc: Document, selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  const li = findAncestor(selection.anchorNode, body, (el) => el.tagName.toLowerCase() === 'li')
  if (!li || !li.parentElement) return false
  const parentList = li.parentElement
  const listTag = parentList.tagName.toLowerCase()
  if (listTag !== 'ul' && listTag !== 'ol') return false

  const ancestorLi = findAncestor(parentList.parentNode, body, (el) => el.tagName.toLowerCase() === 'li')
  if (!ancestorLi || !ancestorLi.parentElement) {
    return toggleList(doc, selection, body, listTag)
  }

  // Move trailing siblings into a sublist of `li` so order stays intact.
  const trailing: Element[] = []
  let next = li.nextElementSibling
  while (next) {
    trailing.push(next)
    next = next.nextElementSibling
  }
  if (trailing.length > 0) {
    const sub = doc.createElement(listTag)
    for (const item of trailing) sub.appendChild(item)
    li.appendChild(sub)
  }

  ancestorLi.parentElement.insertBefore(li, ancestorLi.nextSibling)
  if (parentList.children.length === 0) parentList.remove()
  selectEndOf(doc, selection, li)
  return true
}

/** Splits an inline ancestor at the range boundary when only a slice of it should be unwrapped. */
function unwrapRangeFromTag(doc: Document, selection: Selection, body: Element, tagNames: string[]): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  const ancestor = findAncestor(range.commonAncestorContainer, body, (el) =>
    tagNames.includes(el.tagName.toLowerCase()),
  )
  if (!ancestor) return false

  if (range.collapsed) {
    unwrapElement(ancestor)
    return true
  }

  const beforeRange = doc.createRange()
  beforeRange.setStart(ancestor, 0)
  beforeRange.setEnd(range.startContainer, range.startOffset)
  const beforeFrag = beforeRange.extractContents()

  const selectedFrag = range.extractContents()

  const afterRange = doc.createRange()
  afterRange.selectNodeContents(ancestor)
  const afterFrag = afterRange.extractContents()

  const parent = ancestor.parentNode
  if (!parent) return false

  if (beforeFrag.textContent || beforeFrag.querySelector?.('*')) {
    const beforeEl = doc.createElement(ancestor.tagName.toLowerCase())
    beforeEl.appendChild(beforeFrag)
    parent.insertBefore(beforeEl, ancestor)
  }

  const insertedNodes = Array.from(selectedFrag.childNodes)
  parent.insertBefore(selectedFrag, ancestor)

  if (afterFrag.textContent || afterFrag.querySelector?.('*')) {
    const afterEl = doc.createElement(ancestor.tagName.toLowerCase())
    afterEl.appendChild(afterFrag)
    parent.insertBefore(afterEl, ancestor)
  }

  parent.removeChild(ancestor)

  if (insertedNodes.length > 0) {
    const nextRange = doc.createRange()
    nextRange.setStartBefore(insertedNodes[0]!)
    nextRange.setEndAfter(insertedNodes[insertedNodes.length - 1]!)
    selection.removeAllRanges()
    selection.addRange(nextRange)
  }
  return true
}

export function toggleInlineFormat(doc: Document, selection: Selection, body: Element, tag: InlineTag): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false

  const equivalents = INLINE_EQUIVALENTS[tag]
  const existing = findAncestor(range.commonAncestorContainer, body, (el) =>
    equivalents.includes(el.tagName.toLowerCase()),
  )
  if (existing) {
    return unwrapRangeFromTag(doc, selection, body, equivalents)
  }

  if (range.collapsed) return false

  const fragment = range.extractContents()
  const wrapper = doc.createElement(tag)
  wrapper.appendChild(fragment)
  for (const nested of Array.from(wrapper.querySelectorAll(equivalents.join(',')))) {
    unwrapElement(nested)
  }
  range.insertNode(wrapper)

  const nextRange = doc.createRange()
  nextRange.selectNodeContents(wrapper)
  selection.removeAllRanges()
  selection.addRange(nextRange)
  return true
}

export function insertRubyAnnotation(
  doc: Document,
  selection: Selection,
  body: Element,
  rtText: string,
  baseFallback?: string,
): boolean {
  const annotation = rtText.trim()
  if (!annotation || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false

  const ruby = doc.createElement('ruby')
  const baseText = !range.collapsed ? range.toString() : baseFallback?.trim() || '字'
  if (!range.collapsed) range.deleteContents()
  ruby.appendChild(doc.createTextNode(baseText))
  const rt = doc.createElement('rt')
  rt.textContent = annotation
  ruby.appendChild(rt)
  range.insertNode(ruby)

  const after = doc.createRange()
  after.setStartAfter(ruby)
  after.collapse(true)
  selection.removeAllRanges()
  selection.addRange(after)
  return true
}

export function clearInlineFormatting(selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false

  if (range.collapsed) {
    let changed = false
    let ancestor = findAncestor(range.startContainer, body, (el) =>
      INLINE_FORMAT_TAGS.has(el.tagName.toLowerCase()),
    )
    while (ancestor) {
      unwrapElement(ancestor)
      changed = true
      ancestor = findAncestor(range.startContainer, body, (el) =>
        INLINE_FORMAT_TAGS.has(el.tagName.toLowerCase()),
      )
    }
    return changed
  }

  const fragment = range.extractContents()
  const scratch = body.ownerDocument.createElement('div')
  scratch.appendChild(fragment)
  for (const el of Array.from(scratch.querySelectorAll(Array.from(INLINE_FORMAT_TAGS).join(',')))) {
    unwrapElement(el)
  }
  const cleanFrag = body.ownerDocument.createDocumentFragment()
  while (scratch.firstChild) cleanFrag.appendChild(scratch.firstChild)
  const first = cleanFrag.firstChild
  const last = cleanFrag.lastChild
  range.insertNode(cleanFrag)

  if (first && last) {
    const nextRange = body.ownerDocument.createRange()
    nextRange.setStartBefore(first)
    nextRange.setEndAfter(last)
    selection.removeAllRanges()
    selection.addRange(nextRange)
  }
  return true
}

function insertBlockAfterCurrent(doc: Document, selection: Selection, body: Element, el: Element): void {
  const range = selection.getRangeAt(0)
  const block = findBlockAncestor(range.startContainer, body)
  if (block && block.parentNode) {
    block.parentNode.insertBefore(el, block.nextSibling)
  } else {
    range.collapse(false)
    range.insertNode(el)
  }
  const nextP = el.nextElementSibling
  if (nextP) {
    const nextRange = doc.createRange()
    nextRange.setStart(nextP, 0)
    nextRange.collapse(true)
    selection.removeAllRanges()
    selection.addRange(nextRange)
  } else {
    const p = doc.createElement('p')
    p.appendChild(doc.createElement('br'))
    el.parentNode?.insertBefore(p, el.nextSibling)
    const nextRange = doc.createRange()
    nextRange.setStart(p, 0)
    nextRange.collapse(true)
    selection.removeAllRanges()
    selection.addRange(nextRange)
  }
}

export function insertHorizontalRule(doc: Document, selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  if (findIslandAncestor(selection.getRangeAt(0).startContainer, body)) return false
  const hr = doc.createElement('hr')
  insertBlockAfterCurrent(doc, selection, body, hr)
  return true
}

export function insertSceneBreak(
  doc: Document,
  selection: Selection,
  body: Element,
  symbol = '* * *',
): boolean {
  if (selection.rangeCount === 0) return false
  if (findIslandAncestor(selection.getRangeAt(0).startContainer, body)) return false
  const p = doc.createElement('p')
  p.setAttribute('class', 'scene-break')
  p.textContent = symbol
  insertBlockAfterCurrent(doc, selection, body, p)
  return true
}

export function insertPageBreak(doc: Document, selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  if (findIslandAncestor(selection.getRangeAt(0).startContainer, body)) return false
  const div = doc.createElement('div')
  div.setAttribute('class', 'page-break')
  insertBlockAfterCurrent(doc, selection, body, div)
  return true
}

export function insertTextAtRange(doc: Document, selection: Selection, body: Element, text: string): boolean {
  if (!text || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false
  range.deleteContents()
  const node = doc.createTextNode(text)
  range.insertNode(node)
  const after = doc.createRange()
  after.setStartAfter(node)
  after.collapse(true)
  selection.removeAllRanges()
  selection.addRange(after)
  return true
}

export function insertSanitizedHtmlAtRange(doc: Document, selection: Selection, body: Element, html: string): boolean {
  if (!html || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false

  const scratch = doc.createElement('div')
  scratch.innerHTML = html
  const nodes = Array.from(scratch.childNodes)
  if (nodes.length === 0) return false

  const hasBlock = nodes.some(
    (node) => node.nodeType === 1 && BLOCK_TAGS.has((node as Element).tagName.toLowerCase()),
  )
  range.deleteContents()

  if (hasBlock) {
    const block = findBlockAncestor(range.startContainer, body)
    if (block && block.parentNode && (block.textContent ?? '').trim() === '') {
      const parent = block.parentNode
      let lastInserted: Node | null = null
      for (const n of nodes) {
        parent.insertBefore(n, block)
        lastInserted = n
      }
      block.remove()
      if (lastInserted) {
        const after = doc.createRange()
        after.setStartAfter(lastInserted)
        after.collapse(true)
        selection.removeAllRanges()
        selection.addRange(after)
      }
      return true
    }
  }

  const frag = doc.createDocumentFragment()
  let lastNode: Node | null = null
  for (const n of nodes) {
    frag.appendChild(n)
    lastNode = n
  }
  range.insertNode(frag)
  if (lastNode) {
    const after = doc.createRange()
    after.setStartAfter(lastNode)
    after.collapse(true)
    selection.removeAllRanges()
    selection.addRange(after)
  }
  return true
}

export function applyLink(doc: Document, selection: Selection, body: Element, href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed) return false
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (findIslandAncestor(range.commonAncestorContainer, body)) return false

  const existing = findAncestor(range.commonAncestorContainer, body, (el) => el.tagName.toLowerCase() === 'a')
  if (existing) {
    existing.setAttribute('href', trimmed)
    return true
  }

  const anchor = doc.createElement('a')
  anchor.setAttribute('href', trimmed)
  if (range.collapsed) {
    anchor.textContent = trimmed
    range.insertNode(anchor)
  } else {
    anchor.appendChild(range.extractContents())
    range.insertNode(anchor)
  }

  const nextRange = doc.createRange()
  nextRange.selectNodeContents(anchor)
  selection.removeAllRanges()
  selection.addRange(nextRange)
  return true
}

export function removeAnchor(anchor: Element): boolean {
  if (!anchor.parentNode) return false
  unwrapElement(anchor)
  return true
}

export function insertImageAtRange(
  doc: Document,
  range: Range,
  blobUrl: string,
  relativeSrc: string,
  alt: string,
  options?: { withCaption?: boolean; captionText?: string; widthClass?: ImageWidthClass | null; body?: Element },
): HTMLImageElement {
  const img = doc.createElement('img')
  img.setAttribute('src', blobUrl)
  img.setAttribute('data-booksmith-src', relativeSrc)
  img.setAttribute('alt', alt)
  if (options?.widthClass) {
    img.setAttribute('class', options.widthClass)
  }

  if (options?.withCaption) {
    const figure = doc.createElement('figure')
    figure.setAttribute('class', 'figure-block')
    figure.appendChild(img)
    const figcaption = doc.createElement('figcaption')
    figcaption.textContent = options.captionText?.trim() || alt || '图注'
    figure.appendChild(figcaption)

    const body = options.body ?? doc.body
    const block = body ? findBlockAncestor(range.startContainer, body) : null
    if (block && block.parentNode && block.tagName.toLowerCase() === 'p') {
      if ((block.textContent ?? '').trim() === '') {
        block.parentNode.replaceChild(figure, block)
      } else {
        block.parentNode.insertBefore(figure, block.nextSibling)
      }
    } else {
      range.deleteContents()
      range.insertNode(figure)
    }

    const selection = doc.defaultView?.getSelection()
    if (selection) selectEndOf(doc, selection, figcaption)
    return img
  }

  range.deleteContents()
  range.insertNode(img)
  const nextRange = doc.createRange()
  nextRange.setStartAfter(img)
  nextRange.collapse(true)
  const selection = doc.defaultView?.getSelection()
  if (selection) {
    selection.removeAllRanges()
    selection.addRange(nextRange)
  }
  return img
}

export function findFigureAncestor(img: Element, body: Element): Element | null {
  return findAncestor(img.parentNode, body, (el) => el.tagName.toLowerCase() === 'figure')
}

export function getFigureCaptionText(img: Element, body: Element): string | null {
  const figure = findFigureAncestor(img, body)
  if (!figure) return null
  const cap = figure.querySelector('figcaption')
  return cap ? (cap.textContent ?? '') : ''
}

export function setImageCaption(
  doc: Document,
  img: HTMLImageElement,
  body: Element,
  caption: string | null,
): boolean {
  const existingFigure = findFigureAncestor(img, body)
  if (caption === null) {
    if (!existingFigure || !existingFigure.parentNode) return false
    const p = doc.createElement('p')
    p.appendChild(img)
    existingFigure.parentNode.replaceChild(p, existingFigure)
    return true
  }

  const text = caption.trim()
  if (existingFigure) {
    let figcaption = existingFigure.querySelector('figcaption')
    if (!figcaption) {
      figcaption = doc.createElement('figcaption')
      existingFigure.appendChild(figcaption)
    }
    figcaption.textContent = text || '图注'
    return true
  }

  const figure = doc.createElement('figure')
  figure.setAttribute('class', 'figure-block')
  const figcaption = doc.createElement('figcaption')
  figcaption.textContent = text || '图注'

  const parentBlock = findBlockAncestor(img.parentNode, body)
  if (
    parentBlock &&
    parentBlock.parentNode &&
    parentBlock.tagName.toLowerCase() === 'p' &&
    parentBlock.childNodes.length === 1 &&
    parentBlock.firstChild === img
  ) {
    parentBlock.parentNode.replaceChild(figure, parentBlock)
    figure.appendChild(img)
    figure.appendChild(figcaption)
    return true
  }

  if (!img.parentNode) return false
  img.parentNode.insertBefore(figure, img)
  figure.appendChild(img)
  figure.appendChild(figcaption)
  return true
}

export function getImageWidthClass(img: Element): ImageWidthClass | null {
  const tokens = parseClassTokens(img.getAttribute('class'))
  for (const cls of IMAGE_WIDTH_CLASSES) {
    if (tokens.includes(cls)) return cls
  }
  return null
}

export function setImageWidthClass(img: Element, widthClass: ImageWidthClass | null): void {
  const current = parseClassTokens(img.getAttribute('class'))
  const next = toggleExclusiveClassInList(current, IMAGE_WIDTH_CLASSES, widthClass)
  applyClassTokens(img, next)
}

export function replaceImageSource(img: HTMLImageElement, blobUrl: string, relativeSrc: string): void {
  img.setAttribute('src', blobUrl)
  img.setAttribute('data-booksmith-src', relativeSrc)
  img.removeAttribute('data-missing')
}

/** Keeps Enter at the end of a heading creating a clean `<p>` rather than a bare `<div>`. */
export function splitHeadingOnEnter(doc: Document, selection: Selection, body: Element): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (!range.collapsed) return false
  const block = findBlockAncestor(range.startContainer, body)
  if (!block || !/^h[1-6]$/i.test(block.tagName)) return false

  const tailRange = doc.createRange()
  tailRange.setStart(range.startContainer, range.startOffset)
  tailRange.setEnd(block, block.childNodes.length)
  if (tailRange.toString().length > 0) return false

  const paragraph = doc.createElement('p')
  paragraph.appendChild(doc.createElement('br'))
  block.parentNode?.insertBefore(paragraph, block.nextSibling)

  const nextRange = doc.createRange()
  nextRange.setStart(paragraph, 0)
  nextRange.collapse(true)
  selection.removeAllRanges()
  selection.addRange(nextRange)
  return true
}
