import {
  browserXmlParser,
  dirname,
  FOOTNOTE_NUMBER_STYLES,
  insertFootnoteAtOffset,
  probeImageDimensions,
  relativePath,
  removeFootnoteReference,
  resolvePath,
  scanChapterFootnotes,
  SPLIT_MARKER_CLASS,
  splitFragment,
  updateFootnoteBody,
  type CssClassInfo,
  type EpubArchive,
  type EpubPackage,
  type FootnoteNumberStyle,
  type UtilityClassKey,
} from '@booksmith/core'
import {
  AlertCircle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  Asterisk,
  Bold,
  Captions,
  Code,
  Code2,
  ExternalLink,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  MoreHorizontal,
  Omega,
  Pilcrow,
  Plus,
  Redo2,
  RefreshCw,
  RemoveFormatting,
  Scissors,
  SeparatorHorizontal,
  Strikethrough,
  Subscript,
  Superscript,
  Tag,
  Trash2,
  Undo2,
  Unlink,
  X,
} from 'lucide-react'
import { Popover } from 'radix-ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ALIGN_CLASSES,
  IMAGE_WIDTH_CLASSES,
  INDENT_CLASSES,
  applyLink,
  clearInlineFormatting,
  currentBlockTag,
  currentListTag,
  findAncestor,
  findFigureAncestor,
  findIslandAncestor,
  getBlockClasses,
  getFigureCaptionText,
  getImageWidthClass,
  indentListItem,
  insertHorizontalRule,
  insertImageAtRange,
  insertPageBreak,
  insertRubyAnnotation,
  insertSanitizedHtmlAtRange,
  insertSceneBreak,
  insertTextAtRange,
  isInlineActive,
  outdentListItem,
  removeAnchor,
  replaceImageSource,
  setBlockTag,
  setImageCaption,
  setImageWidthClass,
  splitHeadingOnEnter,
  toggleBlockClass,
  toggleBlockExclusiveClass,
  toggleInlineFormat,
  toggleList,
  type AlignClass,
  type BlockTag,
  type ImageWidthClass,
  type IndentClass,
  type InlineTag,
  type ListTag,
} from '../editor/wysiwygDom'
import { INTERNAL_CLIPBOARD_MARKER, plainTextToHtml, sanitizePastedHtml } from '../editor/wysiwygPaste'
import { checkXmlWellFormed, replaceBodyInXhtml, serializeEditableBody } from '../editor/wysiwygXhtml'
import {
  decodeDataImageUri,
  defaultAltForAssetPath,
  extractImageFilesFromDataTransfer,
  extractSingleImageAltFromHtml,
  shouldInterceptHtmlPasteWithFiles,
} from '../editor/pastedImage'
import { formatShortcut, matchAlignShortcut, matchHeadingShortcut } from '../editor/shortcuts'
import { SPECIAL_CHAR_GROUPS } from '../editor/specialChars'
import { formatBytes } from '../format'
import { patchDocument, patchHead } from '../preview/patchDocument'
import {
  adaptDocumentBodyInlineStyles,
  buildPreviewDocument,
  EMPTY_IFRAME_DOC,
  mediaTypeOf,
  PreviewBlobCache,
  previewResourcesChanged,
  type PreviewAssetResolver,
  type PreviewResourceSnapshot,
} from '../preview/render'
import { basename } from '../state/bookStore'
import { useResolvedTheme } from '../state/settingsStore'
import { Button } from './Button'

export type WysiwygShortcut = 'save' | 'close-tab' | 'next-tab' | 'prev-tab' | 'search' | 'command-palette'

export type WysiwygLayoutAction =
  | { kind: 'align'; align: AlignClass }
  | { kind: 'indent'; indent: IndentClass }
  | { kind: 'scene-break' }
  | { kind: 'page-break' }
  | { kind: 'list'; list: ListTag }
  | { kind: 'footnote' }

export interface ImportedImageAsset {
  path: string
  bytes: Uint8Array
  mediaType: string
}

export interface WysiwygPaneProps {
  path: string
  content: string
  archive: EpubArchive
  pkg: EpubPackage
  resolveAsset?: PreviewAssetResolver
  linkedClasses?: CssClassInfo[]
  unlinkedClasses?: CssClassInfo[]
  externalVersion?: number
  revealFragment?: { path: string; fragment: string; key: number } | null
  flushRef?: React.MutableRefObject<(() => void) | null>
  blockActionRef?: React.MutableRefObject<((tag: BlockTag) => void) | null>
  layoutActionRef?: React.MutableRefObject<((action: WysiwygLayoutAction) => void) | null>
  onEnsureUtilityClasses?: (keys: UtilityClassKey[], actionLabel: string, onReady: () => void) => boolean
  onOpenRenumberFootnotes?: () => void
  onChange: (value: string) => void
  onSwitchToCode: () => void
  onShortcut?: (action: WysiwygShortcut) => void
  onNavigateLink?: (target: { path: string; fragment: string }) => void
  onSplitAtCursor?: (xhtml: string, offset: number) => void
  onSelectionChange?: (selection: string) => void
  onImportImage?: (file: File, options?: { fallbackStem?: string }) => Promise<ImportedImageAsset | null>
  onImportImageBytes?: (input: {
    bytes: Uint8Array
    name: string
    mediaType?: string
    fallbackStem?: string
  }) => ImportedImageAsset | null
}

type SelectionContext =
  | { kind: 'link'; href: string; el: Element }
  | {
      kind: 'footnote'
      refId: string | null
      defId: string
      href: string
      label: string
      bodyText: string | null
      editableInChapter: boolean
      el: Element
    }
  | {
      kind: 'image'
      src: string
      alt: string
      widthClass: ImageWidthClass | null
      hasFigure: boolean
      caption: string
      metaLabel: string | null
      el: HTMLImageElement
    }
  | { kind: 'island'; tag: string; el: Element }

interface ActiveToolbarState {
  block: BlockTag | 'other'
  list: ListTag | null
  strong: boolean
  em: boolean
  code: boolean
  sup: boolean
  sub: boolean
  del: boolean
  mark: boolean
  classes: string[]
}

const SYNC_DEBOUNCE_MS = 300
const UNDO_DEBOUNCE_MS = 350
const MAX_UNDO_HISTORY = 50
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i

function resolveDropRange(doc: Document, x: number, y: number): Range | null {
  const caretRange = (doc as Document & { caretRangeFromPoint?: (px: number, py: number) => Range | null })
    .caretRangeFromPoint?.(x, y)
  if (caretRange && doc.body?.contains(caretRange.startContainer)) return caretRange
  const caretPos = (
    doc as Document & {
      caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null
    }
  ).caretPositionFromPoint?.(x, y)
  if (caretPos && doc.body?.contains(caretPos.offsetNode)) {
    const range = doc.createRange()
    range.setStart(caretPos.offsetNode, caretPos.offset)
    range.collapse(true)
    return range
  }
  return null
}

const DEFAULT_TOOLBAR: ActiveToolbarState = {
  block: 'p',
  list: null,
  strong: false,
  em: false,
  code: false,
  sup: false,
  sub: false,
  del: false,
  mark: false,
  classes: [],
}

function resolveInBookLink(fromPath: string, rawHref: string): { path: string; fragment: string } | null {
  const { path, fragment } = splitFragment(rawHref.trim())
  if (!path) return { path: fromPath, fragment }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) || path.startsWith('//')) return null
  try {
    return { path: resolvePath(dirname(fromPath), path), fragment }
  } catch {
    return null
  }
}

function clearSelectionMarkers(doc: Document) {
  for (const el of Array.from(doc.querySelectorAll('[data-booksmith-selected]'))) {
    el.removeAttribute('data-booksmith-selected')
  }
}

function scrollWysiwygToFragment(doc: Document, win: Window, fragment: string): void {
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

export function WysiwygPane({
  path,
  content,
  archive,
  pkg,
  resolveAsset,
  linkedClasses = [],
  unlinkedClasses = [],
  externalVersion = 0,
  revealFragment,
  flushRef,
  blockActionRef,
  layoutActionRef,
  onEnsureUtilityClasses,
  onOpenRenumberFootnotes,
  onChange,
  onSwitchToCode,
  onShortcut,
  onNavigateLink,
  onSplitAtCursor,
  onSelectionChange,
  onImportImage,
  onImportImageBytes,
}: WysiwygPaneProps) {
  const [xmlError, setXmlError] = useState<string | null>(() => {
    const check = checkXmlWellFormed(content, browserXmlParser)
    return check.ok ? null : check.message
  })
  const paperTheme = useResolvedTheme()
  const [toolbar, setToolbar] = useState<ActiveToolbarState>(DEFAULT_TOOLBAR)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [context, setContext] = useState<SelectionContext | null>(null)
  const [imageAltDraft, setImageAltDraft] = useState('')
  const [captionDraft, setCaptionDraft] = useState('')
  const [captionPopoverOpen, setCaptionPopoverOpen] = useState(false)
  const [popover, setPopover] = useState<'link' | 'image' | 'replace-image' | 'footnote' | null>(null)
  const [toolMenu, setToolMenu] = useState<'align' | 'classes' | 'more-inline' | 'insert' | null>(null)
  const [linkDraft, setLinkDraft] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const [footnoteInsertBody, setFootnoteInsertBody] = useState('')
  const [footnoteInsertStyle, setFootnoteInsertStyle] = useState<FootnoteNumberStyle>('bracket')
  const [footnoteInsertError, setFootnoteInsertError] = useState<string | null>(null)
  const [footnoteEditDraft, setFootnoteEditDraft] = useState('')
  const [footnoteRemoveOpen, setFootnoteRemoveOpen] = useState(false)
  const [footnoteRemoveAlsoDef, setFootnoteRemoveAlsoDef] = useState(false)
  const [insertAltDraft, setInsertAltDraft] = useState('')
  const [insertWithCaption, setInsertWithCaption] = useState(false)
  const [insertCaptionDraft, setInsertCaptionDraft] = useState('')
  const [insertWidthClass, setInsertWidthClass] = useState<ImageWidthClass | ''>('')
  const [customClassDraft, setCustomClassDraft] = useState('')
  const [rubyDraft, setRubyDraft] = useState('')
  const [activeCharGroup, setActiveCharGroup] = useState(SPECIAL_CHAR_GROUPS[0]!.id)

  const frame = useRef<HTMLIFrameElement>(null)
  const blobCache = useRef<PreviewBlobCache>(new PreviewBlobCache())
  const readyDocs = useRef<WeakSet<Document>>(new WeakSet())
  const attachedDoc = useRef<Document | null>(null)
  const savedRange = useRef<Range | null>(null)
  const plainPastePending = useRef(false)
  const onEnsureUtilityClassesRef = useRef(onEnsureUtilityClasses)
  onEnsureUtilityClassesRef.current = onEnsureUtilityClasses
  const revealRef = useRef(revealFragment ?? null)
  revealRef.current = revealFragment ?? null
  const onSelectionChangeRef = useRef(onSelectionChange)
  onSelectionChangeRef.current = onSelectionChange
  const appliedRevealKey = useRef<number | null>(null)

  const syncTimer = useRef<number | null>(null)
  const undoTimer = useRef<number | null>(null)
  const undoStack = useRef<string[]>([])
  const undoIndex = useRef(0)
  const hasPendingEdit = useRef(false)

  const lastSyncedXhtml = useRef<string | null>(null)
  const loadedPath = useRef<string | null>(null)
  const loadedExternalVersion = useRef<number | null>(null)
  const loadedDeps = useRef<Map<string, PreviewResourceSnapshot>>(new Map())
  const paperThemeRef = useRef<'light' | 'dark'>(paperTheme)
  paperThemeRef.current = paperTheme
  const latest = useRef({ path, content, archive, pkg, externalVersion, resolveAsset })
  const liveSession = useRef<{ path: string; xhtml: string; islands: string[] }>({
    path,
    xhtml: content,
    islands: [],
  })

  const onChangeRef = useRef(onChange)
  const onShortcutRef = useRef(onShortcut)
  const onSplitAtCursorRef = useRef(onSplitAtCursor)
  const onImportImageRef = useRef(onImportImage)
  const onImportImageBytesRef = useRef(onImportImageBytes)
  onChangeRef.current = onChange
  onShortcutRef.current = onShortcut
  onSplitAtCursorRef.current = onSplitAtCursor
  onImportImageRef.current = onImportImage
  onImportImageBytesRef.current = onImportImageBytes

  const clearTimers = useCallback(() => {
    if (syncTimer.current !== null) {
      window.clearTimeout(syncTimer.current)
      syncTimer.current = null
    }
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
  }, [])

  const updateUndoFlags = useCallback(() => {
    setCanUndo(undoIndex.current > 0)
    setCanRedo(undoIndex.current < undoStack.current.length - 1)
  }, [])

  const pushUndoSnapshot = useCallback(
    (html: string) => {
      if (undoTimer.current !== null) {
        window.clearTimeout(undoTimer.current)
        undoTimer.current = null
      }
      const stack = undoStack.current
      if (stack[undoIndex.current] === html) return
      const sliced = stack.slice(0, undoIndex.current + 1)
      sliced.push(html)
      if (sliced.length > MAX_UNDO_HISTORY) {
        sliced.shift()
      }
      undoStack.current = sliced
      undoIndex.current = sliced.length - 1
      updateUndoFlags()
    },
    [updateUndoFlags],
  )

  const scheduleUndoSnapshot = useCallback(() => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current)
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null
      const body = frame.current?.contentDocument?.body
      if (body) pushUndoSnapshot(body.innerHTML)
    }, UNDO_DEBOUNCE_MS)
  }, [pushUndoSnapshot])

  const emitNow = useCallback(() => {
    if (syncTimer.current !== null) {
      window.clearTimeout(syncTimer.current)
      syncTimer.current = null
    }
    if (!hasPendingEdit.current) return
    hasPendingEdit.current = false
    const body = frame.current?.contentDocument?.body
    if (!body) return
    const session = liveSession.current
    const serializedBody = serializeEditableBody(body, session.xhtml, session.islands)
    const nextXhtml = replaceBodyInXhtml(session.xhtml, serializedBody)
    if (nextXhtml === session.xhtml) return
    session.xhtml = nextXhtml
    lastSyncedXhtml.current = nextXhtml
    onChangeRef.current(nextXhtml)
  }, [])

  const scheduleSync = useCallback(() => {
    if (syncTimer.current !== null) window.clearTimeout(syncTimer.current)
    syncTimer.current = window.setTimeout(() => {
      syncTimer.current = null
      emitNow()
    }, SYNC_DEBOUNCE_MS)
  }, [emitNow])

  useEffect(() => {
    if (!flushRef) return
    flushRef.current = emitNow
    return () => {
      if (flushRef.current === emitNow) flushRef.current = null
    }
  }, [flushRef, emitNow])

  const refreshToolbar = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const sel = doc.defaultView?.getSelection() ?? null
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0)
      if (doc.body.contains(range.startContainer)) {
        savedRange.current = range.cloneRange()
      }
    }
    setToolbar({
      block: currentBlockTag(sel, doc.body),
      list: currentListTag(sel, doc.body),
      strong: isInlineActive(sel, doc.body, 'strong'),
      em: isInlineActive(sel, doc.body, 'em'),
      code: isInlineActive(sel, doc.body, 'code'),
      sup: isInlineActive(sel, doc.body, 'sup'),
      sub: isInlineActive(sel, doc.body, 'sub'),
      del: isInlineActive(sel, doc.body, 'del'),
      mark: isInlineActive(sel, doc.body, 'mark'),
      classes: getBlockClasses(sel, doc.body),
    })
  }, [])

  const restoreRange = useCallback((doc: Document): Selection | null => {
    const win = doc.defaultView
    const sel = win?.getSelection() ?? null
    if (!sel) return null
    if (savedRange.current && doc.body.contains(savedRange.current.startContainer)) {
      sel.removeAllRanges()
      sel.addRange(savedRange.current)
    } else if (sel.rangeCount === 0) {
      const range = doc.createRange()
      range.selectNodeContents(doc.body)
      range.collapse(false)
      sel.addRange(range)
    }
    doc.body.focus()
    return sel
  }, [])

  const commitDomMutation = useCallback(
    (doc: Document) => {
      hasPendingEdit.current = true
      pushUndoSnapshot(doc.body.innerHTML)
      refreshToolbar()
      scheduleSync()
    },
    [pushUndoSnapshot, refreshToolbar, scheduleSync],
  )

  const undo = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
      pushUndoSnapshot(doc.body.innerHTML)
    }
    if (undoIndex.current <= 0) return
    undoIndex.current -= 1
    doc.body.innerHTML = undoStack.current[undoIndex.current] ?? ''
    adaptDocumentBodyInlineStyles(doc.body, paperThemeRef.current, true)
    hasPendingEdit.current = true
    setContext(null)
    updateUndoFlags()
    refreshToolbar()
    scheduleSync()
  }, [pushUndoSnapshot, refreshToolbar, scheduleSync, updateUndoFlags])

  const redo = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    if (undoIndex.current >= undoStack.current.length - 1) return
    undoIndex.current += 1
    doc.body.innerHTML = undoStack.current[undoIndex.current] ?? ''
    adaptDocumentBodyInlineStyles(doc.body, paperThemeRef.current, true)
    hasPendingEdit.current = true
    setContext(null)
    updateUndoFlags()
    refreshToolbar()
    scheduleSync()
  }, [refreshToolbar, scheduleSync, updateUndoFlags])

  const applyInline = useCallback(
    (tag: InlineTag) => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (toggleInlineFormat(doc, sel, doc.body, tag)) {
        commitDomMutation(doc)
      }
    },
    [commitDomMutation, restoreRange],
  )

  const applyBlock = useCallback(
    (tag: BlockTag) => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (setBlockTag(doc, sel, doc.body, tag)) {
        commitDomMutation(doc)
      }
    },
    [commitDomMutation, restoreRange],
  )

  useEffect(() => {
    if (!blockActionRef) return
    blockActionRef.current = applyBlock
    return () => {
      if (blockActionRef.current === applyBlock) blockActionRef.current = null
    }
  }, [blockActionRef, applyBlock])

  const runWithUtilityClasses = useCallback(
    (keys: UtilityClassKey[], actionLabel: string, action: () => void) => {
      const guard = onEnsureUtilityClassesRef.current
      if (!guard) {
        action()
        return
      }
      if (guard(keys, actionLabel, action)) {
        action()
      }
    },
    [],
  )

  const applyList = useCallback(
    (tag: ListTag) => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (toggleList(doc, sel, doc.body, tag)) {
        commitDomMutation(doc)
      }
    },
    [commitDomMutation, restoreRange],
  )

  const applyAlign = useCallback(
    (align: AlignClass) => {
      const labels: Record<AlignClass, string> = {
        'align-left': '左对齐',
        'align-center': '居中对齐',
        'align-right': '右对齐',
        'align-justify': '两端对齐',
      }
      runWithUtilityClasses([align], labels[align], () => {
        const doc = frame.current?.contentDocument
        if (!doc?.body) return
        const sel = restoreRange(doc)
        if (!sel) return
        if (toggleBlockExclusiveClass(sel, doc.body, ALIGN_CLASSES, align)) {
          commitDomMutation(doc)
        }
      })
    },
    [commitDomMutation, restoreRange, runWithUtilityClasses],
  )

  const applyIndent = useCallback(
    (indent: IndentClass) => {
      const label = indent === 'noindent' ? '取消首行缩进' : '悬挂缩进'
      runWithUtilityClasses([indent], label, () => {
        const doc = frame.current?.contentDocument
        if (!doc?.body) return
        const sel = restoreRange(doc)
        if (!sel) return
        if (toggleBlockExclusiveClass(sel, doc.body, INDENT_CLASSES, indent)) {
          commitDomMutation(doc)
        }
      })
    },
    [commitDomMutation, restoreRange, runWithUtilityClasses],
  )

  const applyToggleClass = useCallback(
    (className: string) => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (toggleBlockClass(sel, doc.body, className)) {
        commitDomMutation(doc)
      }
    },
    [commitDomMutation, restoreRange],
  )

  const applyRuby = useCallback(
    (rtText: string): boolean => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return false
      const sel = restoreRange(doc)
      if (!sel) return false
      if (insertRubyAnnotation(doc, sel, doc.body, rtText)) {
        commitDomMutation(doc)
        return true
      }
      return false
    },
    [commitDomMutation, restoreRange],
  )

  const handleInsertHr = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const sel = restoreRange(doc)
    if (!sel) return
    if (insertHorizontalRule(doc, sel, doc.body)) {
      commitDomMutation(doc)
    }
  }, [commitDomMutation, restoreRange])

  const handleInsertSceneBreak = useCallback(() => {
    runWithUtilityClasses(['scene-break'], '场景分节符', () => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (insertSceneBreak(doc, sel, doc.body)) {
        commitDomMutation(doc)
      }
    })
  }, [commitDomMutation, restoreRange, runWithUtilityClasses])

  const handleInsertPageBreak = useCallback(() => {
    runWithUtilityClasses(['page-break'], '强制分页', () => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (insertPageBreak(doc, sel, doc.body)) {
        commitDomMutation(doc)
      }
    })
  }, [commitDomMutation, restoreRange, runWithUtilityClasses])

  const handleInsertSpecialChar = useCallback(
    (char: string) => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel) return
      if (insertTextAtRange(doc, sel, doc.body, char)) {
        commitDomMutation(doc)
      }
    },
    [commitDomMutation, restoreRange],
  )

  const openFootnotePopover = useCallback(() => {
    setFootnoteInsertBody('')
    setFootnoteInsertError(null)
    setToolMenu(null)
    setPopover((cur) => (cur === 'footnote' ? null : 'footnote'))
  }, [])

  useEffect(() => {
    if (!layoutActionRef) return
    const dispatch = (action: WysiwygLayoutAction) => {
      if (action.kind === 'align') applyAlign(action.align)
      else if (action.kind === 'indent') applyIndent(action.indent)
      else if (action.kind === 'scene-break') handleInsertSceneBreak()
      else if (action.kind === 'page-break') handleInsertPageBreak()
      else if (action.kind === 'list') applyList(action.list)
      else if (action.kind === 'footnote') openFootnotePopover()
    }
    layoutActionRef.current = dispatch
    return () => {
      if (layoutActionRef.current === dispatch) layoutActionRef.current = null
    }
  }, [layoutActionRef, applyAlign, applyIndent, handleInsertSceneBreak, handleInsertPageBreak, applyList, openFootnotePopover])

  const handleClearFormatting = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const sel = restoreRange(doc)
    if (!sel) return
    if (clearInlineFormatting(sel, doc.body)) {
      commitDomMutation(doc)
    }
  }, [commitDomMutation, restoreRange])

  const handleInsertSplitMarker = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const sel = restoreRange(doc)
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0).cloneRange()
    const island = findIslandAncestor(range.startContainer, doc.body)
    if (island) {
      range.setStartBefore(island)
      range.collapse(true)
    } else {
      range.collapse(true)
    }
    const marker = doc.createElement('hr')
    marker.setAttribute('class', SPLIT_MARKER_CLASS)
    range.insertNode(marker)
    const after = doc.createRange()
    after.setStartAfter(marker)
    after.collapse(true)
    sel.removeAllRanges()
    sel.addRange(after)
    commitDomMutation(doc)
  }, [commitDomMutation, restoreRange])

  const handleSplitAtCursor = useCallback(() => {
    if (!onSplitAtCursorRef.current) return
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const sel = restoreRange(doc)
    if (!sel || sel.rangeCount === 0) return

    const range = sel.getRangeAt(0).cloneRange()
    const island = findIslandAncestor(range.startContainer, doc.body)
    if (island) {
      range.setStartBefore(island)
      range.collapse(true)
    } else {
      range.collapse(true)
    }

    // Insert a temporary sentinel so WYSIWYG shares the exact `@booksmith/core` XML split engine.
    // See ADR 2026-11-21-chapter-structure-and-resource-tools.
    const sentinelClass = 'booksmith-cursor-split-sentinel'
    const sentinel = doc.createElement('hr')
    sentinel.setAttribute('class', sentinelClass)
    range.insertNode(sentinel)

    const session = liveSession.current
    const serializedBody = serializeEditableBody(doc.body, session.xhtml, session.islands)
    const withSentinel = replaceBodyInXhtml(session.xhtml, serializedBody)
    sentinel.remove()

    const sentinelTag = `<hr class="${sentinelClass}" />`
    const offset = withSentinel.indexOf(sentinelTag)
    if (offset < 0) return
    const cleanXhtml = withSentinel.slice(0, offset) + withSentinel.slice(offset + sentinelTag.length)

    // Sync any pending visual edits before delegating the split to the workspace handler.
    if (hasPendingEdit.current && cleanXhtml !== session.xhtml) {
      hasPendingEdit.current = false
      session.xhtml = cleanXhtml
      lastSyncedXhtml.current = cleanXhtml
      onChangeRef.current(cleanXhtml)
    }
    onSplitAtCursorRef.current(cleanXhtml, offset)
  }, [restoreRange])

  const frameListenersCleanup = useRef<(() => void) | null>(null)

  const isDocReady = useCallback((): boolean => {
    const doc = frame.current?.contentDocument
    if (!doc?.documentElement || !doc.body) return false
    return doc.documentElement.hasAttribute('data-booksmith-shell') || readyDocs.current.has(doc)
  }, [])

  const hydrateEmbeddedImages = useCallback(
    (doc: Document, chapterPath: string): boolean => {
      const importBytes = onImportImageBytesRef.current
      if (!importBytes || !doc.body) return false

      const base = dirname(chapterPath)
      let changedSync = false

      for (const img of Array.from(doc.body.querySelectorAll('img'))) {
        if (img.hasAttribute('data-booksmith-src') || img.hasAttribute('data-booksmith-importing')) continue
        const rawSrc = (img.getAttribute('src') ?? '').trim()
        if (!rawSrc) continue

        if (/^data:image\//i.test(rawSrc)) {
          const decoded = decodeDataImageUri(rawSrc)
          if (!decoded) continue
          const imported = importBytes({
            bytes: decoded.bytes,
            name: `pasted-image.${decoded.extension}`,
            mediaType: decoded.mediaType,
            fallbackStem: 'pasted-image',
          })
          if (!imported) continue
          const relativeHref = relativePath(base, imported.path)
          const imgUrl = blobCache.current.urlFor(imported.path, imported.bytes, imported.mediaType)
          loadedDeps.current.set(imported.path, { bytes: imported.bytes, mime: imported.mediaType })
          img.setAttribute('src', imgUrl)
          img.setAttribute('data-booksmith-src', relativeHref)
          if (!img.hasAttribute('alt')) {
            img.setAttribute('alt', defaultAltForAssetPath(imported.path))
          }
          changedSync = true
          continue
        }

        if (/^blob:/i.test(rawSrc)) {
          img.setAttribute('data-booksmith-importing', 'true')
          void fetch(rawSrc)
            .then((response) => response.blob())
            .then(async (blob) => {
              if (!blob.type.startsWith('image/')) return
              const bytes = new Uint8Array(await blob.arrayBuffer())
              if (bytes.byteLength === 0) return
              if (loadedPath.current !== chapterPath || frame.current?.contentDocument !== doc || !doc.body?.contains(img)) {
                return
              }
              const imported = onImportImageBytesRef.current?.({
                bytes,
                name: 'pasted-image',
                mediaType: blob.type,
                fallbackStem: 'pasted-image',
              })
              if (!imported) return
              const relativeHref = relativePath(dirname(chapterPath), imported.path)
              const imgUrl = blobCache.current.urlFor(imported.path, imported.bytes, imported.mediaType)
              loadedDeps.current.set(imported.path, { bytes: imported.bytes, mime: imported.mediaType })
              img.setAttribute('src', imgUrl)
              img.setAttribute('data-booksmith-src', relativeHref)
              if (!img.hasAttribute('alt')) {
                img.setAttribute('alt', defaultAltForAssetPath(imported.path))
              }
              img.removeAttribute('data-booksmith-importing')
              commitDomMutation(doc)
            })
            .catch(() => {
              // Ignore unreachable or revoked external blob URLs.
            })
            .finally(() => {
              img.removeAttribute('data-booksmith-importing')
            })
        }
      }

      return changedSync
    },
    [commitDomMutation],
  )

  const importAndInsertFiles = useCallback(
    async (
      doc: Document,
      chapterPath: string,
      files: File[],
      initialRange: Range | null,
      preferredAlt = '',
    ) => {
      const importer = onImportImageRef.current
      if (!importer || files.length === 0) return

      const importedList: ImportedImageAsset[] = []
      for (const file of files) {
        const imported = await importer(file, { fallbackStem: 'pasted-image' })
        if (imported) importedList.push(imported)
      }
      if (importedList.length === 0) return
      if (loadedPath.current !== chapterPath || frame.current?.contentDocument !== doc || !doc.body) return

      let range: Range | null =
        initialRange && doc.body.contains(initialRange.startContainer) ? initialRange.cloneRange() : null
      if (!range) {
        const sel = restoreRange(doc)
        if (!sel || sel.rangeCount === 0) return
        range = sel.getRangeAt(0).cloneRange()
      }

      const island = findIslandAncestor(range.startContainer, doc.body)
      if (island) {
        range.setStartBefore(island)
        range.collapse(true)
      }

      const base = dirname(chapterPath)
      let activeRange = range
      for (let index = 0; index < importedList.length; index += 1) {
        const imported = importedList[index]!
        const relativeHref = relativePath(base, imported.path)
        const imgUrl = blobCache.current.urlFor(imported.path, imported.bytes, imported.mediaType)
        loadedDeps.current.set(imported.path, { bytes: imported.bytes, mime: imported.mediaType })
        const altText = (index === 0 && preferredAlt ? preferredAlt : '') || defaultAltForAssetPath(imported.path)
        const inserted = insertImageAtRange(doc, activeRange, imgUrl, relativeHref, altText)
        const nextRange = doc.createRange()
        nextRange.setStartAfter(inserted)
        nextRange.collapse(true)
        activeRange = nextRange
      }

      commitDomMutation(doc)
    },
    [commitDomMutation, restoreRange],
  )

  const attachFrameListeners = useCallback(
    (doc: Document) => {
      if (attachedDoc.current === doc || !doc.body) return
      frameListenersCleanup.current?.()

      const onInput = () => {
        if (hydrateEmbeddedImages(doc, latest.current.path)) {
          commitDomMutation(doc)
          return
        }
        hasPendingEdit.current = true
        scheduleUndoSnapshot()
        scheduleSync()
        refreshToolbar()
      }

      const onPaste = (event: ClipboardEvent) => {
        if (!event.clipboardData) return
        const plainOnly = plainPastePending.current
        plainPastePending.current = false
        const chapterPath = latest.current.path

        if (!plainOnly) {
          const files = extractImageFilesFromDataTransfer(event.clipboardData)
          const html = event.clipboardData.getData('text/html') ?? ''
          if (files.length > 0 && onImportImageRef.current && shouldInterceptHtmlPasteWithFiles(html)) {
            event.preventDefault()
            const sel = doc.defaultView?.getSelection()
            const capturedRange =
              sel && sel.rangeCount > 0 && doc.body?.contains(sel.getRangeAt(0).startContainer)
                ? sel.getRangeAt(0).cloneRange()
                : (savedRange.current?.cloneRange() ?? null)
            const htmlAlt = files.length === 1 ? extractSingleImageAltFromHtml(html) : ''
            void importAndInsertFiles(doc, chapterPath, files, capturedRange, htmlAlt)
            return
          }
        }

        event.preventDefault()
        const rawHtml = plainOnly ? '' : event.clipboardData.getData('text/html')
        const rawText = event.clipboardData.getData('text/plain')
        const cleanHtml = rawHtml ? sanitizePastedHtml(rawHtml) : plainTextToHtml(rawText)
        const fallbackHtml = cleanHtml || plainTextToHtml(rawText)
        if (!fallbackHtml) return

        const sel = doc.defaultView?.getSelection()
        if (!sel || !doc.body) return
        if (insertSanitizedHtmlAtRange(doc, sel, doc.body, fallbackHtml)) {
          if (!plainOnly) {
            hydrateEmbeddedImages(doc, chapterPath)
          }
          commitDomMutation(doc)
        }
      }

      const onDragOver = (event: DragEvent) => {
        if (!onImportImageRef.current) return
        if (event.dataTransfer?.types.includes('Files')) {
          event.preventDefault()
        }
      }

      const onDrop = (event: DragEvent) => {
        if (!onImportImageRef.current) return
        const files = extractImageFilesFromDataTransfer(event.dataTransfer)
        if (files.length === 0) return
        event.preventDefault()
        const dropRange = resolveDropRange(doc, event.clientX, event.clientY) ?? (savedRange.current?.cloneRange() ?? null)
        void importAndInsertFiles(doc, latest.current.path, files, dropRange)
      }

      const onSelectionChange = () => {
        refreshToolbar()
        const sel = doc.defaultView?.getSelection()
        const text = sel && !sel.isCollapsed ? sel.toString() : ''
        onSelectionChangeRef.current?.(text)
      }

      const onClick = (event: MouseEvent) => {
        const target = event.target as Node | null
        if (!target || !doc.body) return
        clearSelectionMarkers(doc)

        const island = findIslandAncestor(target, doc.body)
        if (island) {
          event.preventDefault()
          island.setAttribute('data-booksmith-selected', 'true')
          setContext({ kind: 'island', tag: island.tagName.toLowerCase(), el: island })
          setPopover(null)
          return
        }

        const targetEl = target.nodeType === 1 ? (target as Element) : target.parentElement
        if (targetEl && targetEl.tagName.toLowerCase() === 'img') {
          const img = targetEl as HTMLImageElement
          img.setAttribute('data-booksmith-selected', 'true')
          const rawSrc = img.getAttribute('data-booksmith-src') ?? img.getAttribute('src') ?? ''
          const rawAlt = img.hasAttribute('data-booksmith-no-alt')
            ? ''
            : (img.getAttribute('data-booksmith-orig-alt') ?? img.getAttribute('alt') ?? '')
          const hasFigure = Boolean(findFigureAncestor(img, doc.body))
          const caption = getFigureCaptionText(img, doc.body) ?? ''
          const widthClass = getImageWidthClass(img)

          const cur = latest.current
          let metaParts: string[] = []
          try {
            const targetPath = resolvePath(dirname(cur.path), splitFragment(rawSrc).path)
            const bytes = cur.archive.entries.get(targetPath)
            const mime = mediaTypeOf(targetPath, cur.pkg)
            const dims = bytes ? probeImageDimensions(bytes, mime) : null
            if (dims) {
              metaParts.push(`${dims.width}×${dims.height}`)
            } else if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              metaParts.push(`${img.naturalWidth}×${img.naturalHeight}`)
            }
            if (bytes && bytes.byteLength > 0) {
              metaParts.push(formatBytes(bytes.byteLength))
            }
          } catch {
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              metaParts = [`${img.naturalWidth}×${img.naturalHeight}`]
            }
          }

          setImageAltDraft(rawAlt)
          setCaptionDraft(caption)
          setCaptionPopoverOpen(false)
          setContext({
            kind: 'image',
            src: rawSrc,
            alt: rawAlt,
            widthClass,
            hasFigure,
            caption,
            metaLabel: metaParts.length > 0 ? metaParts.join(' · ') : null,
            el: img,
          })
          setPopover(null)
          return
        }

        const anchor = findAncestor(target, doc.body, (el) => el.tagName.toLowerCase() === 'a')
        if (anchor) {
          event.preventDefault()
          const rawHref = anchor.getAttribute('href') ?? ''
          const session = liveSession.current
          const currentXhtml =
            hasPendingEdit.current && doc.body
              ? replaceBodyInXhtml(session.xhtml, serializeEditableBody(doc.body, session.xhtml, session.islands))
              : session.xhtml
          const scanned = scanChapterFootnotes(currentXhtml, latest.current.path)
          const anchorId = anchor.getAttribute('id')
          const matchedFootnote = scanned.find(
            (fn) =>
              (anchorId !== null && fn.refId === anchorId) ||
              (fn.href === rawHref &&
                (fn.refId === null ||
                  anchor.getAttribute('epub:type')?.includes('noteref') ||
                  anchor.getAttribute('role') === 'doc-noteref' ||
                  anchor.classList.contains('noteref') ||
                  Boolean(anchor.closest('sup')))),
          )
          if (matchedFootnote) {
            anchor.setAttribute('data-booksmith-selected', 'true')
            setFootnoteEditDraft(matchedFootnote.bodyText ?? '')
            setFootnoteRemoveOpen(false)
            setFootnoteRemoveAlsoDef(false)
            setContext({
              kind: 'footnote',
              refId: matchedFootnote.refId,
              defId: matchedFootnote.defId,
              href: matchedFootnote.href,
              label: matchedFootnote.label,
              bodyText: matchedFootnote.bodyText,
              editableInChapter: matchedFootnote.editableInChapter,
              el: anchor,
            })
            setPopover(null)
            return
          }
          anchor.setAttribute('data-booksmith-selected', 'true')
          setContext({ kind: 'link', href: rawHref, el: anchor })
          setPopover(null)
          return
        }

        setContext(null)
      }

      const onCopy = (event: ClipboardEvent) => {
        const sel = doc.defaultView?.getSelection()
        if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !event.clipboardData) return
        const scratch = doc.createElement('div')
        scratch.appendChild(sel.getRangeAt(0).cloneContents())
        const html = `<div ${INTERNAL_CLIPBOARD_MARKER}>${scratch.innerHTML}</div>`
        const text = sel.toString()
        event.preventDefault()
        event.clipboardData.setData('text/html', html)
        event.clipboardData.setData('text/plain', text)
      }

      const onKeyDown = (event: KeyboardEvent) => {
        const headingTag = matchHeadingShortcut(event)
        if (headingTag) {
          event.preventDefault()
          applyBlock(headingTag)
          return
        }
        const alignKey = matchAlignShortcut(event)
        if (alignKey) {
          event.preventDefault()
          applyAlign(alignKey)
          return
        }
        if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const sel = doc.defaultView?.getSelection()
          if (sel && doc.body && currentListTag(sel, doc.body)) {
            event.preventDefault()
            const changed = event.shiftKey
              ? outdentListItem(doc, sel, doc.body)
              : indentListItem(doc, sel, doc.body)
            if (changed) commitDomMutation(doc)
            return
          }
        }
        const modifier = event.metaKey || event.ctrlKey
        if (event.ctrlKey && event.key === 'Tab') {
          event.preventDefault()
          emitNow()
          onShortcutRef.current?.(event.shiftKey ? 'prev-tab' : 'next-tab')
          return
        }
        if (modifier) {
          const key = event.key.toLowerCase()
          if (key === 'v' && event.shiftKey) {
            plainPastePending.current = true
            window.setTimeout(() => {
              plainPastePending.current = false
            }, 300)
            return
          }
          if (key === 's' && !event.shiftKey) {
            event.preventDefault()
            emitNow()
            onShortcutRef.current?.('save')
            return
          }
          if (key === 'w' && !event.shiftKey) {
            event.preventDefault()
            emitNow()
            onShortcutRef.current?.('close-tab')
            return
          }
          if (key === 'f' && event.shiftKey) {
            event.preventDefault()
            onShortcutRef.current?.('search')
            return
          }
          if (key === 'k' && !event.shiftKey) {
            event.preventDefault()
            onShortcutRef.current?.('command-palette')
            return
          }
          if (key === 'b' && !event.shiftKey) {
            event.preventDefault()
            applyInline('strong')
            return
          }
          if (key === 'i' && !event.shiftKey) {
            event.preventDefault()
            applyInline('em')
            return
          }
          if (key === 'e' && !event.shiftKey) {
            event.preventDefault()
            applyInline('code')
            return
          }
          if (key === 'x' && event.shiftKey) {
            event.preventDefault()
            applyInline('del')
            return
          }
          if (event.shiftKey && (event.code === 'Digit7' || event.key === '7')) {
            event.preventDefault()
            applyList('ol')
            return
          }
          if (event.shiftKey && (event.code === 'Digit8' || event.key === '8')) {
            event.preventDefault()
            applyList('ul')
            return
          }
          if (key === 'z') {
            event.preventDefault()
            if (event.shiftKey) redo()
            else undo()
            return
          }
          if (key === 'y' && event.ctrlKey && !event.metaKey) {
            event.preventDefault()
            redo()
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            if (event.shiftKey) handleInsertSplitMarker()
            else handleSplitAtCursor()
            return
          }
        }

        if (event.key === 'Enter' && !event.shiftKey) {
          const sel = doc.defaultView?.getSelection()
          if (sel && doc.body && splitHeadingOnEnter(doc, sel, doc.body)) {
            event.preventDefault()
            commitDomMutation(doc)
          }
        }
      }

      doc.body.addEventListener('input', onInput)
      doc.body.addEventListener('paste', onPaste)
      doc.body.addEventListener('click', onClick)
      doc.body.addEventListener('copy', onCopy)
      doc.body.addEventListener('keyup', onSelectionChange)
      doc.body.addEventListener('mouseup', onSelectionChange)
      doc.addEventListener('dragover', onDragOver)
      doc.addEventListener('drop', onDrop)
      doc.addEventListener('selectionchange', onSelectionChange)
      doc.addEventListener('keydown', onKeyDown)
      attachedDoc.current = doc

      frameListenersCleanup.current = () => {
        doc.body?.removeEventListener('input', onInput)
        doc.body?.removeEventListener('paste', onPaste)
        doc.body?.removeEventListener('click', onClick)
        doc.body?.removeEventListener('copy', onCopy)
        doc.body?.removeEventListener('keyup', onSelectionChange)
        doc.body?.removeEventListener('mouseup', onSelectionChange)
        doc.removeEventListener('dragover', onDragOver)
        doc.removeEventListener('drop', onDrop)
        doc.removeEventListener('selectionchange', onSelectionChange)
        doc.removeEventListener('keydown', onKeyDown)
        if (attachedDoc.current === doc) attachedDoc.current = null
      }
    },
    [
      applyAlign,
      applyBlock,
      applyInline,
      applyList,
      commitDomMutation,
      emitNow,
      handleInsertSplitMarker,
      handleSplitAtCursor,
      hydrateEmbeddedImages,
      importAndInsertFiles,
      redo,
      refreshToolbar,
      scheduleSync,
      scheduleUndoSnapshot,
      undo,
    ],
  )

  const syncResourcesInPlace = useCallback(
    (
      doc: Document,
      nextPath: string,
      nextContent: string,
      nextArchive: EpubArchive,
      nextPkg: EpubPackage,
      nextResolveAsset?: PreviewAssetResolver,
    ) => {
      const built = buildPreviewDocument({
        xhtml: nextContent,
        path: nextPath,
        archive: nextArchive,
        pkg: nextPkg,
        editable: { paperTheme: paperThemeRef.current },
        blobCache: blobCache.current,
        resolveAsset: nextResolveAsset,
      })
      patchHead(doc, built.doc)

      if (doc.body) {
        const base = dirname(nextPath)
        for (const img of Array.from(doc.body.querySelectorAll('img[data-booksmith-src]'))) {
          const rawSrc = img.getAttribute('data-booksmith-src')
          if (!rawSrc || /^(data:|https?:|blob:)/i.test(rawSrc.trim())) continue
          const targetPath = resolvePath(base, rawSrc)
          const resolved = nextResolveAsset?.(targetPath)
          let url: string | null = null
          if (resolved?.kind === 'url') {
            built.dependencies.set(targetPath, { bytes: undefined, assetKey: resolved.key, mime: resolved.mime })
            url = resolved.url
          } else {
            const bytes = resolved?.kind === 'bytes' ? resolved.bytes : nextArchive.entries.get(targetPath)
            const mime = resolved?.kind === 'bytes' ? resolved.mime : mediaTypeOf(targetPath, nextPkg)
            built.dependencies.set(targetPath, { bytes, mime })
            if (bytes) url = blobCache.current.urlFor(targetPath, bytes, mime)
          }

          if (url) {
            if (img.getAttribute('src') !== url) img.setAttribute('src', url)
            if (img.hasAttribute('data-missing')) {
              if (img.hasAttribute('data-booksmith-no-alt')) {
                img.removeAttribute('alt')
                img.removeAttribute('data-booksmith-no-alt')
              } else if (img.hasAttribute('data-booksmith-orig-alt')) {
                img.setAttribute('alt', img.getAttribute('data-booksmith-orig-alt') ?? '')
                img.removeAttribute('data-booksmith-orig-alt')
              }
              img.removeAttribute('data-missing')
            }
          } else if (!img.hasAttribute('data-missing')) {
            const existingAlt = img.getAttribute('alt')
            if (existingAlt === null) {
              img.setAttribute('data-booksmith-no-alt', 'true')
            } else {
              img.setAttribute('data-booksmith-orig-alt', existingAlt)
            }
            img.setAttribute('alt', `${existingAlt ?? ''}（缺失图片：${rawSrc}）`)
            img.removeAttribute('src')
            img.setAttribute('data-missing', 'true')
          }
        }
      }

      loadedDeps.current = built.dependencies
      blobCache.current.flushObsolete(nextArchive)
    },
    [],
  )

  const loadDocumentIntoFrame = useCallback(
    (
      nextPath: string,
      nextContent: string,
      nextArchive: EpubArchive,
      nextPkg: EpubPackage,
      nextExternalVersion: number,
      nextResolveAsset?: PreviewAssetResolver,
    ) => {
      const iframe = frame.current
      const doc = iframe?.contentDocument
      const win = iframe?.contentWindow
      if (!iframe || !doc?.body || !win || !isDocReady()) return

      const samePath = loadedPath.current === nextPath
      let preservedScrollRatio = 0
      if (samePath) {
        const scrollable = doc.documentElement.scrollHeight - win.innerHeight
        preservedScrollRatio = scrollable > 0 ? win.scrollY / scrollable : 0
      }

      const built = buildPreviewDocument({
        xhtml: nextContent,
        path: nextPath,
        archive: nextArchive,
        pkg: nextPkg,
        editable: { paperTheme: paperThemeRef.current },
        blobCache: blobCache.current,
        resolveAsset: nextResolveAsset,
      })

      readyDocs.current.add(doc)
      patchDocument(doc, built.doc)
      blobCache.current.flushObsolete(nextArchive)
      attachFrameListeners(doc)

      liveSession.current = { path: nextPath, xhtml: nextContent, islands: built.islands }
      lastSyncedXhtml.current = nextContent
      loadedPath.current = nextPath
      loadedExternalVersion.current = nextExternalVersion
      loadedDeps.current = built.dependencies
      savedRange.current = null
      hasPendingEdit.current = false

      const pending = revealRef.current
      if (pending && pending.path === nextPath && appliedRevealKey.current !== pending.key) {
        appliedRevealKey.current = pending.key
        if (!samePath) win.getSelection()?.removeAllRanges()
        scrollWysiwygToFragment(doc, win, pending.fragment)
      } else if (!samePath) {
        win.getSelection()?.removeAllRanges()
        win.scrollTo(0, 0)
      } else if (preservedScrollRatio > 0) {
        const nextScrollable = doc.documentElement.scrollHeight - win.innerHeight
        if (nextScrollable > 0) win.scrollTo(0, preservedScrollRatio * nextScrollable)
      }

      undoStack.current = [doc.body.innerHTML]
      undoIndex.current = 0
      updateUndoFlags()
      refreshToolbar()
      setContext(null)
      setPopover(null)
    },
    [attachFrameListeners, isDocReady, refreshToolbar, updateUndoFlags],
  )

  const handleFrameLoad = useCallback(() => {
    const doc = frame.current?.contentDocument
    if (doc) readyDocs.current.add(doc)
    const cur = latest.current
    const wellFormed = checkXmlWellFormed(cur.content, browserXmlParser)
    if (!wellFormed.ok) {
      setXmlError(wellFormed.message)
      return
    }
    loadDocumentIntoFrame(cur.path, cur.content, cur.archive, cur.pkg, cur.externalVersion, cur.resolveAsset)
  }, [loadDocumentIntoFrame])

  useEffect(() => {
    if (!revealFragment || revealFragment.path !== path) return
    if (appliedRevealKey.current === revealFragment.key) return
    const doc = frame.current?.contentDocument
    const win = frame.current?.contentWindow
    if (!doc || !win || !isDocReady() || loadedPath.current !== path) return
    appliedRevealKey.current = revealFragment.key
    scrollWysiwygToFragment(doc, win, revealFragment.fragment)
  }, [revealFragment?.key, revealFragment?.path, revealFragment?.fragment, path, isDocReady])

  useEffect(() => {
    paperThemeRef.current = paperTheme
    const doc = frame.current?.contentDocument
    if (!doc?.head || !doc.body || !isDocReady() || loadedPath.current !== path) return
    const cur = latest.current
    const built = buildPreviewDocument({
      xhtml: liveSession.current.xhtml,
      path: cur.path,
      archive: cur.archive,
      pkg: cur.pkg,
      editable: { paperTheme },
      blobCache: blobCache.current,
      resolveAsset: cur.resolveAsset,
    })
    patchHead(doc, built.doc)
    adaptDocumentBodyInlineStyles(doc.body, paperTheme, true)
    blobCache.current.flushObsolete(cur.archive)
  }, [paperTheme, path, isDocReady])

  useEffect(() => {
    latest.current = { path, content, archive, pkg, externalVersion, resolveAsset }

    const isSameSession =
      loadedPath.current === path &&
      liveSession.current.path === path &&
      content === lastSyncedXhtml.current &&
      loadedExternalVersion.current === externalVersion

    if (isSameSession) {
      if (!previewResourcesChanged(loadedDeps.current, archive, pkg, resolveAsset)) return
      const doc = frame.current?.contentDocument
      if (doc && isDocReady()) {
        syncResourcesInPlace(doc, path, content, archive, pkg, resolveAsset)
      }
      return
    }

    // Flush any pending edits before loading a new document or external reset.
    if (hasPendingEdit.current) {
      emitNow()
    }
    hasPendingEdit.current = false
    clearTimers()

    const wellFormed = checkXmlWellFormed(content, browserXmlParser)
    if (!wellFormed.ok) {
      frameListenersCleanup.current?.()
      loadedPath.current = null
      setXmlError(wellFormed.message)
      setContext(null)
      setPopover(null)
      return
    }

    if (xmlError !== null) {
      setXmlError(null)
      return
    }

    loadDocumentIntoFrame(path, content, archive, pkg, externalVersion, resolveAsset)
  }, [
    path,
    content,
    archive,
    pkg,
    resolveAsset,
    externalVersion,
    xmlError,
    clearTimers,
    emitNow,
    isDocReady,
    loadDocumentIntoFrame,
    syncResourcesInPlace,
  ])

  useEffect(() => {
    return () => {
      if (syncTimer.current !== null) emitNow()
      clearTimers()
      frameListenersCleanup.current?.()
      loadedPath.current = null
      blobCache.current.dispose()
    }
  }, [clearTimers, emitNow])

  const bookImages = useMemo(() => {
    const items: Array<{ path: string; relativeHref: string }> = []
    const base = dirname(path)
    for (const entryPath of archive.order) {
      if (!IMAGE_EXTENSION.test(entryPath)) continue
      items.push({
        path: entryPath,
        relativeHref: relativePath(base, entryPath),
      })
    }
    return items
  }, [archive, path])

  const imageThumbnails = useMemo(() => {
    if (popover !== 'image' && popover !== 'replace-image') {
      return { urls: new Map<string, string>(), blobs: [] as string[] }
    }
    const urls = new Map<string, string>()
    const blobs: string[] = []
    for (const item of bookImages) {
      const resolved = resolveAsset?.(item.path)
      if (resolved?.kind === 'url') {
        urls.set(item.path, resolved.url)
        continue
      }
      const bytes = resolved?.kind === 'bytes' ? resolved.bytes : archive.entries.get(item.path)
      if (!bytes) continue
      const mime = resolved?.kind === 'bytes' ? resolved.mime : mediaTypeOf(item.path, pkg)
      const copy = new Uint8Array(bytes.length)
      copy.set(bytes)
      const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }))
      urls.set(item.path, url)
      blobs.push(url)
    }
    return { urls, blobs }
  }, [popover, bookImages, archive, pkg, resolveAsset])

  useEffect(() => {
    return () => {
      for (const url of imageThumbnails.blobs) URL.revokeObjectURL(url)
    }
  }, [imageThumbnails])

  const openLinkPopover = () => {
    if (popover === 'link') {
      setPopover(null)
      return
    }
    const doc = frame.current?.contentDocument
    const sel = doc?.defaultView?.getSelection()
    const existingAnchor =
      context?.kind === 'link'
        ? context.el
        : doc?.body && sel?.anchorNode
          ? findAncestor(sel.anchorNode, doc.body, (el) => el.tagName.toLowerCase() === 'a')
          : null
    setLinkDraft(existingAnchor?.getAttribute('href') ?? '')
    setLinkError(null)
    setPopover('link')
  }

  const submitLink = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = linkDraft.trim()
    if (!trimmed) {
      setLinkError('请输入链接地址（如 ch004.xhtml#sec1 或 https://...）')
      return
    }
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    if (context?.kind === 'link') {
      context.el.setAttribute('href', trimmed)
      setContext({ ...context, href: trimmed })
      setPopover(null)
      commitDomMutation(doc)
      return
    }
    const sel = restoreRange(doc)
    if (!sel) return
    if (applyLink(doc, sel, doc.body, trimmed)) {
      setPopover(null)
      commitDomMutation(doc)
    }
  }

  const handleUnlink = () => {
    const doc = frame.current?.contentDocument
    if (!doc?.body) return
    const anchor =
      context?.kind === 'link'
        ? context.el
        : savedRange.current
          ? findAncestor(savedRange.current.commonAncestorContainer, doc.body, (el) => el.tagName.toLowerCase() === 'a')
          : null
    if (anchor && removeAnchor(anchor)) {
      setContext(null)
      setPopover(null)
      commitDomMutation(doc)
    }
  }

  const resolveBookImageUrl = (targetPath: string): string | null => {
    const resolved = resolveAsset?.(targetPath)
    if (resolved?.kind === 'url') {
      loadedDeps.current.set(targetPath, { bytes: undefined, assetKey: resolved.key, mime: resolved.mime })
      return resolved.url
    }
    const bytes = resolved?.kind === 'bytes' ? resolved.bytes : archive.entries.get(targetPath)
    if (!bytes) return null
    const mime = resolved?.kind === 'bytes' ? resolved.mime : mediaTypeOf(targetPath, pkg)
    const imgUrl = blobCache.current.urlFor(targetPath, bytes, mime)
    loadedDeps.current.set(targetPath, { bytes, mime })
    return imgUrl
  }

  const handleInsertImage = (targetPath: string, relativeHref: string) => {
    const imgUrl = resolveBookImageUrl(targetPath)
    if (!imgUrl) return

    if (popover === 'replace-image' && context?.kind === 'image') {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      replaceImageSource(context.el, imgUrl, relativeHref)
      const bytes = archive.entries.get(targetPath)
      const mime = mediaTypeOf(targetPath, pkg)
      const dims = bytes ? probeImageDimensions(bytes, mime) : null
      const metaParts: string[] = []
      if (dims) metaParts.push(`${dims.width}×${dims.height}`)
      if (bytes && bytes.byteLength > 0) metaParts.push(formatBytes(bytes.byteLength))
      setContext({
        ...context,
        src: relativeHref,
        metaLabel: metaParts.length > 0 ? metaParts.join(' · ') : null,
      })
      setPopover(null)
      commitDomMutation(doc)
      return
    }

    const keys: UtilityClassKey[] = []
    if (insertWithCaption) keys.push('figure-block')
    if (insertWidthClass) keys.push(insertWidthClass)

    const doInsert = () => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const sel = restoreRange(doc)
      if (!sel || sel.rangeCount === 0) return
      const altText = insertAltDraft.trim() || basename(targetPath).replace(/\.[^.]+$/, '')
      insertImageAtRange(doc, sel.getRangeAt(0), imgUrl, relativeHref, altText, {
        withCaption: insertWithCaption,
        captionText: insertCaptionDraft.trim() || altText,
        widthClass: insertWidthClass || null,
        body: doc.body,
      })
      setInsertAltDraft('')
      setInsertCaptionDraft('')
      setInsertWithCaption(false)
      setInsertWidthClass('')
      setPopover(null)
      commitDomMutation(doc)
    }

    if (keys.length > 0) {
      runWithUtilityClasses(keys, insertWithCaption ? '插入带图注插图' : '设置图片宽度', doInsert)
    } else {
      doInsert()
    }
  }

  const resolveLiveImage = (doc: Document, img: HTMLImageElement, rawSrc: string): HTMLImageElement | null => {
    if (img.isConnected && doc.body.contains(img)) return img
    for (const candidate of Array.from(doc.body.querySelectorAll('img'))) {
      if ((candidate.getAttribute('data-booksmith-src') ?? candidate.getAttribute('src')) === rawSrc) {
        return candidate as HTMLImageElement
      }
    }
    return null
  }

  const handleSetImageWidth = (widthClass: ImageWidthClass | null) => {
    if (context?.kind !== 'image') return
    const snapshot = context
    const apply = () => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const liveImg = resolveLiveImage(doc, snapshot.el, snapshot.src)
      if (!liveImg) return
      liveImg.setAttribute('data-booksmith-selected', 'true')
      setImageWidthClass(liveImg, widthClass)
      setContext({
        ...snapshot,
        el: liveImg,
        widthClass: getImageWidthClass(liveImg),
        hasFigure: Boolean(findFigureAncestor(liveImg, doc.body)),
        caption: getFigureCaptionText(liveImg, doc.body) ?? '',
      })
      commitDomMutation(doc)
    }
    if (widthClass) {
      runWithUtilityClasses([widthClass], `图片宽度 ${widthClass.replace('img-w', '')}%`, apply)
    } else {
      apply()
    }
  }

  const handleSaveImageCaption = (event: React.FormEvent) => {
    event.preventDefault()
    if (context?.kind !== 'image') return
    const snapshot = context
    const draft = captionDraft
    const apply = () => {
      const doc = frame.current?.contentDocument
      if (!doc?.body) return
      const liveImg = resolveLiveImage(doc, snapshot.el, snapshot.src)
      if (!liveImg) return
      const nextCaption = draft.trim() || snapshot.alt || '图注'
      if (setImageCaption(doc, liveImg, doc.body, nextCaption)) {
        liveImg.setAttribute('data-booksmith-selected', 'true')
        setContext({ ...snapshot, el: liveImg, hasFigure: true, caption: nextCaption })
        setCaptionDraft(nextCaption)
        setCaptionPopoverOpen(false)
        commitDomMutation(doc)
      }
    }
    runWithUtilityClasses(['figure-block'], '添加图片图注', apply)
  }

  const handleRemoveImageCaption = () => {
    const doc = frame.current?.contentDocument
    if (!doc?.body || context?.kind !== 'image') return
    if (setImageCaption(doc, context.el, doc.body, null)) {
      setContext({ ...context, hasFigure: false, caption: '' })
      setCaptionDraft('')
      setCaptionPopoverOpen(false)
      commitDomMutation(doc)
    }
  }

  const handleUpdateImageAlt = (event: React.FormEvent) => {
    event.preventDefault()
    const doc = frame.current?.contentDocument
    if (!doc?.body || context?.kind !== 'image') return
    const img = context.el
    const nextAlt = imageAltDraft.trim()
    img.removeAttribute('data-booksmith-no-alt')
    if (img.hasAttribute('data-missing')) {
      img.setAttribute('data-booksmith-orig-alt', nextAlt)
      img.setAttribute('alt', `${nextAlt}（缺失图片：${context.src}）`)
    } else {
      img.setAttribute('alt', nextAlt)
    }
    setContext({ ...context, alt: nextAlt })
    commitDomMutation(doc)
  }

  const handleDeleteImage = () => {
    const doc = frame.current?.contentDocument
    if (!doc?.body || context?.kind !== 'image') return
    const figure = findFigureAncestor(context.el, doc.body)
    if (figure) figure.remove()
    else context.el.remove()
    setContext(null)
    commitDomMutation(doc)
  }

  const getCurrentSerializedXhtml = (): string => {
    const doc = frame.current?.contentDocument
    const session = liveSession.current
    if (hasPendingEdit.current && doc?.body) {
      return replaceBodyInXhtml(session.xhtml, serializeEditableBody(doc.body, session.xhtml, session.islands))
    }
    return session.xhtml
  }

  const applyFullXhtmlMutation = (nextXhtml: string) => {
    clearTimers()
    hasPendingEdit.current = false
    const doc = frame.current?.contentDocument
    const cur = latest.current
    if (!doc?.body || !isDocReady()) {
      liveSession.current = { ...liveSession.current, xhtml: nextXhtml }
      lastSyncedXhtml.current = nextXhtml
      onChangeRef.current(nextXhtml)
      return
    }
    const prevHtml = doc.body.innerHTML
    const prevStack = undoStack.current.slice(0, undoIndex.current + 1)
    loadDocumentIntoFrame(cur.path, nextXhtml, cur.archive, cur.pkg, cur.externalVersion, cur.resolveAsset)
    const nextHtml = doc.body.innerHTML
    if (prevStack.length > 0 && prevHtml !== nextHtml) {
      const merged = [...prevStack, nextHtml]
      if (merged.length > MAX_UNDO_HISTORY) merged.shift()
      undoStack.current = merged
      undoIndex.current = merged.length - 1
      updateUndoFlags()
    }
    onChangeRef.current(nextXhtml)
  }

  const submitInsertFootnote = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = footnoteInsertBody.trim()
    if (!trimmed) {
      setFootnoteInsertError('请输入脚注正文内容')
      return
    }
    const doc = frame.current?.contentDocument
    if (!doc?.body) return

    let range: Range | null = null
    const sel = restoreRange(doc)
    if (sel && sel.rangeCount > 0 && doc.body.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      range = sel.getRangeAt(0).cloneRange()
      range.collapse(false)
    } else {
      const fallbackBlocks = Array.from(doc.body.children).filter(
        (el) => !(el.tagName.toLowerCase() === 'section' && (el.classList.contains('footnotes') || el.getAttribute('epub:type')?.includes('footnotes'))),
      )
      const targetBlock = fallbackBlocks[fallbackBlocks.length - 1] ?? doc.body
      range = doc.createRange()
      range.selectNodeContents(targetBlock)
      range.collapse(false)
    }

    const insideFootnoteSection = findAncestor(
      range.startContainer,
      doc.body,
      (el) =>
        el.getAttribute('epub:type')?.includes('footnotes') ||
        el.getAttribute('epub:type')?.includes('footnote') ||
        el.classList.contains('footnotes') ||
        el.classList.contains('footnote'),
    )
    if (insideFootnoteSection) {
      setFootnoteInsertError('不能在脚注区内部嵌套插入脚注，请先将光标移回正文')
      return
    }

    const island = findIslandAncestor(range.startContainer, doc.body)
    if (island) {
      range.setStartAfter(island)
      range.collapse(true)
    }

    const existingRef = findAncestor(
      range.startContainer,
      doc.body,
      (el) => el.tagName.toLowerCase() === 'sup' || el.tagName.toLowerCase() === 'a',
    )
    if (existingRef) {
      range.setStartAfter(existingRef)
      range.collapse(true)
    }

    // Inline void sentinel shares `@booksmith/core`'s exact EPUB 3 footnote engine across Code and WYSIWYG.
    // See ADR 2026-12-04-epub3-footnote-workflow.
    const sentinelClass = 'booksmith-footnote-sentinel'
    const sentinel = doc.createElement('br')
    sentinel.setAttribute('class', sentinelClass)
    range.insertNode(sentinel)

    const session = liveSession.current
    const serializedBody = serializeEditableBody(doc.body, session.xhtml, session.islands)
    const withSentinel = replaceBodyInXhtml(session.xhtml, serializedBody)
    sentinel.remove()

    const sentinelTag = `<br class="${sentinelClass}" />`
    const offset = withSentinel.indexOf(sentinelTag)
    if (offset < 0) {
      setFootnoteInsertError('未能定位插入位置，请点击正文段落后重试')
      return
    }
    const cleanXhtml = withSentinel.slice(0, offset) + withSentinel.slice(offset + sentinelTag.length)

    try {
      const result = insertFootnoteAtOffset(cleanXhtml, {
        offset,
        bodyText: trimmed,
        style: footnoteInsertStyle,
      })
      setFootnoteInsertBody('')
      setFootnoteInsertError(null)
      setPopover(null)
      applyFullXhtmlMutation(result.xhtml)
    } catch (error) {
      setFootnoteInsertError(error instanceof Error ? error.message : '插入脚注失败')
    }
  }

  const handleSaveFootnoteBody = (event: React.FormEvent) => {
    event.preventDefault()
    if (context?.kind !== 'footnote' || !context.editableInChapter) return
    const nextBody = footnoteEditDraft.trim()
    if (!nextBody) return
    const currentXhtml = getCurrentSerializedXhtml()
    const res = updateFootnoteBody(currentXhtml, context.defId, nextBody)
    if (!res.updated) return

    const prevRefId = context.refId
    const prevDefId = context.defId
    const prevHref = context.href
    const prevLabel = context.label
    applyFullXhtmlMutation(res.xhtml)

    // Re-select the updated noteref so the user sees immediate confirmation in the context bar.
    const doc = frame.current?.contentDocument
    if (doc?.body) {
      const liveAnchor =
        (prevRefId ? doc.getElementById(prevRefId) : null) ??
        Array.from(doc.body.querySelectorAll('a')).find((a) => a.getAttribute('href') === prevHref) ??
        null
      if (liveAnchor) {
        liveAnchor.setAttribute('data-booksmith-selected', 'true')
        setFootnoteEditDraft(nextBody)
        setContext({
          kind: 'footnote',
          refId: prevRefId,
          defId: prevDefId,
          href: prevHref,
          label: prevLabel,
          bodyText: nextBody,
          editableInChapter: true,
          el: liveAnchor,
        })
      }
    }
  }

  const handleJumpToFootnoteDef = () => {
    if (context?.kind !== 'footnote') return
    const doc = frame.current?.contentDocument
    const win = frame.current?.contentWindow
    if (!doc || !win) return
    scrollWysiwygToFragment(doc, win, context.defId)
  }

  const handleRemoveFootnote = () => {
    if (context?.kind !== 'footnote') return
    const currentXhtml = getCurrentSerializedXhtml()
    const res = removeFootnoteReference(
      currentXhtml,
      {
        refId: context.refId ?? undefined,
        defId: context.defId,
      },
      {
        deleteDefinition: context.editableInChapter && footnoteRemoveAlsoDef,
      },
    )
    setFootnoteRemoveOpen(false)
    setFootnoteRemoveAlsoDef(false)
    if (res.removedRef) {
      applyFullXhtmlMutation(res.xhtml)
    }
  }

  if (xmlError) {
    return (
      <div className="wysiwyg-error-stage">
        <div className="banner banner-error wysiwyg-error-banner" role="alert">
          <AlertCircle size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="wysiwyg-error-text">{xmlError}</span>
          <Button variant="secondary" size="sm" onClick={onSwitchToCode}>
            切回代码修复
          </Button>
        </div>
      </div>
    )
  }

  const resolvedTarget =
    context?.kind === 'link' || context?.kind === 'footnote' ? resolveInBookLink(path, context.href) : null
  const activeAlign = ALIGN_CLASSES.find((cls) => toolbar.classes.includes(cls)) ?? null
  const activeIndent = INDENT_CLASSES.find((cls) => toolbar.classes.includes(cls)) ?? null
  const hasMoreInlineActive =
    toolbar.code || toolbar.sup || toolbar.sub || toolbar.del || toolbar.mark
  const currentCharGroup =
    SPECIAL_CHAR_GROUPS.find((g) => g.id === activeCharGroup) ?? SPECIAL_CHAR_GROUPS[0]!

  return (
    <div className="wysiwyg-pane" data-path={path}>
      <div className="wysiwyg-toolbar" role="toolbar" aria-label="可视化格式工具栏">
        <select
          className="wysiwyg-block-select"
          aria-label="段落格式"
          title={`段落格式（${formatShortcut('Mod+Alt+0')} 正文 / ${formatShortcut('Mod+Alt+1')}–4 标题 1–4）`}
          value={toolbar.block}
          onChange={(event) => {
            const val = event.target.value
            if (val !== 'other') applyBlock(val as BlockTag)
          }}
        >
          <option value="p">正文</option>
          <option value="h1">标题 1</option>
          <option value="h2">标题 2</option>
          <option value="h3">标题 3</option>
          <option value="h4">标题 4</option>
          <option value="blockquote">引用</option>
          <option value="pre">代码块</option>
          {toolbar.block === 'other' ? <option value="other">特殊块</option> : null}
        </select>

        <span className="wysiwyg-sep" aria-hidden="true" />

        <button
          type="button"
          className={`wysiwyg-tool${toolbar.strong ? ' on' : ''}`}
          aria-pressed={toolbar.strong}
          aria-label="加粗"
          title={`加粗 (${formatShortcut('Mod+B')})`}
          onClick={() => applyInline('strong')}
        >
          <Bold size={14} strokeWidth={1.85} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`wysiwyg-tool${toolbar.em ? ' on' : ''}`}
          aria-pressed={toolbar.em}
          aria-label="斜体"
          title={`斜体 (${formatShortcut('Mod+I')})`}
          onClick={() => applyInline('em')}
        >
          <Italic size={14} strokeWidth={1.85} aria-hidden="true" />
        </button>

        <Popover.Root
          open={toolMenu === 'more-inline'}
          onOpenChange={(open) => {
            setToolMenu(open ? 'more-inline' : null)
            if (open) setRubyDraft('')
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`wysiwyg-tool${toolMenu === 'more-inline' || hasMoreInlineActive ? ' on' : ''}`}
              aria-label="更多行内格式"
              title="行内代码 / 上标 / 下标 / 删除线 / 高亮 / 注音 / 清除格式"
            >
              <MoreHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="code-popover" sideOffset={6} collisionPadding={12} align="start">
              <div className="popover-action-row">
                <button
                  type="button"
                  className={`popover-chip-btn${toolbar.code ? ' on' : ''}`}
                  aria-pressed={toolbar.code}
                  aria-label="行内代码"
                  onClick={() => {
                    applyInline('code')
                    setToolMenu(null)
                  }}
                >
                  <Code size={13} aria-hidden="true" />
                  <span>代码</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${toolbar.sup ? ' on' : ''}`}
                  aria-pressed={toolbar.sup}
                  aria-label="上标"
                  onClick={() => {
                    applyInline('sup')
                    setToolMenu(null)
                  }}
                >
                  <Superscript size={13} aria-hidden="true" />
                  <span>上标</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${toolbar.sub ? ' on' : ''}`}
                  aria-pressed={toolbar.sub}
                  aria-label="下标"
                  onClick={() => {
                    applyInline('sub')
                    setToolMenu(null)
                  }}
                >
                  <Subscript size={13} aria-hidden="true" />
                  <span>下标</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${toolbar.del ? ' on' : ''}`}
                  aria-pressed={toolbar.del}
                  aria-label="删除线"
                  onClick={() => {
                    applyInline('del')
                    setToolMenu(null)
                  }}
                >
                  <Strikethrough size={13} aria-hidden="true" />
                  <span>删除线</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${toolbar.mark ? ' on' : ''}`}
                  aria-pressed={toolbar.mark}
                  aria-label="高亮"
                  onClick={() => {
                    applyInline('mark')
                    setToolMenu(null)
                  }}
                >
                  <Highlighter size={13} aria-hidden="true" />
                  <span>高亮</span>
                </button>
                <button
                  type="button"
                  className="popover-chip-btn"
                  aria-label="清除行内格式"
                  onClick={() => {
                    handleClearFormatting()
                    setToolMenu(null)
                  }}
                >
                  <RemoveFormatting size={13} aria-hidden="true" />
                  <span>清除格式</span>
                </button>
              </div>
              <form
                className="popover-inline-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (applyRuby(rubyDraft)) setToolMenu(null)
                }}
              >
                <input
                  type="text"
                  placeholder="拼音 / 假名注音 <ruby>"
                  aria-label="注音文本"
                  value={rubyDraft}
                  onChange={(event) => setRubyDraft(event.target.value)}
                />
                <Button variant="secondary" size="sm" type="submit" disabled={!rubyDraft.trim()}>
                  注音
                </Button>
              </form>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <span className="wysiwyg-sep" aria-hidden="true" />

        <button
          type="button"
          className={`wysiwyg-tool${toolbar.list === 'ul' ? ' on' : ''}`}
          aria-pressed={toolbar.list === 'ul'}
          aria-label="无序列表"
          title={`无序列表 (${formatShortcut('Mod+Shift+8')})`}
          onClick={() => applyList('ul')}
        >
          <List size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`wysiwyg-tool${toolbar.list === 'ol' ? ' on' : ''}`}
          aria-pressed={toolbar.list === 'ol'}
          aria-label="有序列表"
          title={`有序列表 (${formatShortcut('Mod+Shift+7')})`}
          onClick={() => applyList('ol')}
        >
          <ListOrdered size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>

        <Popover.Root
          open={toolMenu === 'align'}
          onOpenChange={(open) => setToolMenu(open ? 'align' : null)}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`wysiwyg-tool${toolMenu === 'align' || activeAlign || activeIndent ? ' on' : ''}`}
              aria-label="对齐与缩进"
              title="段落对齐与首行/悬挂缩进"
            >
              {activeAlign === 'align-center' ? (
                <AlignCenter size={14} strokeWidth={1.8} aria-hidden="true" />
              ) : activeAlign === 'align-right' ? (
                <AlignRight size={14} strokeWidth={1.8} aria-hidden="true" />
              ) : activeAlign === 'align-justify' ? (
                <AlignJustify size={14} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <AlignLeft size={14} strokeWidth={1.8} aria-hidden="true" />
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="code-popover" sideOffset={6} collisionPadding={12} align="start">
              <div className="popover-section-label">段落对齐</div>
              <div className="popover-action-row">
                <button
                  type="button"
                  className={`popover-chip-btn${activeAlign === 'align-left' ? ' on' : ''}`}
                  aria-label="左对齐"
                  title={formatShortcut('Mod+Shift+L')}
                  onClick={() => {
                    applyAlign('align-left')
                    setToolMenu(null)
                  }}
                >
                  <AlignLeft size={13} aria-hidden="true" />
                  <span>左对齐</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${activeAlign === 'align-center' ? ' on' : ''}`}
                  aria-label="居中对齐"
                  title={formatShortcut('Mod+Shift+E')}
                  onClick={() => {
                    applyAlign('align-center')
                    setToolMenu(null)
                  }}
                >
                  <AlignCenter size={13} aria-hidden="true" />
                  <span>居中</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${activeAlign === 'align-right' ? ' on' : ''}`}
                  aria-label="右对齐"
                  title={formatShortcut('Mod+Shift+R')}
                  onClick={() => {
                    applyAlign('align-right')
                    setToolMenu(null)
                  }}
                >
                  <AlignRight size={13} aria-hidden="true" />
                  <span>右对齐</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${activeAlign === 'align-justify' ? ' on' : ''}`}
                  aria-label="两端对齐"
                  title={formatShortcut('Mod+Shift+J')}
                  onClick={() => {
                    applyAlign('align-justify')
                    setToolMenu(null)
                  }}
                >
                  <AlignJustify size={13} aria-hidden="true" />
                  <span>两端</span>
                </button>
              </div>
              <div className="popover-section-label">缩进控制</div>
              <div className="popover-action-row">
                <button
                  type="button"
                  className={`popover-chip-btn${activeIndent === 'noindent' ? ' on' : ''}`}
                  aria-label="取消首行缩进"
                  onClick={() => {
                    applyIndent('noindent')
                    setToolMenu(null)
                  }}
                >
                  <Pilcrow size={13} aria-hidden="true" />
                  <span>取消首行缩进</span>
                </button>
                <button
                  type="button"
                  className={`popover-chip-btn${activeIndent === 'hanging-indent' ? ' on' : ''}`}
                  aria-label="悬挂缩进"
                  onClick={() => {
                    applyIndent('hanging-indent')
                    setToolMenu(null)
                  }}
                >
                  <Pilcrow size={13} aria-hidden="true" />
                  <span>悬挂缩进</span>
                </button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <Popover.Root
          open={toolMenu === 'classes'}
          onOpenChange={(open) => {
            setToolMenu(open ? 'classes' : null)
            if (open) setCustomClassDraft('')
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`wysiwyg-tool${toolMenu === 'classes' || toolbar.classes.length > 0 ? ' on' : ''}`}
              aria-label="样式类"
              title="为当前段落挂载或移除 CSS class"
            >
              <Tag size={13} strokeWidth={1.8} aria-hidden="true" />
              {toolbar.classes.length > 0 ? (
                <span className="wysiwyg-tool-badge">{toolbar.classes.length}</span>
              ) : null}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="code-popover class-picker-popover" sideOffset={6} collisionPadding={12} align="start">
              <div className="popover-section-label">当前块已挂载 class</div>
              {toolbar.classes.length === 0 ? (
                <p className="class-picker-empty">未挂载自定义类</p>
              ) : (
                <div className="class-chip-list">
                  {toolbar.classes.map((cls) => (
                    <button
                      key={cls}
                      type="button"
                      className="class-active-chip"
                      title={`点击移除 .${cls}`}
                      onClick={() => applyToggleClass(cls)}
                    >
                      <span>.{cls}</span>
                      <X size={11} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}

              <form
                className="popover-inline-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const clean = customClassDraft.trim().replace(/^\./, '')
                  if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(clean)) {
                    applyToggleClass(clean)
                    setCustomClassDraft('')
                  }
                }}
              >
                <input
                  type="text"
                  placeholder="输入自定义类名，如 epigraph"
                  aria-label="自定义 CSS 类名"
                  value={customClassDraft}
                  onChange={(event) => setCustomClassDraft(event.target.value)}
                />
                <Button variant="secondary" size="sm" type="submit" disabled={!customClassDraft.trim()}>
                  添加
                </Button>
              </form>

              {linkedClasses.length > 0 ? (
                <>
                  <div className="popover-section-label">已关联样式表</div>
                  <div className="class-option-list">
                    {linkedClasses.map((item) => {
                      const active = toolbar.classes.includes(item.className)
                      return (
                        <button
                          key={`${item.sourcePath ?? ''}-${item.className}`}
                          type="button"
                          className={`class-option-row${active ? ' on' : ''}`}
                          onClick={() => applyToggleClass(item.className)}
                        >
                          <span className="class-option-name">.{item.className}</span>
                          {item.summary ? <span className="class-option-summary">{item.summary}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : (
                <p className="class-picker-empty">当前章节关联的 CSS 暂无类选择器。</p>
              )}

              {unlinkedClasses.length > 0 ? (
                <>
                  <div className="popover-section-label">书内其他样式表（未关联）</div>
                  <div className="class-option-list class-option-list-muted">
                    {unlinkedClasses.slice(0, 12).map((item) => {
                      const active = toolbar.classes.includes(item.className)
                      return (
                        <button
                          key={`${item.sourcePath ?? ''}-${item.className}`}
                          type="button"
                          className={`class-option-row${active ? ' on' : ''}`}
                          onClick={() => applyToggleClass(item.className)}
                        >
                          <span className="class-option-name">.{item.className}</span>
                          {item.summary ? <span className="class-option-summary">{item.summary}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : null}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <span className="wysiwyg-sep" aria-hidden="true" />

        <button
          type="button"
          className={`wysiwyg-tool${popover === 'link' ? ' on' : ''}`}
          aria-pressed={popover === 'link'}
          aria-label="插入或编辑链接"
          title="插入或编辑链接"
          onClick={openLinkPopover}
        >
          <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`wysiwyg-tool${popover === 'image' ? ' on' : ''}`}
          aria-pressed={popover === 'image'}
          aria-label="插入书内图片"
          title="插入书内图片或带图注插图"
          onClick={() => {
            setInsertWithCaption(false)
            setInsertCaptionDraft('')
            setInsertWidthClass('')
            setPopover((cur) => (cur === 'image' ? null : 'image'))
          }}
        >
          <ImagePlus size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <Popover.Root
          open={toolMenu === 'insert'}
          onOpenChange={(open) => setToolMenu(open ? 'insert' : null)}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`wysiwyg-tool${toolMenu === 'insert' ? ' on' : ''}`}
              aria-label="插入排版元素"
              title="分隔线 / 场景分节 / 强制分页 / 特殊字符"
            >
              <Plus size={14} strokeWidth={1.85} aria-hidden="true" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="code-popover code-chars-popover" sideOffset={6} collisionPadding={12} align="start">
              <div className="popover-section-label">注释与分隔</div>
              <div className="popover-action-row">
                <button
                  type="button"
                  className="popover-chip-btn"
                  aria-label="插入脚注"
                  onClick={openFootnotePopover}
                >
                  <Asterisk size={13} aria-hidden="true" />
                  <span>插入脚注</span>
                </button>
                {onOpenRenumberFootnotes ? (
                  <button
                    type="button"
                    className="popover-chip-btn"
                    aria-label="重排脚注编号"
                    onClick={() => {
                      setToolMenu(null)
                      onOpenRenumberFootnotes()
                    }}
                  >
                    <span>重排脚注编号…</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="popover-chip-btn"
                  aria-label="插入分隔线"
                  onClick={() => {
                    handleInsertHr()
                    setToolMenu(null)
                  }}
                >
                  <Minus size={13} aria-hidden="true" />
                  <span>分隔线</span>
                </button>
                <button
                  type="button"
                  className="popover-chip-btn"
                  aria-label="插入场景分节符"
                  onClick={() => {
                    handleInsertSceneBreak()
                    setToolMenu(null)
                  }}
                >
                  <span>场景分节 * * *</span>
                </button>
                <button
                  type="button"
                  className="popover-chip-btn"
                  aria-label="插入强制分页"
                  onClick={() => {
                    handleInsertPageBreak()
                    setToolMenu(null)
                  }}
                >
                  <span>强制分页</span>
                </button>
              </div>
              <div className="popover-section-label">
                <Omega size={12} aria-hidden="true" /> 常用排版字符
              </div>
              <div className="code-chars-tabs" role="tablist" aria-label="特殊字符分组">
                {SPECIAL_CHAR_GROUPS.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    role="tab"
                    aria-selected={currentCharGroup.id === group.id}
                    className={`code-chars-tab${currentCharGroup.id === group.id ? ' on' : ''}`}
                    onClick={() => setActiveCharGroup(group.id)}
                  >
                    {group.label}
                  </button>
                ))}
              </div>
              <div className="code-chars-grid" role="tabpanel" aria-label={currentCharGroup.label}>
                {currentCharGroup.items.map((item) => (
                  <button
                    key={`${currentCharGroup.id}-${item.label}`}
                    type="button"
                    className="code-char-btn"
                    title={item.label}
                    aria-label={`插入 ${item.label}`}
                    onClick={() => {
                      handleInsertSpecialChar(item.char)
                      setToolMenu(null)
                    }}
                  >
                    {item.display ?? item.char}
                  </button>
                ))}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        {onSplitAtCursor ? (
          <>
            <span className="wysiwyg-sep" aria-hidden="true" />
            <button
              type="button"
              className="wysiwyg-tool"
              aria-label="在光标处拆分章节"
              title={`在光标处拆分章节 (${formatShortcut('Mod+Enter')})`}
              onClick={handleSplitAtCursor}
            >
              <Scissors size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="wysiwyg-tool"
              aria-label="插入拆分标记"
              title={`插入拆分标记 (${formatShortcut('Mod+Shift+Enter')})`}
              onClick={handleInsertSplitMarker}
            >
              <SeparatorHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        ) : null}

        <span className="wysiwyg-sep" aria-hidden="true" />

        <button
          type="button"
          className="wysiwyg-tool"
          disabled={!canUndo}
          aria-label="撤销"
          title={`撤销 (${formatShortcut('Mod+Z')})`}
          onClick={undo}
        >
          <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wysiwyg-tool"
          disabled={!canRedo}
          aria-label="重做"
          title={`重做 (${formatShortcut('Mod+Shift+Z')})`}
          onClick={redo}
        >
          <Redo2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      {popover === 'footnote' ? (
        <form className="wysiwyg-popover wysiwyg-footnote-popover" onSubmit={submitInsertFootnote}>
          <label className="wysiwyg-popover-field">
            <span>脚注正文</span>
            <input
              autoFocus
              type="text"
              placeholder="输入注释说明，将在文末自动生成回跳"
              aria-invalid={footnoteInsertError ? 'true' : undefined}
              value={footnoteInsertBody}
              onChange={(event) => {
                setFootnoteInsertBody(event.target.value)
                setFootnoteInsertError(null)
              }}
            />
          </label>
          <label className="wysiwyg-popover-field wysiwyg-footnote-style-field">
            <span>编号风格</span>
            <select
              aria-label="脚注编号风格"
              value={footnoteInsertStyle}
              onChange={(event) => setFootnoteInsertStyle(event.target.value as FootnoteNumberStyle)}
            >
              {FOOTNOTE_NUMBER_STYLES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.example} {item.label}
                </option>
              ))}
            </select>
          </label>
          <div className="wysiwyg-popover-actions">
            {onOpenRenumberFootnotes ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => {
                  setPopover(null)
                  onOpenRenumberFootnotes()
                }}
              >
                重排编号…
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" type="button" onClick={() => setPopover(null)}>
              取消
            </Button>
            <Button variant="primary" size="sm" type="submit">
              插入脚注
            </Button>
          </div>
          {footnoteInsertError ? <p className="wysiwyg-popover-error">{footnoteInsertError}</p> : null}
        </form>
      ) : null}

      {popover === 'link' ? (
        <form className="wysiwyg-popover" onSubmit={submitLink}>
          <label className="wysiwyg-popover-field">
            <span>链接地址</span>
            <input
              autoFocus
              type="text"
              placeholder="例如 ch004.xhtml#sec1 或 https://..."
              aria-invalid={linkError ? 'true' : undefined}
              value={linkDraft}
              onChange={(event) => {
                setLinkDraft(event.target.value)
                setLinkError(null)
              }}
            />
          </label>
          <div className="wysiwyg-popover-actions">
            {context?.kind === 'link' ? (
              <Button variant="ghost" size="sm" type="button" onClick={handleUnlink}>
                <Unlink size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>移除链接</span>
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" type="button" onClick={() => setPopover(null)}>
              取消
            </Button>
            <Button variant="primary" size="sm" type="submit">
              应用
            </Button>
          </div>
          {linkError ? <p className="wysiwyg-popover-error">{linkError}</p> : null}
        </form>
      ) : null}

      {popover === 'image' || popover === 'replace-image' ? (
        <div className="wysiwyg-popover wysiwyg-image-popover">
          {bookImages.length === 0 ? (
            <p className="wysiwyg-popover-note">
              这本书还没有图片资源，请先点击顶部「加资源」导入图片。
            </p>
          ) : (
            <>
              {popover === 'replace-image' ? (
                <p className="wysiwyg-popover-note">点击一张书内图片替换当前选中图片：</p>
              ) : (
                <>
                  <label className="wysiwyg-popover-field">
                    <span>替代文本（alt）</span>
                    <input
                      type="text"
                      placeholder="留空则使用文件名"
                      value={insertAltDraft}
                      onChange={(event) => setInsertAltDraft(event.target.value)}
                    />
                  </label>
                  <div className="image-popover-options">
                    <label className="image-caption-toggle">
                      <input
                        type="checkbox"
                        checked={insertWithCaption}
                        onChange={(event) => setInsertWithCaption(event.target.checked)}
                      />
                      <span>带图注 &lt;figure&gt;</span>
                    </label>
                    <select
                      aria-label="图片宽度预设"
                      value={insertWidthClass}
                      onChange={(event) => setInsertWidthClass(event.target.value as ImageWidthClass | '')}
                    >
                      <option value="">原始宽度</option>
                      <option value="img-w100">通栏 100%</option>
                      <option value="img-w80">居中 80%</option>
                      <option value="img-w60">居中 60%</option>
                      <option value="img-w40">居中 40%</option>
                    </select>
                  </div>
                  {insertWithCaption ? (
                    <label className="wysiwyg-popover-field">
                      <span>图注文字（figcaption）</span>
                      <input
                        type="text"
                        placeholder="例如 图 1-1 示意图"
                        value={insertCaptionDraft}
                        onChange={(event) => setInsertCaptionDraft(event.target.value)}
                      />
                    </label>
                  ) : null}
                </>
              )}
              <div className="wysiwyg-image-grid">
                {bookImages.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className="wysiwyg-image-option"
                    title={item.relativeHref}
                    onClick={() => handleInsertImage(item.path, item.relativeHref)}
                  >
                    <img src={imageThumbnails.urls.get(item.path)} alt="" />
                    <span className="wysiwyg-image-name">{basename(item.path)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="wysiwyg-popover-actions">
            <Button variant="ghost" size="sm" type="button" onClick={() => setPopover(null)}>
              关闭
            </Button>
          </div>
        </div>
      ) : null}

      {context && !popover ? (
        <div className="wysiwyg-context-bar" role="region" aria-label="当前选中元素">
          {context.kind === 'island' ? (
            <>
              <Code2 size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className="wysiwyg-context-label">
                只读保护节点 &lt;{context.tag}&gt;，为防止破坏公式或结构标签，请切到代码模式修改
              </span>
              <Button variant="secondary" size="sm" onClick={onSwitchToCode}>
                切到代码
              </Button>
            </>
          ) : context.kind === 'footnote' ? (
            <form className="wysiwyg-context-footnote" onSubmit={handleSaveFootnoteBody}>
              <Asterisk size={13} strokeWidth={1.9} aria-hidden="true" />
              <span className="wysiwyg-context-badge">脚注 {context.label}</span>
              {context.editableInChapter ? (
                <>
                  <input
                    type="text"
                    aria-label="脚注正文内容"
                    placeholder="输入脚注正文…"
                    value={footnoteEditDraft}
                    onChange={(event) => setFootnoteEditDraft(event.target.value)}
                  />
                  <Button variant="secondary" size="sm" type="submit" disabled={!footnoteEditDraft.trim()}>
                    保存注释
                  </Button>
                  <Button variant="ghost" size="sm" type="button" onClick={handleJumpToFootnoteDef}>
                    <ArrowDownToLine size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>跳到文末</span>
                  </Button>
                </>
              ) : (
                <>
                  <span className="wysiwyg-context-label wysiwyg-context-mono" title={context.href}>
                    跨章/外部注释 · {context.href}
                  </span>
                  {resolvedTarget && onNavigateLink ? (
                    <Button variant="secondary" size="sm" type="button" onClick={() => onNavigateLink(resolvedTarget)}>
                      <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>打开目标</span>
                    </Button>
                  ) : null}
                </>
              )}
              <Popover.Root
                open={footnoteRemoveOpen}
                onOpenChange={(open) => {
                  setFootnoteRemoveOpen(open)
                  if (open) setFootnoteRemoveAlsoDef(false)
                }}
              >
                <Popover.Trigger asChild>
                  <Button variant="ghost" className="btn-danger-ghost" size="sm" type="button">
                    <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>移除引用</span>
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className="code-popover footnote-remove-popover" sideOffset={6} collisionPadding={12} align="end">
                    <div className="code-popover-form">
                      <p className="code-popover-note">
                        将移除正文中的脚注上标引用 {context.label}，默认保留文末注释正文以免误删。
                      </p>
                      {context.editableInChapter ? (
                        <label className="image-caption-toggle">
                          <input
                            type="checkbox"
                            checked={footnoteRemoveAlsoDef}
                            onChange={(event) => setFootnoteRemoveAlsoDef(event.target.checked)}
                          />
                          <span>同时删除对应脚注正文</span>
                        </label>
                      ) : null}
                      <div className="code-popover-actions">
                        <Button variant="ghost" size="sm" type="button" onClick={() => setFootnoteRemoveOpen(false)}>
                          取消
                        </Button>
                        <Button variant="danger" size="sm" type="button" onClick={handleRemoveFootnote}>
                          确认移除
                        </Button>
                      </div>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </form>
          ) : context.kind === 'link' ? (
            <>
              <Link2 size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className="wysiwyg-context-label wysiwyg-context-mono" title={context.href}>
                {context.href || '（空链接）'}
              </span>
              <Button variant="secondary" size="sm" onClick={openLinkPopover}>
                编辑链接
              </Button>
              {resolvedTarget && onNavigateLink ? (
                <Button variant="ghost" size="sm" onClick={() => onNavigateLink(resolvedTarget)}>
                  <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>打开目标</span>
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={handleUnlink}>
                <Unlink size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>移除链接</span>
              </Button>
            </>
          ) : (
            <form className="wysiwyg-context-image" onSubmit={handleUpdateImageAlt}>
              <span className="wysiwyg-context-label wysiwyg-context-mono" title={context.src}>
                {context.src}
              </span>
              {context.metaLabel ? (
                <span className="wysiwyg-image-meta">{context.metaLabel}</span>
              ) : null}
              <div className="wysiwyg-width-pills" role="group" aria-label="图片宽度预设">
                <button
                  type="button"
                  className={`wysiwyg-width-pill${context.widthClass === null ? ' on' : ''}`}
                  onClick={() => handleSetImageWidth(null)}
                >
                  原始
                </button>
                {IMAGE_WIDTH_CLASSES.map((cls) => (
                  <button
                    key={cls}
                    type="button"
                    className={`wysiwyg-width-pill${context.widthClass === cls ? ' on' : ''}`}
                    onClick={() => handleSetImageWidth(cls)}
                  >
                    {cls.replace('img-w', '')}%
                  </button>
                ))}
              </div>
              <Popover.Root open={captionPopoverOpen} onOpenChange={setCaptionPopoverOpen}>
                <Popover.Trigger asChild>
                  <Button variant="ghost" size="sm" type="button">
                    <Captions size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{context.hasFigure ? '编辑图注' : '添加图注'}</span>
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content className="code-popover" sideOffset={6} collisionPadding={12} align="start">
                    <form className="code-popover-form" onSubmit={handleSaveImageCaption}>
                      <label className="panel-field">
                        <span>图注（&lt;figcaption&gt;）</span>
                        <input
                          autoFocus
                          type="text"
                          placeholder="输入图片说明文字"
                          value={captionDraft}
                          onChange={(event) => setCaptionDraft(event.target.value)}
                        />
                      </label>
                      <div className="code-popover-actions">
                        {context.hasFigure ? (
                          <Button variant="ghost" size="sm" type="button" onClick={handleRemoveImageCaption}>
                            移除图注
                          </Button>
                        ) : null}
                        <Button variant="ghost" size="sm" type="button" onClick={() => setCaptionPopoverOpen(false)}>
                          取消
                        </Button>
                        <Button variant="primary" size="sm" type="submit">
                          保存图注
                        </Button>
                      </div>
                    </form>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => setPopover('replace-image')}
              >
                <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>更换图片</span>
              </Button>
              <input
                type="text"
                aria-label="图片替代文本"
                placeholder="图片描述 alt"
                value={imageAltDraft}
                onChange={(event) => setImageAltDraft(event.target.value)}
              />
              <Button variant="secondary" size="sm" type="submit">
                更新说明
              </Button>
              <Button variant="ghost" className="btn-danger-ghost" size="sm" type="button" onClick={handleDeleteImage}>
                <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>删除图片</span>
              </Button>
            </form>
          )}
        </div>
      ) : null}

      <div className="wysiwyg-stage">
        <iframe
          ref={frame}
          className="wysiwyg-frame"
          title="可视化编辑器"
          sandbox="allow-same-origin"
          srcDoc={EMPTY_IFRAME_DOC}
          onLoad={handleFrameLoad}
        />
      </div>
    </div>
  )
}
