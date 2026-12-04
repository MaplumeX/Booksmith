import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import {
  CSS_PRESETS,
  addManifestItem,
  appendFontFaceToStylesheet,
  buildFontFaceRule,
  createBlankStylesheet,
  createEmptyEpub,
  ensureUtilityClasses,
  extractCssClasses,
  getCssPreset,
  isCssPresetId,
  isTextEntry,
  listBookFontPaths,
  openEpub,
} from '../src'
import type { XmlCodec } from '../src/xml'

const codec: XmlCodec = {
  parse: (xml) => new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document,
  serialize: (node) => new XMLSerializer().serializeToString(node as never),
}

const decoder = new TextDecoder('utf-8')

function openBook() {
  const { archive, pkg } = openEpub(createEmptyEpub({ title: 'CSS 样式测试' }), codec.parse)
  const files = new Map<string, string>()
  for (const [path, bytes] of archive.entries) {
    if (isTextEntry(path)) files.set(path, decoder.decode(bytes))
  }
  return { files, pkg, archive }
}

describe('CSS presets and createBlankStylesheet(preset)', () => {
  it('exposes blank plus 4 publishing-grade presets', () => {
    expect(CSS_PRESETS.map((p) => p.id)).toEqual([
      'blank',
      'modern-zh',
      'academic',
      'classic-en',
      'vertical-zh',
    ])
    expect(isCssPresetId('modern-zh')).toBe(true)
    expect(isCssPresetId('unknown')).toBe(false)
    expect(getCssPreset('vertical-zh').css).toContain('writing-mode: vertical-rl')
  })

  it('populates stylesheet content from preset while keeping explicit content precedence', () => {
    const book = openBook()
    const created = createBlankStylesheet({
      files: book.files,
      pkg: book.pkg,
      archive: book.archive,
      filename: 'modern',
      preset: 'modern-zh',
      codec,
    })
    const css = created.files.get(created.createdPath)!
    expect(css).toContain('text-indent: 2em')
    expect(css).toContain('.align-center')
    expect(css).toContain('.img-w80')

    const custom = createBlankStylesheet({
      files: created.files,
      pkg: created.pkg,
      archive: created.archive,
      filename: 'custom',
      preset: 'academic',
      content: 'body { color: #333; }\n',
      codec,
    })
    expect(custom.files.get(custom.createdPath)).toBe('body { color: #333; }\n')
  })
})

describe('extractCssClasses', () => {
  it('extracts classes from selectors, skips comments/attr values/@font-face/@keyframes, and descends into @media', () => {
    const css = `
      /* .commented-out { color: red; } */
      @font-face {
        font-family: "Demo";
        src: url("../fonts/demo.woff2") format("woff2");
      }
      @keyframes fade {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      a[href$=".xhtml"] { text-decoration: none; }
      p.align-center, .title-box:first-child {
        text-align: center;
        text-indent: 0;
      }
      .epigraph {
        font-style: italic;
        font-size: 0.92em;
      }
      @media screen {
        .img-w80 {
          width: 80%;
          height: auto;
        }
      }
    `
    const classes = extractCssClasses(css, 'EPUB/styles/main.css')
    expect(classes.map((c) => c.className)).toEqual(['align-center', 'title-box', 'epigraph', 'img-w80'])
    expect(classes[0]?.sourcePath).toBe('EPUB/styles/main.css')
    expect(classes[0]?.summary).toContain('居中')
    expect(classes[0]?.summary).toContain('无首行缩进')
    expect(classes[2]?.summary).toContain('斜体')
    expect(classes[3]?.summary).toContain('宽 80%')
  })
})

describe('ensureUtilityClasses', () => {
  it('appends only missing utility rules without overwriting existing user rules and preserves CRLF', () => {
    const original = '.align-center {\r\n  text-align: center;\r\n  letter-spacing: 0.2em;\r\n}\r\n'
    const first = ensureUtilityClasses(original, ['align-center', 'noindent', 'img-w80'])
    expect(first.addedClasses).toEqual(['noindent', 'img-w80'])
    expect(first.css).toContain('letter-spacing: 0.2em;')
    expect(first.css).toContain('.noindent {\r\n  text-indent: 0;\r\n}')
    expect(first.css).toContain('.img-w80 {\r\n  width: 80%;\r\n  height: auto;\r\n}')

    // Idempotent on second call.
    const second = ensureUtilityClasses(first.css, ['align-center', 'noindent', 'img-w80'])
    expect(second.addedClasses).toEqual([])
    expect(second.css).toBe(first.css)
  })
})

describe('font-face helpers', () => {
  it('lists fonts and builds/appends deduplicated @font-face rules with relative paths', () => {
    const book = openBook()
    const opf = addManifestItem(
      book.files.get(book.pkg.opfPath)!,
      { id: 'font_song', href: 'fonts/SourceHanSerif-Regular.woff2', mediaType: 'font/woff2' },
      codec,
    )
    book.files.set(book.pkg.opfPath, opf)
    book.archive.entries.set('EPUB/fonts/SourceHanSerif-Regular.woff2', new Uint8Array([1, 2, 3]))
    book.archive.order.push('EPUB/fonts/SourceHanSerif-Regular.woff2')

    expect(listBookFontPaths(book.pkg, book.archive)).toEqual(['EPUB/fonts/SourceHanSerif-Regular.woff2'])

    const built = buildFontFaceRule({
      cssPath: 'EPUB/styles/stylesheet1.css',
      fontPath: 'EPUB/fonts/SourceHanSerif-Regular.woff2',
    })
    expect(built.relativeUrl).toBe('../fonts/SourceHanSerif-Regular.woff2')
    expect(built.fontFamily).toBe('SourceHanSerif Regular')
    expect(built.rule).toContain('format("woff2")')

    const appended = appendFontFaceToStylesheet('body { margin: 5%; }\n', {
      cssPath: 'EPUB/styles/stylesheet1.css',
      fontPath: 'EPUB/fonts/SourceHanSerif-Regular.woff2',
      fontFamily: '思源宋体',
    })
    expect(appended.added).toBe(true)
    expect(appended.css).toContain('font-family: "思源宋体";')

    const duplicate = appendFontFaceToStylesheet(appended.css, {
      cssPath: 'EPUB/styles/stylesheet1.css',
      fontPath: 'EPUB/fonts/SourceHanSerif-Regular.woff2',
      fontFamily: '思源宋体',
    })
    expect(duplicate.added).toBe(false)
    expect(duplicate.css).toBe(appended.css)
  })
})
