export { CORE_VERSION } from './version'
export { InvalidEpubError } from './types'
export type {
  EpubArchive,
  EpubIssue,
  EpubPackage,
  ManifestItem,
  PackageMetadata,
  XmlDocumentParser,
} from './types'
export { unzipArchive, zipArchive, textOf } from './zip'
export { dirname, relativePath, resolvePath, splitFragment } from './path'
export {
  CONTAINER_PATH,
  browserXmlParser,
  openEpub,
  parsePackage,
  readOpfPath,
  unpackEpub,
} from './unpack'
export { hasPageHistory, isTextEntry } from './text'
export { validateStructure } from './validate'
export { lintBook } from './lint'
export { buildSearchPattern, groupMatches, searchBook } from './search'
export { browserXmlCodec } from './xml'
export type { XmlCodec } from './xml'
export {
  addManifestItem,
  DC_NS as OPF_DC_NS,
  readOpfMeta,
  touchOpfModified,
  writeOpfMeta,
  writeOpfMetadata,
} from './opfWrite'
export type { ManifestItemDraft, MetadataDraft, OpfMetaRow } from './opfWrite'
export {
  addSpineDocument,
  insertSpineDocumentsAfter,
  removeManifestEntries,
  removeManifestEntry,
  renameManifestEntries,
  renameManifestEntry,
  reorderSpine,
  setManifestMediaType,
  setSpineToc,
} from './opfEdit'
export {
  collectBrokenReferences,
  collectDocumentIds,
  collectReferences,
  rewriteAnchorReferences,
  rewriteReferences,
} from './references'
export type { AnchorRewriteOptions, BookReference, RewriteReferencesOptions, WholeFileMove } from './references'
export {
  SPLIT_MARKER_CLASS,
  SPLIT_MARKER_HTML,
  countSplitMarkers,
  detectDominantEol,
  extractBodyBounds,
  findSplitMarkerLines,
  nextSplitChapterPath,
  splitChapterAtMarkersInBook,
  splitChapterByHeadingLevelInBook,
  splitChapterInBook,
  splitXhtmlAtMarkers,
  splitXhtmlAtOffset,
  splitXhtmlByHeadingLevel,
} from './chapterSplit'
export type { BodyBounds, SplitChapterResult } from './chapterSplit'
export { duplicateChapterInBook, mergeChaptersInBook } from './chapterMerge'
export type { DuplicateChapterResult, MergeChaptersResult } from './chapterMerge'
export {
  createBlankStylesheet,
  deleteUnusedResourcesInBook,
  findCoverPaths,
  findUnusedResources,
  getLinkedStylesheets,
  listBookStylesheets,
  setChapterStylesheets,
  updateChaptersStylesheets,
} from './stylesheets'
export {
  CSS_PRESETS,
  UTILITY_CLASS_RULES,
  appendFontFaceToStylesheet,
  buildFontFaceRule,
  defaultFontFamilyName,
  ensureUtilityClasses,
  extractCssClasses,
  getCssPreset,
  isCssPresetId,
  listBookFontPaths,
} from './cssStyles'
export type {
  CssClassInfo,
  CssPresetDefinition,
  CssPresetId,
  FontFaceOptions,
  UtilityClassKey,
  UtilityClassSpec,
} from './cssStyles'
export {
  computeBatchSpineMove,
  deleteFilesInBook,
  getBatchSpineMoveCapability,
  inspectBatchDelete,
  isProtectedArchivePath,
  planBatchRename,
  renameFilesInBook,
} from './batchFiles'
export type {
  BatchDeleteInspection,
  BatchDeleteReference,
  BatchDeleteReferenceGroup,
  BatchRenameItemStatus,
  BatchRenamePlan,
  BatchRenamePreviewItem,
  BatchRenameRule,
  BatchSpineMoveCapability,
  DeleteFilesInBookResult,
  RenameFilesInBookResult,
} from './batchFiles'
export type {
  CreateStylesheetResult,
  DeleteUnusedResourcesResult,
  UnusedResource,
  UnusedResourceCategory,
  UpdateChaptersStylesheetsOptions,
} from './stylesheets'
export {
  EPUB_OPS_NS,
  FOOTNOTE_NUMBER_STYLES,
  ensureEpubNamespace,
  formatFootnoteLabel,
  insertFootnoteAtOffset,
  isFootnoteNumberStyle,
  removeFootnoteReference,
  renumberBookFootnotes,
  renumberChapterFootnotes,
  scanChapterFootnotes,
  updateFootnoteBody,
} from './footnotes'
export type {
  FootnoteNumberStyle,
  InsertFootnoteOptions,
  InsertFootnoteResult,
  RemoveFootnoteOptions,
  RenumberBookFootnotesResult,
  RenumberChapterResult,
  ScannedFootnote,
} from './footnotes'
export { formatCss, formatXhtml } from './formatCode'
export { createEmptyEpub } from './create'
export type { NewBookOptions } from './create'
export {
  cloneToc,
  compareTocPaths,
  countTocEntries,
  findBrokenAnchors,
  flattenToc,
  getTocEntry,
  indentTocEntries,
  indentTocEntriesWithPaths,
  indentTocEntry,
  insertTocEntry,
  isSameOrDescendantTocPath,
  moveTocEntries,
  moveTocEntriesWithPaths,
  moveTocEntry,
  moveTocSubtree,
  moveTocSubtreeWithPath,
  normalizeTocPaths,
  outdentTocEntries,
  outdentTocEntriesWithPaths,
  outdentTocEntry,
  rebaseTocHrefs,
  removeBrokenTocEntries,
  removeTocEntries,
  removeTocEntry,
  updateTocEntry,
} from './toc'
export type {
  BrokenAnchor,
  TocBatchMutationResult,
  TocEntry,
  TocInsertPosition,
  TocPath,
  TocSingleMutationResult,
} from './toc'
export { initializeBookToc } from './tocInit'
export type { InitializeBookTocResult } from './tocInit'
export {
  generateTocFromHeadings,
  listDocumentAnchors,
  refreshTocLabelsFromHeadings,
  scanBookHeadings,
} from './tocGenerate'
export type {
  DocumentAnchor,
  GeneratedTocCandidate,
  GenerateTocOptions,
  GenerateTocResult,
  RefreshTocLabelsOptions,
  RefreshTocLabelsResult,
  ScanHeadingsOptions,
  ScannedHeading,
} from './tocGenerate'
export {
  computeHeadingSectionMetrics,
  countVisibleXhtmlChars,
  findAnchorSpan,
  findBodySpan,
  findHeadingSpans,
  lastContentLineInSpan,
  offsetToLine,
  trimSectionEndBoundary,
} from './sections'
export type {
  AnchorSourceSpan,
  HeadingSectionMetric,
  HeadingSourceSpan,
} from './sections'
export { readNavToc, writeNavToc } from './nav'
export { readNcxToc, writeNcxToc } from './ncx'
export type { SearchFile, SearchMatch, SearchOptions, SearchResult } from './search'
export {
  AGENT_READ_ONLY_TOOL_NAMES,
  AGENT_TOOL_NAMES,
  AgentWorkspace,
  diffProposalSnapshots,
  isReadOnlyAgentTool,
  probeImageDimensions,
} from './agentTools'
export type {
  AgentProposal,
  AgentProposalDelta,
  AgentProposalFile,
  AgentToolName,
  AgentToolResult,
  AgentWorkspaceOptions,
  AgentWorkspaceOverlay,
} from './agentTools'
