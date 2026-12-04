import { describe, expect, it } from 'vitest'
import {
  buildUniqueAssetTarget,
  decodeDataImageUri,
  defaultAltForAssetPath,
  extensionForImageMime,
  extractImageFilesFromDataTransfer,
  extractSingleImageAltFromHtml,
  isImageFile,
  sanitizeAssetFileName,
  shouldInterceptHtmlPasteWithFiles,
} from './pastedImage'

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('pastedImage helpers', () => {
  it('maps image MIME types and detects image files', () => {
    expect(extensionForImageMime('image/png')).toBe('png')
    expect(extensionForImageMime('image/jpeg; charset=binary')).toBe('jpg')
    expect(extensionForImageMime('image/svg+xml')).toBe('svg')
    expect(extensionForImageMime('text/plain')).toBeNull()

    expect(isImageFile({ name: 'shot.png', type: 'image/png' })).toBe(true)
    expect(isImageFile({ name: 'diagram.webp', type: '' })).toBe(true)
    expect(isImageFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
  })

  it('extracts image files from DataTransfer items and falls back to files list', () => {
    const png = { name: 'clip.png', type: 'image/png' } as File
    const txt = { name: 'readme.txt', type: 'text/plain' } as File

    const fromItems = extractImageFilesFromDataTransfer({
      items: [
        { kind: 'string', getAsFile: () => null },
        { kind: 'file', getAsFile: () => txt },
        { kind: 'file', getAsFile: () => png },
      ],
      files: [],
    } as unknown as DataTransfer)
    expect(fromItems).toEqual([png])

    const fromFiles = extractImageFilesFromDataTransfer({
      items: [],
      files: [txt, png],
    } as unknown as DataTransfer)
    expect(fromFiles).toEqual([png])
  })

  it('distinguishes image-only HTML clipboards from mixed prose+image HTML', () => {
    expect(shouldInterceptHtmlPasteWithFiles('')).toBe(true)
    expect(
      shouldInterceptHtmlPasteWithFiles(
        `<meta charset='utf-8'><img src="https://example.com/a.png" alt="示意图" />`,
      ),
    ).toBe(true)
    expect(
      shouldInterceptHtmlPasteWithFiles(
        `<!--StartFragment--><p>第一段正文</p><img src="data:image/png;base64,${PNG_1X1_BASE64}" /><!--EndFragment-->`,
      ),
    ).toBe(false)
    expect(
      extractSingleImageAltFromHtml(`<meta charset="utf-8"><img src="x.png" alt="流程图" />`),
    ).toBe('流程图')
    expect(extractSingleImageAltFromHtml(`<img src="a.png" alt="A" /><img src="b.png" alt="B" />`)).toBe('')
  })

  it('decodes base64 and utf8 data:image URIs', () => {
    const png = decodeDataImageUri(`data:image/png;base64,${PNG_1X1_BASE64}`)
    expect(png).not.toBeNull()
    expect(png?.mediaType).toBe('image/png')
    expect(png?.extension).toBe('png')
    expect(png?.bytes.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

    const svg = decodeDataImageUri('data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E')
    expect(svg).not.toBeNull()
    expect(svg?.mediaType).toBe('image/svg+xml')
    expect(svg?.extension).toBe('svg')
    expect(new TextDecoder().decode(svg!.bytes)).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>')

    expect(decodeDataImageUri('https://example.com/a.png')).toBeNull()
    expect(decodeDataImageUri('data:text/plain;base64,SGVsbG8=')).toBeNull()
  })

  it('sanitizes filenames and allocates unique EPUB media targets including root OPF', () => {
    expect(sanitizeAssetFileName('fig-1.png', 'image/png')).toBe('fig-1.png')
    expect(sanitizeAssetFileName('示意图.png', 'image/png', 'pasted-image')).toBe('pasted-image.png')
    expect(sanitizeAssetFileName('', 'image/jpeg', 'pasted-image')).toBe('pasted-image.jpg')

    const existing = new Set<string>(['EPUB/media/pasted-image.png'])
    const first = buildUniqueAssetTarget({
      opfPath: 'EPUB/content.opf',
      rawName: '',
      mediaType: 'image/png',
      existingPaths: existing,
      fallbackStem: 'pasted-image',
    })
    expect(first).toEqual({
      target: 'EPUB/media/pasted-image-2.png',
      href: 'media/pasted-image-2.png',
      id: 'media_pasted-image-2_png',
    })

    const rootOpf = buildUniqueAssetTarget({
      opfPath: 'content.opf',
      rawName: 'cover.webp',
      mediaType: 'image/webp',
      existingPaths: new Set(),
    })
    expect(rootOpf).toEqual({
      target: 'media/cover.webp',
      href: 'media/cover.webp',
      id: 'media_cover_webp',
    })

    expect(defaultAltForAssetPath('EPUB/media/pasted-image-2.png')).toBe('pasted-image-2')
  })
})
