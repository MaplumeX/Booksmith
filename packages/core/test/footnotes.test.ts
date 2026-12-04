import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import {
  addSpineDocument,
  createEmptyEpub,
  ensureEpubNamespace,
  formatFootnoteLabel,
  insertFootnoteAtOffset,
  isTextEntry,
  openEpub,
  parsePackage,
  removeFootnoteReference,
  renumberBookFootnotes,
  renumberChapterFootnotes,
  scanChapterFootnotes,
  updateFootnoteBody,
} from '../src'
import type { XmlCodec } from '../src/xml'

const codec: XmlCodec = {
  parse: (xml) => new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document,
  serialize: (node) => new XMLSerializer().serializeToString(node as never),
}

function assertStrictXml(xml: string): void {
  const errors: string[] = []
  const parser = new DOMParser({
    onError: (level, msg) => {
      if (level === 'error' || level === 'fatalError') errors.push(String(msg))
    },
  })
  parser.parseFromString(xml, 'application/xml')
  expect(errors).toEqual([])
}

const BLANK_CHAPTER = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
<head><meta charset="utf-8"/><title>第一章</title></head>
<body>
<h1>第一章</h1>
<p>这是一段正文。</p>
</body>
</html>
`

describe('EPUB 3 footnote engine', () => {
  it('formats all 4 footnote numbering styles', () => {
    expect(formatFootnoteLabel(1, 'bracket')).toBe('[1]')
    expect(formatFootnoteLabel(2, 'plain')).toBe('2')
    expect(formatFootnoteLabel(3, 'circled')).toBe('③')
    expect(formatFootnoteLabel(1, 'asterisk')).toBe('*')
    expect(formatFootnoteLabel(2, 'asterisk')).toBe('**')
    expect(formatFootnoteLabel(4, 'asterisk')).toBe('*4')
  })

  it('auto-adds xmlns:epub, inserts bidirectional footnotes, preserves strict XML and aligns outside MathML', () => {
    expect(BLANK_CHAPTER).not.toContain('xmlns:epub')
    expect(ensureEpubNamespace(BLANK_CHAPTER)).toContain('xmlns:epub="http://www.idpf.org/2007/ops"')

    const offset1 = BLANK_CHAPTER.indexOf('。</p>')
    const first = insertFootnoteAtOffset(BLANK_CHAPTER, {
      offset: offset1,
      bodyText: '第一条注释内容。',
    })
    assertStrictXml(first.xhtml)
    expect(first.refId).toBe('fnref-1')
    expect(first.defId).toBe('fn-1')
    expect(first.label).toBe('[1]')
    expect(first.xhtml).toContain('xmlns:epub="http://www.idpf.org/2007/ops"')
    expect(first.xhtml).toContain('<section epub:type="footnotes" class="footnotes">')
    expect(first.xhtml).toContain('<aside epub:type="footnote" id="fn-1">')

    // Second footnote appends into the same section
    const offset2 = first.xhtml.indexOf('</p>')
    const second = insertFootnoteAtOffset(first.xhtml, {
      offset: offset2,
      bodyText: '第二条注释。',
      style: 'circled',
    })
    assertStrictXml(second.xhtml)
    expect(second.defId).toBe('fn-2')
    expect(second.label).toBe('②')
    expect((second.xhtml.match(/epub:type="footnotes"/g) ?? []).length).toBe(1)

    // Aligns safely outside <math> protection island
    const mathDoc = BLANK_CHAPTER.replace(
      '这是一段正文。',
      '公式 <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math> 结束。',
    )
    const insideMath = mathDoc.indexOf('<mi>x</mi>') + 2
    const afterMath = insertFootnoteAtOffset(mathDoc, { offset: insideMath, bodyText: '公式注释' })
    assertStrictXml(afterMath.xhtml)
    expect(afterMath.xhtml).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math><sup>')
  })

  it('scans EPUB 3, legacy <ol><li> footnotes, and cross-chapter references cleanly', () => {
    const legacy = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>旧书</title></head>
<body>
<p>甲<sup><a id="r1" href="#note-1">[1]</a></sup>与乙<sup><a epub:type="noteref" id="r2" href="endnotes.xhtml#en-1">[2]</a></sup>。</p>
<ol class="footnotes">
  <li id="note-1">旧书列表注释 <a href="#r1">↩</a></li>
</ol>
</body>
</html>`
    const scanned = scanChapterFootnotes(legacy, 'EPUB/text/ch001.xhtml')
    expect(scanned).toHaveLength(2)
    expect(scanned[0]).toMatchObject({
      index: 1,
      refId: 'r1',
      defId: 'note-1',
      editableInChapter: true,
      bodyText: '旧书列表注释',
    })
    expect(scanned[1]).toMatchObject({
      index: 2,
      refId: 'r2',
      defId: 'en-1',
      targetPath: 'EPUB/text/endnotes.xhtml',
      editableInChapter: false,
      bodyText: null,
    })
  })

  it('updates footnote body in-place and supports safe non-destructive vs linked deletion', () => {
    const offset = BLANK_CHAPTER.indexOf('。</p>')
    const inserted = insertFootnoteAtOffset(BLANK_CHAPTER, { offset, bodyText: '原注释' })

    const updated = updateFootnoteBody(inserted.xhtml, 'fn-1', '修改后的注释 <含转义>', 'fnref-1')
    expect(updated.updated).toBe(true)
    assertStrictXml(updated.xhtml)
    expect(scanChapterFootnotes(updated.xhtml)[0]?.bodyText).toBe('修改后的注释 <含转义>')
    expect(updated.xhtml).toContain('href="#fnref-1"')

    // Default deletion keeps definition
    const keepDef = removeFootnoteReference(updated.xhtml, { refId: 'fnref-1' })
    expect(keepDef.removedRef).toBe(true)
    expect(keepDef.removedDefinition).toBe(false)
    expect(keepDef.xhtml).not.toContain('id="fnref-1"')
    expect(keepDef.xhtml).toContain('id="fn-1"')

    // Linked deletion removes definition and cleans empty footnotes section
    const dropDef = removeFootnoteReference(updated.xhtml, { refId: 'fnref-1' }, { deleteDefinition: true })
    expect(dropDef.removedRef).toBe(true)
    expect(dropDef.removedDefinition).toBe(true)
    assertStrictXml(dropDef.xhtml)
    expect(dropDef.xhtml).not.toContain('id="fn-1"')
    expect(dropDef.xhtml).not.toContain('epub:type="footnotes"')
  })

  it('renumbers gapped/swapped chapter footnotes without collisions and supports book-wide continuous numbering', () => {
    // Build a chapter with out-of-order IDs fn-2 before fn-1
    const swapped = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>章</title></head>
<body>
<p>先<sup><a epub:type="noteref" id="fnref-2" href="#fn-2">[2]</a></sup>后<sup><a epub:type="noteref" id="fnref-1" href="#fn-1">[1]</a></sup></p>
<section epub:type="footnotes" class="footnotes">
  <aside epub:type="footnote" id="fn-1"><p>第二条 <a href="#fnref-1" class="footnote-backref">↩</a></p></aside>
  <aside epub:type="footnote" id="fn-2"><p>第一条 <a href="#fnref-2" class="footnote-backref">↩</a></p></aside>
</section>
</body>
</html>`
    const single = renumberChapterFootnotes(swapped, { style: 'circled' })
    assertStrictXml(single.xhtml)
    expect(single.footnoteCount).toBe(2)
    const scanned = scanChapterFootnotes(single.xhtml)
    expect(scanned.map((f) => [f.refId, f.defId, f.label, f.bodyText])).toEqual([
      ['fnref-1', 'fn-1', '①', '第一条'],
      ['fnref-2', 'fn-2', '②', '第二条'],
    ])

    // Book-wide continuous renumbering across 2 spine chapters
    const { archive, pkg } = openEpub(createEmptyEpub({ title: '脚注书' }), codec.parse)
    const decoder = new TextDecoder()
    const files = new Map<string, string>()
    for (const [p, b] of archive.entries) {
      if (isTextEntry(p)) files.set(p, decoder.decode(b))
    }
    const ch1 = insertFootnoteAtOffset(files.get('EPUB/text/ch001.xhtml')!, {
      offset: files.get('EPUB/text/ch001.xhtml')!.indexOf('</p>'),
      bodyText: '第一章注',
    }).xhtml
    files.set('EPUB/text/ch001.xhtml', ch1)

    const ch2Base = BLANK_CHAPTER.replace('第一章', '第二章')
    const ch2 = insertFootnoteAtOffset(ch2Base, {
      offset: ch2Base.indexOf('</p>'),
      bodyText: '第二章注',
    }).xhtml
    files.set('EPUB/text/ch002.xhtml', ch2)
    const nextOpf = addSpineDocument(
      files.get(pkg.opfPath)!,
      { id: 'ch002', href: 'text/ch002.xhtml', mediaType: 'application/xhtml+xml' },
      codec,
    )
    files.set(pkg.opfPath, nextOpf)
    const nextPkg = parsePackage(nextOpf, pkg.opfPath, codec.parse)

    const bookRes = renumberBookFootnotes({
      files,
      pkg: nextPkg,
      archive,
      style: 'bracket',
      scope: 'book',
    })
    expect(bookRes.totalFootnotes).toBe(2)
    expect(bookRes.changedPaths).toEqual(['EPUB/text/ch002.xhtml'])
    expect(scanChapterFootnotes(bookRes.files.get('EPUB/text/ch002.xhtml')!)[0]).toMatchObject({
      refId: 'fnref-2',
      defId: 'fn-2',
      label: '[2]',
      bodyText: '第二章注',
    })
  })
})
