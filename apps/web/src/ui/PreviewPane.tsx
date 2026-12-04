import { AlertCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { dirname, resolvePath, splitFragment, type EpubArchive, type EpubPackage } from '@booksmith/core'
import { patchDocument } from '../preview/patchDocument'
import {
  buildPreviewDocument,
  EMPTY_IFRAME_DOC,
  PreviewBlobCache,
  previewResourcesChanged,
  type PreviewAssetResolver,
  type PreviewResourceSnapshot,
} from '../preview/render'
import { findPreviewElementForOffset, findSourceLocationForDomClick } from '../preview/sourceMap'
import { useResolvedTheme } from '../state/settingsStore'
import type { NavigateTarget } from './CodePane'

export interface FragmentRevealTarget {
  path: string
  fragment: string
  key: number
}

export interface SourceRevealTarget {
  path: string
  offset: number
  key: number
}

export interface PreviewSourceClick {
  path: string
  sourceOffset: number
  line: number
  column: number
}

interface PreviewPaneProps {
  path: string
  content: string
  archive: EpubArchive
  pkg: EpubPackage
  resolveAsset?: PreviewAssetResolver
  revealFragment?: FragmentRevealTarget | null
  revealSource?: SourceRevealTarget | null
  subscribeTextChange?: (listener: (changedPath: string, value: string) => void) => () => void
  onSelectionChange?: (selection: string) => void
  onClickSource?: (target: PreviewSourceClick) => void
  onNavigate?: (target: NavigateTarget) => void
}

const DEBOUNCE_MS = 180
const SYNC_FLASH_MS = 1200

type CaretPositionDoc = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node | null; offset: number } | null
  caretRangeFromPoint?: (x: number, y: number) => Range | null
}

function caretAtPoint(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const caretDoc = doc as CaretPositionDoc
  if (typeof caretDoc.caretPositionFromPoint === 'function') {
    const pos = caretDoc.caretPositionFromPoint(x, y)
    if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset }
  }
  if (typeof caretDoc.caretRangeFromPoint === 'function') {
    const range = caretDoc.caretRangeFromPoint(x, y)
    if (range?.startContainer) return { node: range.startContainer, offset: range.startOffset }
  }
  return null
}

function resolvePreviewLinkTarget(href: string, fromPath: string): NavigateTarget | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  const { path: target, fragment } = splitFragment(trimmed)
  if (!target) return { path: fromPath, fragment }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//')) return null
  try {
    return { path: resolvePath(dirname(fromPath), target), fragment }
  } catch {
    return null
  }
}

function resolveVisiblePreviewElement(el: Element, body: HTMLElement): Element | null {
  // Highlight whole MathML/SVG formulas and diagrams rather than tiny inner `<mi>`/`<path>` glyphs.
  const atomicRoot = el.closest('math, svg')
  if (atomicRoot && atomicRoot !== body) {
    const rect = atomicRoot.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return atomicRoot
  }
  let cursor: Element | null = el
  while (cursor && cursor !== body) {
    const rect = cursor.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return cursor
    cursor = cursor.parentElement
  }
  return el !== body ? el : null
}

function scrollPreviewElementIntoView(win: Window, el: Element): void {
  const rect = el.getBoundingClientRect()
  const vh = win.innerHeight || 0
  if (vh <= 0) {
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
    return
  }
  const docEl = win.document.documentElement
  const maxScroll = Math.max(0, (docEl?.scrollHeight ?? 0) - vh)
  const currentTop = win.scrollY + rect.top
  // Tall blocks align near upper viewport (~15%); normal blocks align centered-upper (~40%).
  const desiredTop = rect.height > vh * 0.6 ? currentTop - vh * 0.15 : currentTop + rect.height / 2 - vh * 0.4
  const clampedTop = Math.max(0, Math.min(desiredTop, maxScroll))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  win.scrollTo({ top: clampedTop, behavior: reduced ? 'auto' : 'smooth' })
}

function scrollIframeToFragment(doc: Document, win: Window, fragment: string): void {
  if (!fragment) {
    win.scrollTo(0, 0)
    return
  }
  let decoded = fragment
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    decoded = fragment
  }
  const target = doc.getElementById(decoded) ?? doc.getElementsByName(decoded)[0] ?? null
  if (target && 'scrollIntoView' in target) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ;(target as Element).scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
  }
}

export function PreviewPane({
  path,
  content,
  archive,
  pkg,
  resolveAsset,
  revealFragment,
  revealSource,
  subscribeTextChange,
  onSelectionChange,
  onClickSource,
  onNavigate,
}: PreviewPaneProps) {
  const theme = useResolvedTheme()
  const [failure, setFailure] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const onSelectionChangeRef = useRef(onSelectionChange)
  onSelectionChangeRef.current = onSelectionChange
  const onClickSourceRef = useRef(onClickSource)
  onClickSourceRef.current = onClickSource
  const onNavigateRef = useRef(onNavigate)
  onNavigateRef.current = onNavigate
  const selectionCleanupRef = useRef<(() => void) | null>(null)
  const blobCache = useRef<PreviewBlobCache>(new PreviewBlobCache())
  const readyDocs = useRef<WeakSet<Document>>(new WeakSet())
  const timer = useRef<number | null>(null)
  const flashTimer = useRef<number | null>(null)
  const flashedElRef = useRef<Element | null>(null)
  const applied = useRef<{
    path: string
    content: string
    theme: 'light' | 'dark'
    deps: Map<string, PreviewResourceSnapshot>
  } | null>(null)
  const liveContent = useRef(content)
  const latest = useRef({ path, archive, pkg, resolveAsset })
  const revealRef = useRef(revealFragment ?? null)
  revealRef.current = revealFragment ?? null
  const appliedRevealKey = useRef<number | null>(null)
  const revealSourceRef = useRef(revealSource ?? null)
  revealSourceRef.current = revealSource ?? null
  const appliedSourceRevealKey = useRef<number | null>(null)
  const themeRef = useRef(theme)
  themeRef.current = theme

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const clearFlash = useCallback(() => {
    if (flashTimer.current !== null) {
      window.clearTimeout(flashTimer.current)
      flashTimer.current = null
    }
    if (flashedElRef.current) {
      flashedElRef.current.removeAttribute('data-booksmith-sync-flash')
      flashedElRef.current = null
    }
  }, [])

  const applySourceReveal = useCallback(
    (doc: Document, win: Window, targetPath: string, sourceOffset: number) => {
      if (!doc.body || targetPath !== latest.current.path) return
      const rawEl = findPreviewElementForOffset(doc.body, liveContent.current, sourceOffset)
      const target = rawEl ? resolveVisiblePreviewElement(rawEl, doc.body) : null
      if (!target) return

      scrollPreviewElementIntoView(win, target)

      const sameElement = flashedElRef.current === target
      clearFlash()
      if (sameElement) {
        // Force a single reflow when re-clicking the same element so the CSS flash animation replays.
        void (target as HTMLElement).offsetWidth
      }
      target.setAttribute('data-booksmith-sync-flash', 'true')
      flashedElRef.current = target
      flashTimer.current = window.setTimeout(() => {
        flashTimer.current = null
        if (flashedElRef.current === target) {
          target.removeAttribute('data-booksmith-sync-flash')
          flashedElRef.current = null
        }
      }, SYNC_FLASH_MS)
    },
    [clearFlash],
  )

  const isDocReady = useCallback((): boolean => {
    const doc = frame.current?.contentDocument
    if (!doc?.documentElement || !doc.body) return false
    return doc.documentElement.hasAttribute('data-booksmith-shell') || readyDocs.current.has(doc)
  }, [])

  const renderNow = useCallback(
    (
      nextPath: string,
      nextContent: string,
      nextArchive: EpubArchive,
      nextPkg: EpubPackage,
      nextResolveAsset?: PreviewAssetResolver,
    ) => {
      const iframe = frame.current
      const doc = iframe?.contentDocument
      const win = iframe?.contentWindow
      if (!iframe || !doc || !win || !isDocReady()) return

      const nextTheme = themeRef.current
      const prev = applied.current
      if (
        prev &&
        prev.path === nextPath &&
        prev.content === nextContent &&
        prev.theme === nextTheme &&
        !previewResourcesChanged(prev.deps, nextArchive, nextPkg, nextResolveAsset)
      ) {
        return
      }

      try {
        const built = buildPreviewDocument({
          xhtml: nextContent,
          path: nextPath,
          archive: nextArchive,
          pkg: nextPkg,
          theme: nextTheme,
          blobCache: blobCache.current,
          resolveAsset: nextResolveAsset,
        })
        readyDocs.current.add(doc)
        const pathChanged = prev !== null && prev.path !== nextPath
        patchDocument(doc, built.doc)
        blobCache.current.flushObsolete(nextArchive)
        const pending = revealRef.current
        const pendingSource = revealSourceRef.current
        if (pending && pending.path === nextPath && appliedRevealKey.current !== pending.key) {
          appliedRevealKey.current = pending.key
          scrollIframeToFragment(doc, win, pending.fragment)
        } else if (
          pendingSource &&
          pendingSource.path === nextPath &&
          appliedSourceRevealKey.current !== pendingSource.key
        ) {
          appliedSourceRevealKey.current = pendingSource.key
          applySourceReveal(doc, win, nextPath, pendingSource.offset)
        } else if (pathChanged) {
          clearFlash()
          win.scrollTo(0, 0)
        }
        applied.current = { path: nextPath, content: nextContent, theme: nextTheme, deps: built.dependencies }
        setFailure(null)
      } catch (error) {
        setFailure(error instanceof Error ? error.message : '预览渲染失败')
      }
    },
    [isDocReady, applySourceReveal, clearFlash],
  )

  const bindSelectionListeners = useCallback((doc: Document) => {
    selectionCleanupRef.current?.()
    const report = () => {
      const sel = doc.defaultView?.getSelection()
      const text = sel && !sel.isCollapsed ? sel.toString() : ''
      onSelectionChangeRef.current?.(text)
    }
    const handleClick = (event: MouseEvent) => {
      if (event.button !== 0) return
      // Check `nodeType` rather than `instanceof Element`: events originate in the iframe's realm,
      // where `iframeEl instanceof window.Element` is always false across same-origin frames.
      const rawTarget = event.target as Node | null
      const targetEl =
        rawTarget && rawTarget.nodeType === 1
          ? (rawTarget as Element)
          : rawTarget?.parentElement ?? null
      const anchor = targetEl?.closest('a[href]')
      if (anchor) {
        // Always prevent native iframe navigation so relative EPUB links never 404 inside srcDoc.
        // Plain click jumps to the `<a>` source tag; Alt+Click follows the in-book link.
        // See ADR 2026-12-04-code-preview-bidirectional-sync.
        event.preventDefault()
        if (event.altKey) {
          const href = anchor.getAttribute('href') ?? ''
          const navTarget = resolvePreviewLinkTarget(href, latest.current.path)
          if (navTarget) onNavigateRef.current?.(navTarget)
          return
        }
      }

      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

      const sel = doc.defaultView?.getSelection()
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return

      const onClick = onClickSourceRef.current
      if (!onClick || !doc.body || !targetEl) return

      const rawCaret = caretAtPoint(doc, event.clientX, event.clientY)
      const caret = rawCaret && rawCaret.node.nodeType === 3 && targetEl.contains(rawCaret.node) ? rawCaret : null
      const loc = findSourceLocationForDomClick(doc.body, liveContent.current, targetEl, caret)
      if (!loc) return

      onClick({
        path: latest.current.path,
        sourceOffset: loc.sourceOffset,
        line: loc.line,
        column: loc.column,
      })
    }
    doc.addEventListener('selectionchange', report)
    doc.addEventListener('mouseup', report)
    doc.addEventListener('keyup', report)
    doc.addEventListener('click', handleClick)
    selectionCleanupRef.current = () => {
      doc.removeEventListener('selectionchange', report)
      doc.removeEventListener('mouseup', report)
      doc.removeEventListener('keyup', report)
      doc.removeEventListener('click', handleClick)
    }
  }, [])

  const handleFrameLoad = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (doc) {
      readyDocs.current.add(doc)
      bindSelectionListeners(doc)
    }
    renderNow(
      latest.current.path,
      liveContent.current,
      latest.current.archive,
      latest.current.pkg,
      latest.current.resolveAsset,
    )
  }, [bindSelectionListeners, renderNow])

  useEffect(() => {
    themeRef.current = theme
    if (!isDocReady() || !applied.current) return
    renderNow(
      latest.current.path,
      liveContent.current,
      latest.current.archive,
      latest.current.pkg,
      latest.current.resolveAsset,
    )
  }, [theme, isDocReady, renderNow])

  useEffect(() => {
    liveContent.current = content
    latest.current = { path, archive, pkg, resolveAsset }
    clearTimer()

    if (!isDocReady()) return

    const prev = applied.current
    if (!prev || prev.path !== path || prev.theme !== themeRef.current) {
      renderNow(path, content, archive, pkg, resolveAsset)
      return
    }

    const resourcesChanged = previewResourcesChanged(prev.deps, archive, pkg, resolveAsset)
    if (prev.content === content && !resourcesChanged) {
      return
    }

    if (resourcesChanged && prev.content === content) {
      renderNow(path, content, archive, pkg, resolveAsset)
      return
    }

    timer.current = window.setTimeout(() => {
      timer.current = null
      renderNow(
        latest.current.path,
        liveContent.current,
        latest.current.archive,
        latest.current.pkg,
        latest.current.resolveAsset,
      )
    }, DEBOUNCE_MS)

    return clearTimer
  }, [content, path, archive, pkg, resolveAsset, clearTimer, isDocReady, renderNow])

  useEffect(() => {
    if (!subscribeTextChange) return
    return subscribeTextChange((changedPath, value) => {
      if (changedPath !== path) return
      liveContent.current = value
      clearTimer()
      timer.current = window.setTimeout(() => {
        timer.current = null
        renderNow(
          latest.current.path,
          liveContent.current,
          latest.current.archive,
          latest.current.pkg,
          latest.current.resolveAsset,
        )
      }, DEBOUNCE_MS)
    })
  }, [subscribeTextChange, path, clearTimer, renderNow])

  useEffect(() => {
    if (!revealFragment || revealFragment.path !== path) return
    if (appliedRevealKey.current === revealFragment.key) return
    const iframe = frame.current
    const doc = iframe?.contentDocument
    const win = iframe?.contentWindow
    if (!doc || !win || !isDocReady() || applied.current?.path !== path) return
    appliedRevealKey.current = revealFragment.key
    scrollIframeToFragment(doc, win, revealFragment.fragment)
  }, [revealFragment?.key, revealFragment?.path, revealFragment?.fragment, path, isDocReady])

  useEffect(() => {
    if (!revealSource || revealSource.path !== path) return
    if (appliedSourceRevealKey.current === revealSource.key) return
    const iframe = frame.current
    const doc = iframe?.contentDocument
    const win = iframe?.contentWindow
    if (!doc || !win || !isDocReady()) return

    // Flush any pending 180ms debounced code edit before resolving DOM position so clicks
    // immediately after typing never land on a stale preview tree.
    // See ADR 2026-12-04-code-preview-bidirectional-sync.
    if (
      timer.current !== null ||
      applied.current?.path !== path ||
      applied.current?.content !== liveContent.current
    ) {
      clearTimer()
      renderNow(
        latest.current.path,
        liveContent.current,
        latest.current.archive,
        latest.current.pkg,
        latest.current.resolveAsset,
      )
      if (appliedSourceRevealKey.current === revealSource.key) return
    }

    if (applied.current?.path !== path) return
    appliedSourceRevealKey.current = revealSource.key
    applySourceReveal(doc, win, path, revealSource.offset)
  }, [
    revealSource?.key,
    revealSource?.path,
    revealSource?.offset,
    path,
    isDocReady,
    clearTimer,
    renderNow,
    applySourceReveal,
  ])

  useEffect(
    () => () => {
      clearTimer()
      clearFlash()
      selectionCleanupRef.current?.()
      selectionCleanupRef.current = null
      onSelectionChangeRef.current?.('')
      applied.current = null
      blobCache.current.dispose()
    },
    [clearTimer, clearFlash],
  )

  return (
    <div className="preview-pane">
      {failure ? (
        <p className="banner banner-error preview-error" role="alert">
          <AlertCircle size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>预览渲染失败：{failure}</span>
        </p>
      ) : null}
      <iframe
        ref={frame}
        className="preview-frame"
        title="预览"
        sandbox="allow-same-origin"
        srcDoc={EMPTY_IFRAME_DOC}
        onLoad={handleFrameLoad}
        hidden={Boolean(failure)}
      />
    </div>
  )
}
