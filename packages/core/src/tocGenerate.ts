import { dirname, relativePath, resolvePath, splitFragment } from './path'
import { computeHeadingSectionMetrics, countVisibleXhtmlChars } from './sections'
import { cloneToc, flattenToc, getTocEntry, normalizeTocPaths, type TocEntry, type TocPath } from './toc'
import type { EpubPackage } from './types'
import type { XmlCodec } from './xml'

export interface DocumentAnchor {
  id: string
  tag: string
  label: string
}

export interface ScannedHeading {
  /** Stable key `${path}#${headingIndex}` used to identify candidates across preview interactions. */
  key: string
  /** Archive path of the chapter containing this heading. */
  path: string
  /** Heading level 1..6 (0 for untitled spine fallback entries). */
  level: number
  /** Plain normalized text of the heading. */
  label: string
  /** Existing element id (or inner anchor id/name), or empty string if absent. */
  id: string
  /** 0-based order among all h1–h6 headings in `path`, or -1 for untitled fallback. */
  headingIndex: number
  /** 1-based line number of the opening `<h1..h6>` tag in the chapter source, when located. */
  line?: number
  /** 1-based ending line number of this heading's section (up to the next same/higher-level heading or body end). */
  endLine?: number
  /** Visible body character count under this heading (excluding the heading text itself). */
  charCount?: number
}

export interface ScanHeadingsOptions {
  /** Heading levels to include (1..6). Defaults to all levels [1, 2, 3, 4, 5, 6]. */
  levels?: number[]
  /** When true, spine documents without matched headings produce a level-0 fallback candidate. */
  includeUntitledSpine?: boolean
  /** Optional explicit archive paths to scan instead of all spine chapters. */
  paths?: string[]
}

export interface GeneratedTocCandidate extends ScannedHeading {
  /** Resolved href relative to `tocPath` (using existing or planned id). */
  href: string
  /** True when applying with `injectMissingIds` will write a new id into the chapter. */
  willInjectId: boolean
  /** True when an existing TOC already references this target. */
  alreadyInToc: boolean
}

export interface GenerateTocOptions {
  /** Heading levels to include (1..6). Defaults to [1, 2, 3]. */
  levels?: number[]
  /** Include spine chapters that have no matching headings using `<title>` or filename. */
  includeUntitledSpine?: boolean
  /** Write unique `toc-N` ids to selected headings that lack an id. Defaults to true. */
  injectMissingIds?: boolean
  /** `'replace'` builds a fresh tree; `'append_missing'` preserves existing entries and appends new ones. */
  mode?: 'replace' | 'append_missing'
  /** Existing TOC tree, required for `append_missing` and `alreadyInToc` flags. */
  existingEntries?: TocEntry[]
  /** Optional whitelist of candidate keys to include (used by interactive preview). */
  selectedKeys?: ReadonlySet<string> | string[]
  /** Optional per-candidate level overrides (used by interactive preview). */
  levelOverrides?: Readonly<Record<string, number>>
}

export interface GenerateTocResult {
  entries: TocEntry[]
  addedCount: number
  injectedIdCount: number
  updatedChapters: Map<string, string>
  candidates: GeneratedTocCandidate[]
}

export interface RefreshTocLabelsOptions {
  /** When provided, only entries at these paths are refreshed; otherwise all entries. */
  paths?: TocPath[]
  /** When false (default), entries with inline markup such as MathML in `rawHtml` are skipped. */
  overwriteRichHtml?: boolean
}

export interface RefreshTocLabelsResult {
  entries: TocEntry[]
  updatedCount: number
  skippedRichCount: number
}

function localTagName(element: Element): string {
  const raw = element.localName || element.tagName || ''
  const colon = raw.indexOf(':')
  return (colon >= 0 ? raw.slice(colon + 1) : raw).toLowerCase()
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function walkElements(root: Node | null, visit: (element: Element) => void): void {
  if (!root) return
  for (let i = 0; i < root.childNodes.length; i += 1) {
    const child = root.childNodes.item(i)
    if (!child || child.nodeType !== 1) continue
    const el = child as Element
    visit(el)
    walkElements(el, visit)
  }
}

const WRAPPER_ANCHOR_TAGS = new Set(['section', 'article', 'header', 'hgroup', 'div'])

function previousElementSibling(node: Node): Element | null {
  let cur = node.previousSibling
  while (cur) {
    if (cur.nodeType === 1) return cur as Element
    cur = cur.previousSibling
  }
  return null
}

function nextElementSibling(node: Node): Element | null {
  let cur = node.nextSibling
  while (cur) {
    if (cur.nodeType === 1) return cur as Element
    cur = cur.nextSibling
  }
  return null
}

function emptyAnchorId(el: Element): string {
  if (localTagName(el) !== 'a') return ''
  if (normalizeText(el.textContent)) return ''
  return el.getAttribute('id')?.trim() || el.getAttribute('name')?.trim() || ''
}

function findHeadingAnchorId(heading: Element): string {
  const direct = heading.getAttribute('id')?.trim()
  if (direct) return direct
  let nested = ''
  walkElements(heading, (el) => {
    if (nested) return
    const id = el.getAttribute('id')?.trim()
    if (id) {
      nested = id
      return
    }
    if (localTagName(el) === 'a') {
      const name = el.getAttribute('name')?.trim()
      if (name) nested = name
    }
  })
  if (nested) return nested

  const prev = previousElementSibling(heading)
  if (prev) {
    const anchorId = emptyAnchorId(prev)
    if (anchorId) return anchorId
  }

  // Pandoc/EPUB3 and many producers put the section anchor on an enclosing <section id="..."> or
  // wrapper element whose first content element is this heading.
  let cur: Element = heading
  while (cur.parentNode && cur.parentNode.nodeType === 1) {
    const prevEl = previousElementSibling(cur)
    if (prevEl && !emptyAnchorId(prevEl)) break
    const parent = cur.parentNode as Element
    const parentTag = localTagName(parent)
    if (parentTag === 'body' || parentTag === 'html') break
    if (WRAPPER_ANCHOR_TAGS.has(parentTag)) {
      const parentId = parent.getAttribute('id')?.trim()
      if (parentId) return parentId
    }
    cur = parent
  }

  return ''
}

function spineChapterPaths(pkg: EpubPackage): string[] {
  const byId = new Map(pkg.manifest.map((item) => [item.id, item]))
  const paths: string[] = []
  const seen = new Set<string>()
  for (const idref of pkg.spine) {
    const item = byId.get(idref)
    if (!item) continue
    if (item.path === pkg.navPath) continue
    if (seen.has(item.path)) continue
    seen.add(item.path)
    paths.push(item.path)
  }
  return paths
}

function fallbackChapterTitle(doc: Document, path: string): string {
  let titleText = ''
  walkElements(doc.documentElement, (el) => {
    if (titleText) return
    if (localTagName(el) === 'title') {
      const text = normalizeText(el.textContent)
      if (text) titleText = text
    }
  })
  if (titleText) return titleText
  const slash = path.lastIndexOf('/')
  const name = slash >= 0 ? path.slice(slash + 1) : path
  return name.replace(/\.[^.]+$/, '') || name
}

function normalizeTargetKey(tocBaseDir: string, href: string): string {
  const { path, fragment } = splitFragment(href)
  if (!path) return ''
  const resolved = resolvePath(tocBaseDir, path)
  if (!fragment) return resolved
  let decoded = fragment
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    decoded = fragment
  }
  return `${resolved}#${decoded}`
}

/** Extracts all linkable `#id` / `<a name>` targets in document order for anchor picking. */
export function listDocumentAnchors(xhtml: string, codec: XmlCodec): DocumentAnchor[] {
  let doc: Document
  try {
    doc = codec.parse(xhtml)
  } catch {
    return []
  }
  const anchors: DocumentAnchor[] = []
  const seen = new Set<string>()
  walkElements(doc.documentElement, (el) => {
    const tag = localTagName(el)
    const id = el.getAttribute('id')?.trim() || (tag === 'a' ? el.getAttribute('name')?.trim() : '') || ''
    if (!id || seen.has(id)) return
    seen.add(id)
    const text = normalizeText(el.textContent)
    anchors.push({ id, tag, label: text.slice(0, 80) })
  })
  return anchors
}

/** Scans spine chapters using `XmlCodec` and returns `h1`–`h6` headings in reading order. */
export function scanBookHeadings(
  pkg: EpubPackage,
  texts: ReadonlyMap<string, string>,
  codec: XmlCodec,
  options?: ScanHeadingsOptions,
): ScannedHeading[] {
  const allowedLevels = new Set(
    (options?.levels ?? [1, 2, 3, 4, 5, 6]).filter((lvl) => Number.isInteger(lvl) && lvl >= 1 && lvl <= 6),
  )
  const includeUntitled = options?.includeUntitledSpine === true
  const results: ScannedHeading[] = []
  const targetPaths =
    options?.paths && options.paths.length > 0 ? Array.from(new Set(options.paths)) : spineChapterPaths(pkg)

  for (const path of targetPaths) {
    const xhtml = texts.get(path)
    if (!xhtml) continue
    let doc: Document
    try {
      doc = codec.parse(xhtml)
    } catch {
      continue
    }

    const { spans: headingSpans, metrics: sectionMetrics } = computeHeadingSectionMetrics(xhtml)
    let headingIndex = 0
    let matchedInChapter = 0
    walkElements(doc.documentElement, (el) => {
      const match = /^h([1-6])$/.exec(localTagName(el))
      if (!match) return
      const currentIndex = headingIndex
      headingIndex += 1
      const level = Number(match[1])
      const label = normalizeText(el.textContent)
      if (!label || !allowedLevels.has(level)) return
      matchedInChapter += 1
      const span = headingSpans[currentIndex]
      const metric = sectionMetrics.get(currentIndex)
      results.push({
        key: `${path}#${currentIndex}`,
        path,
        level,
        label,
        id: findHeadingAnchorId(el),
        headingIndex: currentIndex,
        ...(span !== undefined ? { line: span.line } : {}),
        ...(metric !== undefined ? { endLine: metric.endLine, charCount: metric.charCount } : {}),
      })
    })

    if (includeUntitled && matchedInChapter === 0) {
      results.push({
        key: `${path}#untitled`,
        path,
        level: 0,
        label: fallbackChapterTitle(doc, path),
        id: '',
        headingIndex: -1,
        charCount: countVisibleXhtmlChars(xhtml),
      })
    }
  }

  return results
}

function buildNestedTree(items: Array<{ level: number; entry: TocEntry }>): TocEntry[] {
  const root: TocEntry[] = []
  const stack: Array<{ level: number; entry: TocEntry }> = []

  for (const item of items) {
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= item.level) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]
    if (parent) parent.entry.children.push(item.entry)
    else root.push(item.entry)
    stack.push(item)
  }

  return root
}

function mergeMissingIntoToc(
  existingEntries: TocEntry[],
  tocDir: string,
  spineOrder: ReadonlyMap<string, number>,
  landmarkHeadings: ScannedHeading[],
  includedCandidates: GeneratedTocCandidate[],
  minSelectedLevel: number,
  levelOverrides: Readonly<Record<string, number>>,
): TocEntry[] {
  const tree = cloneToc(existingEntries)
  if (includedCandidates.length === 0) return tree

  const parentListOf = new Map<TocEntry, TocEntry[]>()
  const existingByKey = new Map<string, TocEntry>()
  const existingByFileRoot = new Map<string, TocEntry>()
  const existingByPath = new Map<string, TocEntry>()

  const indexTree = (list: TocEntry[]) => {
    for (const entry of list) {
      parentListOf.set(entry, list)
      if (entry.href) {
        const key = normalizeTargetKey(tocDir, entry.href)
        if (key && !existingByKey.has(key)) existingByKey.set(key, entry)
        const { path, fragment } = splitFragment(entry.href)
        if (path) {
          const resolved = resolvePath(tocDir, path)
          if (!existingByPath.has(resolved)) existingByPath.set(resolved, entry)
          if (!fragment && !existingByFileRoot.has(resolved)) existingByFileRoot.set(resolved, entry)
        }
      }
      indexTree(entry.children)
    }
  }
  indexTree(tree)

  const matchExistingEntry = (item: ScannedHeading): TocEntry | null => {
    if (item.headingIndex < 0) {
      return existingByFileRoot.get(item.path) ?? existingByPath.get(item.path) ?? null
    }
    if (item.id) {
      const exact = existingByKey.get(`${item.path}#${item.id}`)
      if (exact) return exact
    }
    if (item.headingIndex === 0) {
      return existingByFileRoot.get(item.path) ?? null
    }
    return null
  }

  type MergeNode = {
    kind: 'existing' | 'new'
    path: string
    headingIndex: number
    level: number
    entry: TocEntry
  }

  const includedByKey = new Map<string, GeneratedTocCandidate>()
  for (const candidate of includedCandidates) includedByKey.set(candidate.key, candidate)

  const stream: MergeNode[] = []
  const seenKeys = new Set<string>()
  const matchedExisting = new Set<TocEntry>()

  for (const item of landmarkHeadings) {
    seenKeys.add(item.key)
    const included = includedByKey.get(item.key)
    if (included) {
      stream.push({
        kind: 'new',
        path: included.path,
        headingIndex: included.headingIndex,
        level: included.level,
        entry: {
          label: included.label,
          href: included.href,
          rawHtml: '',
          children: [],
        },
      })
      continue
    }
    const existing = matchExistingEntry(item)
    if (existing && !matchedExisting.has(existing)) {
      matchedExisting.add(existing)
      const effectiveLevel = levelOverrides[item.key] ?? (item.level === 0 ? minSelectedLevel : item.level)
      stream.push({
        kind: 'existing',
        path: item.path,
        headingIndex: item.headingIndex,
        level: effectiveLevel,
        entry: existing,
      })
    }
  }

  for (const candidate of includedCandidates) {
    if (seenKeys.has(candidate.key)) continue
    stream.push({
      kind: 'new',
      path: candidate.path,
      headingIndex: candidate.headingIndex,
      level: candidate.level,
      entry: {
        label: candidate.label,
        href: candidate.href,
        rawHtml: '',
        children: [],
      },
    })
  }

  stream.sort((a, b) => {
    const spineDiff =
      (spineOrder.get(a.path) ?? Number.MAX_SAFE_INTEGER) - (spineOrder.get(b.path) ?? Number.MAX_SAFE_INTEGER)
    if (spineDiff !== 0) return spineDiff
    return a.headingIndex - b.headingIndex
  })

  const stack: Array<{ level: number; entry: TocEntry }> = []
  const lastSeenInList = new Map<TocEntry[], TocEntry>()

  for (let i = 0; i < stream.length; i += 1) {
    const node = stream[i]!
    let poppedSameLevel: { level: number; entry: TocEntry } | undefined
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= node.level) {
      const popped = stack.pop()
      if (popped && popped.level === node.level) poppedSameLevel = popped
    }

    if (node.kind === 'existing') {
      const list = parentListOf.get(node.entry)
      if (list) lastSeenInList.set(list, node.entry)
      stack.push({ level: node.level, entry: node.entry })
      continue
    }

    const parent = stack[stack.length - 1]
    let targetList: TocEntry[]
    if (poppedSameLevel && parentListOf.has(poppedSameLevel.entry)) {
      targetList = parentListOf.get(poppedSameLevel.entry)!
    } else if (parent) {
      targetList = parent.entry.children
    } else {
      let upcomingList: TocEntry[] | undefined
      for (let j = i + 1; j < stream.length; j += 1) {
        const next = stream[j]!
        if (next.kind === 'existing' && next.level <= node.level) {
          upcomingList = parentListOf.get(next.entry)
          break
        }
      }
      targetList = upcomingList ?? tree
    }

    const prevInList = lastSeenInList.get(targetList)
    const prevIdx = prevInList ? targetList.indexOf(prevInList) : -1
    if (prevIdx >= 0) {
      targetList.splice(prevIdx + 1, 0, node.entry)
    } else {
      let nextIdx = -1
      for (let j = i + 1; j < stream.length; j += 1) {
        const next = stream[j]!
        if (next.level < node.level) break
        if (next.kind === 'existing') {
          const idx = targetList.indexOf(next.entry)
          if (idx >= 0) {
            nextIdx = idx
            break
          }
        }
      }
      if (nextIdx >= 0) targetList.splice(nextIdx, 0, node.entry)
      else targetList.push(node.entry)
    }

    parentListOf.set(node.entry, targetList)
    lastSeenInList.set(targetList, node.entry)
    stack.push({ level: node.level, entry: node.entry })
  }

  return tree
}

/**
 * Generates or supplements a TOC tree from spine chapter headings.
 * Supports arbitrary selected heading levels (collapsing skipped levels cleanly), optional
 * non-colliding `id` injection into chapters, and non-destructive `append_missing` merging.
 */
export function generateTocFromHeadings(
  pkg: EpubPackage,
  texts: ReadonlyMap<string, string>,
  tocPath: string,
  codec: XmlCodec,
  options?: GenerateTocOptions,
): GenerateTocResult {
  const levels = (options?.levels ?? [1, 2, 3]).filter((lvl) => Number.isInteger(lvl) && lvl >= 1 && lvl <= 6)
  const minSelectedLevel = levels.length > 0 ? Math.min(...levels) : 1
  const includeUntitledSpine = options?.includeUntitledSpine === true
  const injectMissingIds = options?.injectMissingIds !== false
  const mode = options?.mode ?? 'replace'
  const existingEntries = options?.existingEntries ?? []
  const selectedSet =
    options?.selectedKeys === undefined
      ? null
      : options.selectedKeys instanceof Set
        ? options.selectedKeys
        : new Set(options.selectedKeys)
  const levelOverrides = options?.levelOverrides ?? {}

  const tocDir = dirname(tocPath)
  const existingKeys = new Set<string>()
  const existingFileRoots = new Set<string>()
  const existingPaths = new Set<string>()
  for (const { entry } of flattenToc(existingEntries)) {
    if (!entry.href) continue
    const key = normalizeTargetKey(tocDir, entry.href)
    if (key) existingKeys.add(key)
    const { path, fragment } = splitFragment(entry.href)
    if (path) {
      const resolved = resolvePath(tocDir, path)
      existingPaths.add(resolved)
      if (!fragment) existingFileRoots.add(resolved)
    }
  }

  const scanned = scanBookHeadings(pkg, texts, codec, { levels, includeUntitledSpine })

  // Plan which headings need injected ids if they are active & not already present (in append_missing mode).
  const plannedIdsByKey = new Map<string, string>()
  const willInjectKeys = new Set<string>()
  const updatedChapters = new Map<string, string>()
  let injectedIdCount = 0

  const isAlreadyCovered = (item: ScannedHeading): boolean => {
    if (item.headingIndex < 0) return existingPaths.has(item.path)
    if (item.id && existingKeys.has(`${item.path}#${item.id}`)) return true
    if (item.headingIndex === 0 && existingFileRoots.has(item.path)) return true
    return false
  }

  // Group chapters that may need ID injection for selected headings.
  const headingsByPath = new Map<string, ScannedHeading[]>()
  for (const item of scanned) {
    if (item.headingIndex < 0 || item.id) continue
    if (selectedSet && !selectedSet.has(item.key)) continue
    if (mode === 'append_missing' && isAlreadyCovered(item)) continue
    const list = headingsByPath.get(item.path) ?? []
    list.push(item)
    headingsByPath.set(item.path, list)
  }

  if (injectMissingIds && headingsByPath.size > 0) {
    // Only inject ids on chapters that actually have selected headings needing one, preserving
    // XML well-formedness and avoiding collisions with existing ids in that chapter.
    // See ADR 2026-11-20-toc-workbench-enhancements.
    for (const [chapterPath, items] of headingsByPath) {
      const xhtml = texts.get(chapterPath)
      if (!xhtml) continue
      let doc: Document
      try {
        doc = codec.parse(xhtml)
      } catch {
        continue
      }

      const usedIds = new Set<string>()
      const allHeadings: Element[] = []
      walkElements(doc.documentElement, (el) => {
        const id = el.getAttribute('id')?.trim()
        if (id) usedIds.add(id)
        const name = localTagName(el) === 'a' ? el.getAttribute('name')?.trim() : ''
        if (name) usedIds.add(name)
        if (/^h[1-6]$/.test(localTagName(el))) allHeadings.push(el)
      })

      let seq = 1
      let modified = false
      for (const item of items) {
        const headingEl = allHeadings[item.headingIndex]
        if (!headingEl) continue
        while (usedIds.has(`toc-${seq}`)) seq += 1
        const newId = `toc-${seq}`
        usedIds.add(newId)
        headingEl.setAttribute('id', newId)
        plannedIdsByKey.set(item.key, newId)
        willInjectKeys.add(item.key)
        injectedIdCount += 1
        modified = true
      }

      if (modified) {
        updatedChapters.set(chapterPath, codec.serialize(doc))
      }
    }
  }

  const candidates: GeneratedTocCandidate[] = scanned.map((item) => {
    const resolvedId = item.id || plannedIdsByKey.get(item.key) || ''
    const rel = relativePath(tocDir, item.path)
    const href = resolvedId ? `${rel}#${encodeURIComponent(resolvedId)}` : rel
    return {
      ...item,
      level: levelOverrides[item.key] ?? (item.level === 0 ? minSelectedLevel : item.level),
      id: resolvedId,
      href,
      willInjectId: willInjectKeys.has(item.key),
      alreadyInToc: isAlreadyCovered(item),
    }
  })

  const included = candidates.filter((candidate) => {
    if (selectedSet && !selectedSet.has(candidate.key)) return false
    if (mode === 'append_missing' && candidate.alreadyInToc) return false
    return true
  })

  if (mode === 'append_missing') {
    const spineOrder = new Map<string, number>()
    spineChapterPaths(pkg).forEach((path, idx) => spineOrder.set(path, idx))
    const landmarkHeadings =
      included.length > 0 && existingEntries.length > 0 && levels.length < 6
        ? scanBookHeadings(pkg, texts, codec, { levels: [1, 2, 3, 4, 5, 6], includeUntitledSpine: false })
        : scanned
    return {
      entries: mergeMissingIntoToc(
        existingEntries,
        tocDir,
        spineOrder,
        landmarkHeadings,
        included,
        minSelectedLevel,
        levelOverrides,
      ),
      addedCount: included.length,
      injectedIdCount,
      updatedChapters,
      candidates,
    }
  }

  const built = buildNestedTree(
    included.map((candidate) => ({
      level: candidate.level,
      entry: {
        label: candidate.label,
        href: candidate.href,
        rawHtml: '',
        children: [],
      },
    })),
  )

  return {
    entries: built,
    addedCount: included.length,
    injectedIdCount,
    updatedChapters,
    candidates,
  }
}

function findHeadingLabelInDoc(doc: Document, fragment: string): string {
  if (fragment) {
    let decoded = fragment
    try {
      decoded = decodeURIComponent(fragment)
    } catch {
      decoded = fragment
    }
    let found = ''
    walkElements(doc.documentElement, (el) => {
      if (found) return
      const id = el.getAttribute('id')?.trim()
      const name = localTagName(el) === 'a' ? el.getAttribute('name')?.trim() : ''
      if (id === decoded || name === decoded) {
        const tag = localTagName(el)
        if (/^h[1-6]$/.test(tag)) {
          const text = normalizeText(el.textContent)
          if (text) found = text
          return
        }
        if (emptyAnchorId(el)) {
          const next = nextElementSibling(el)
          if (next && /^h[1-6]$/.test(localTagName(next))) {
            const text = normalizeText(next.textContent)
            if (text) {
              found = text
              return
            }
          }
        }
        let innerHeading = ''
        walkElements(el, (child) => {
          if (innerHeading) return
          if (/^h[1-6]$/.test(localTagName(child))) {
            const text = normalizeText(child.textContent)
            if (text) innerHeading = text
          }
        })
        if (innerHeading) {
          found = innerHeading
          return
        }
        const text = normalizeText(el.textContent)
        if (text) found = text
      }
    })
    if (found) return found
  }

  let firstHeading = ''
  walkElements(doc.documentElement, (el) => {
    if (firstHeading) return
    if (/^h[1-6]$/.test(localTagName(el))) {
      const text = normalizeText(el.textContent)
      if (text) firstHeading = text
    }
  })
  return firstHeading
}

/**
 * Refreshes TOC entry labels from the corresponding chapter/anchor headings in the book.
 * Entries containing inline markup (such as MathML in `rawHtml`) are skipped by default so
 * math formulas are never stripped unintentionally.
 */
export function refreshTocLabelsFromHeadings(
  entries: TocEntry[],
  tocPath: string,
  texts: ReadonlyMap<string, string>,
  codec: XmlCodec,
  options?: RefreshTocLabelsOptions,
): RefreshTocLabelsResult {
  const tocDir = dirname(tocPath)
  const overwriteRich = options?.overwriteRichHtml === true
  const docCache = new Map<string, Document | null>()

  const getDoc = (path: string): Document | null => {
    if (docCache.has(path)) return docCache.get(path) ?? null
    const xhtml = texts.get(path)
    if (!xhtml) {
      docCache.set(path, null)
      return null
    }
    try {
      const doc = codec.parse(xhtml)
      docCache.set(path, doc)
      return doc
    } catch {
      docCache.set(path, null)
      return null
    }
  }

  let targetRefs: Set<TocEntry> | null = null
  const cloned = cloneToc(entries)
  if (options?.paths && options.paths.length > 0) {
    targetRefs = new Set<TocEntry>()
    for (const path of normalizeTocPaths(options.paths)) {
      const found = getTocEntry(cloned, path)
      if (found) targetRefs.add(found)
    }
  }

  let updatedCount = 0
  let skippedRichCount = 0

  const visit = (list: TocEntry[]): TocEntry[] =>
    list.map((entry) => {
      const nextChildren = visit(entry.children)
      const inScope = !targetRefs || targetRefs.has(entry)
      if (!inScope || !entry.href) {
        return { ...entry, children: nextChildren }
      }
      const hasRichMarkup = Boolean(entry.rawHtml && entry.rawHtml.includes('<'))
      if (hasRichMarkup && !overwriteRich) {
        skippedRichCount += 1
        return { ...entry, children: nextChildren }
      }

      const { path, fragment } = splitFragment(entry.href)
      if (!path) return { ...entry, children: nextChildren }
      const targetPath = resolvePath(tocDir, path)
      const doc = getDoc(targetPath)
      if (!doc) return { ...entry, children: nextChildren }
      const nextLabel = findHeadingLabelInDoc(doc, fragment)
      if (!nextLabel || nextLabel === entry.label) {
        return { ...entry, children: nextChildren }
      }
      updatedCount += 1
      return {
        ...entry,
        label: nextLabel,
        rawHtml: '',
        children: nextChildren,
      }
    })

  return {
    entries: visit(cloned),
    updatedCount,
    skippedRichCount,
  }
}
