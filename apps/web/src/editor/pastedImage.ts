import { dirname, relativePath } from '@booksmith/core'

const MIME_TO_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
}

const IMAGE_FILE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i

export function extensionForImageMime(mime: string): string | null {
  const normalized = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  return MIME_TO_EXTENSION[normalized] ?? null
}

export function isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = file.type.trim().toLowerCase()
  if (mime.startsWith('image/')) return true
  return IMAGE_FILE_EXTENSION.test(file.name)
}

/** Extracts pasted or dropped image files from a browser `DataTransfer`. */
export function extractImageFilesFromDataTransfer(data: DataTransfer | null | undefined): File[] {
  if (!data) return []
  const files: File[] = []
  if (data.items && data.items.length > 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file && isImageFile(file)) files.push(file)
    }
  }
  if (files.length === 0 && data.files && data.files.length > 0) {
    for (const file of Array.from(data.files)) {
      if (isImageFile(file)) files.push(file)
    }
  }
  return files
}

/**
 * Returns true when `text/html` alongside clipboard image files carries no readable text
 * (e.g. browser "Copy Image" places `<meta><img src="...">` next to the PNG payload),
 * so intercepting the image file directly preserves offline pixels without losing prose.
 */
export function shouldInterceptHtmlPasteWithFiles(html: string): boolean {
  const trimmed = html.trim()
  if (!trimmed) return true
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '')
  const withoutHead = withoutComments
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<(style|script|title|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(meta|link)\b[^>]*\/?>/gi, '')
  const strippedText = withoutHead
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .trim()
  return strippedText.length === 0
}

/** Extracts the `alt` attribute from an image-only HTML clipboard payload if present. */
export function extractSingleImageAltFromHtml(html: string): string {
  const matches = Array.from(html.matchAll(/<img\b[^>]*>/gi))
  if (matches.length !== 1) return ''
  const tag = matches[0]?.[0] ?? ''
  const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
  return (altMatch?.[1] ?? altMatch?.[2] ?? '').trim()
}

export interface DecodedDataImage {
  bytes: Uint8Array
  mediaType: string
  extension: string
}

/** Decodes an inline `data:image/...` URI (base64 or URL-encoded) into raw bytes and MIME metadata. */
export function decodeDataImageUri(uri: string): DecodedDataImage | null {
  const trimmed = uri.trim()
  const match = /^data:(image\/[a-z0-9.+-]+)((?:;[^,;]*)*),(.*)$/is.exec(trimmed)
  if (!match || !match[1] || match[3] === undefined) return null

  const mediaType = match[1].toLowerCase()
  const params = (match[2] ?? '')
    .split(';')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  const payload = match[3]
  const isBase64 = params.includes('base64')
  const extension = extensionForImageMime(mediaType) ?? 'png'

  try {
    if (isBase64) {
      const compact = payload.replace(/\s+/g, '')
      const binary = atob(compact)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i)
      }
      if (bytes.byteLength === 0) return null
      return { bytes, mediaType, extension }
    }
    const decoded = decodeURIComponent(payload)
    const bytes = new TextEncoder().encode(decoded)
    if (bytes.byteLength === 0) return null
    return { bytes, mediaType, extension }
  } catch {
    return null
  }
}

/** Sanitizes an asset filename for EPUB packaging while ensuring a valid extension and non-empty stem. */
export function sanitizeAssetFileName(rawName: string, mediaType: string, fallbackStem = 'image'): string {
  const trimmed = rawName.trim()
  const dotIndex = trimmed.lastIndexOf('.')
  const rawStem = dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed
  const rawExt = dotIndex > 0 ? trimmed.slice(dotIndex + 1).replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() : ''

  const sanitizedStem = rawStem
    .replace(/[^\w-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
  const fallback = fallbackStem.replace(/[^\w-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '') || 'image'
  const stem = sanitizedStem || fallback
  const ext = rawExt || extensionForImageMime(mediaType) || ''

  return ext ? `${stem}.${ext}` : stem
}

/** Allocates a collision-free archive path under `<opfDir>/media/` and a valid XML manifest id. */
export function buildUniqueAssetTarget(args: {
  opfPath: string
  rawName: string
  mediaType: string
  existingPaths: ReadonlySet<string> | ReadonlyMap<string, unknown>
  fallbackStem?: string
}): { target: string; href: string; id: string } {
  const baseDir = dirname(args.opfPath)
  const mediaDir = baseDir ? `${baseDir}/media` : 'media'
  const safeName = sanitizeAssetFileName(args.rawName, args.mediaType, args.fallbackStem)
  const dotIndex = safeName.lastIndexOf('.')
  const stem = dotIndex > 0 ? safeName.slice(0, dotIndex) : safeName
  const ext = dotIndex > 0 ? safeName.slice(dotIndex) : ''

  let candidate = `${mediaDir}/${safeName}`
  let counter = 2
  while (args.existingPaths.has(candidate)) {
    candidate = `${mediaDir}/${stem}-${counter}${ext}`
    counter += 1
  }

  const href = relativePath(baseDir, candidate)
  const rawId = href.replace(/[^a-zA-Z0-9_-]+/g, '_')
  const id = /^[a-zA-Z_]/.test(rawId) ? rawId : `item_${rawId}`

  return { target: candidate, href, id }
}

/** Default alt text derived from an imported image path when no explicit alt is available. */
export function defaultAltForAssetPath(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.replace(/\.[^.]+$/, '')
}
