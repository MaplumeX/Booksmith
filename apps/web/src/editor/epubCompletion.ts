import { dirname, resolvePath, type CssClassInfo } from '@booksmith/core'
import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete'

/**
 * EPUB-aware CodeMirror completion source for XHTML `class="..."`, `href="..."`, and `src="..."`.
 * Shares `@booksmith/core`'s CSS class extractor with WYSIWYG and the built-in Agent.
 * See ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */

export interface EpubCompletionData {
  currentPath: string
  linkedClasses: CssClassInfo[]
  unlinkedClasses: CssClassInfo[]
  chapters: Array<{ path: string; relativeHref: string }>
  images: Array<{ path: string; relativeHref: string }>
  anchorsForPath?: (archivePath: string) => string[]
}

const ATTR_PATTERN = /\b(class|href|src)\s*=\s*(?:"([^"]*)|'([^']*))$/i

export function computeEpubCompletions(
  lineBeforeCursor: string,
  pos: number,
  data: EpubCompletionData,
): CompletionResult | null {
  const match = ATTR_PATTERN.exec(lineBeforeCursor)
  if (!match || !match[1]) return null

  const attrName = match[1].toLowerCase()
  const rawValue = match[2] ?? match[3] ?? ''

  if (attrName === 'class') {
    // Only replace the token after the last space so multi-class values stay intact.
    const lastSpace = rawValue.lastIndexOf(' ')
    const tokenStartOffset = lastSpace >= 0 ? lastSpace + 1 : 0
    const from = pos - (rawValue.length - tokenStartOffset)

    const seen = new Set<string>()
    const options: Completion[] = []
    for (const item of data.linkedClasses) {
      if (seen.has(item.className)) continue
      seen.add(item.className)
      options.push({
        label: item.className,
        type: 'class',
        detail: item.summary || undefined,
        info: item.declarations.length > 0 ? item.declarations.join('\n') : undefined,
        boost: 2,
      })
    }
    for (const item of data.unlinkedClasses) {
      if (seen.has(item.className)) continue
      seen.add(item.className)
      options.push({
        label: item.className,
        type: 'class',
        detail: item.summary ? `未关联 · ${item.summary}` : '未关联样式表',
        info: item.declarations.length > 0 ? item.declarations.join('\n') : undefined,
        boost: 0,
      })
    }
    if (options.length === 0) return null
    return { from, options, validFor: /^[A-Za-z0-9_-]*$/ }
  }

  if (attrName === 'src') {
    const from = pos - rawValue.length
    const options: Completion[] = data.images.map((item) => ({
      label: item.relativeHref,
      type: 'text',
      detail: '书内图片',
    }))
    if (options.length === 0) return null
    return { from, options, validFor: /^[^"'\s]*$/ }
  }

  if (attrName === 'href') {
    const hashIndex = rawValue.indexOf('#')
    if (hashIndex >= 0) {
      const filePart = rawValue.slice(0, hashIndex)
      const from = pos - (rawValue.length - hashIndex)
      let targetPath = data.currentPath
      if (filePart) {
        try {
          targetPath = resolvePath(dirname(data.currentPath), filePart)
        } catch {
          return null
        }
      }
      const anchors = data.anchorsForPath?.(targetPath) ?? []
      if (anchors.length === 0) return null
      return {
        from,
        options: anchors.map((id) => ({
          label: `#${id}`,
          type: 'property',
          detail: filePart ? `${filePart} 锚点` : '本章锚点',
        })),
        validFor: /^#[\w:.-]*$/,
      }
    }

    const from = pos - rawValue.length
    const options: Completion[] = []
    for (const ch of data.chapters) {
      options.push({
        label: ch.relativeHref,
        type: 'text',
        detail: '书内章节',
        boost: 2,
      })
    }
    for (const id of data.anchorsForPath?.(data.currentPath) ?? []) {
      options.push({
        label: `#${id}`,
        type: 'property',
        detail: '本章锚点',
        boost: 1,
      })
    }
    if (options.length === 0) return null
    return { from, options, validFor: /^[^"'\s]*$/ }
  }

  return null
}

export function createEpubCompletionSource(getData: () => EpubCompletionData | null): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const data = getData()
    if (!data) return null
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    return computeEpubCompletions(before, context.pos, data)
  }
}
