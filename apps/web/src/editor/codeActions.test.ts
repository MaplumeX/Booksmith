import { describe, expect, it } from 'vitest'
import {
  insertAnchorId,
  insertBasicTableTag,
  insertFigureImageTag,
  insertHorizontalRule,
  insertImageTag,
  insertLinkTag,
  insertPageBreakTag,
  insertRubyTag,
  insertSceneBreakTag,
  toggleBlockClassInCode,
  wrapBlockTag,
  wrapInlineTag,
  wrapList,
} from './codeActions'
import { ALIGN_CLASSES } from './wysiwygDom'

function apply(doc: string, res: ReturnType<typeof wrapInlineTag>) {
  return doc.slice(0, res.from) + res.insert + doc.slice(res.to)
}

describe('codeActions', () => {
  it('wraps and toggles inline tags cleanly', () => {
    const doc = '<p>Hello world</p>'
    const wrapped = wrapInlineTag(doc, 9, 14, 'strong')
    const afterWrap = apply(doc, wrapped)
    expect(afterWrap).toBe('<p>Hello <strong>world</strong></p>')

    // Re-running on inner selection unwraps it.
    const unwrapped = wrapInlineTag(afterWrap, wrapped.selection.anchor, wrapped.selection.head!, 'strong')
    expect(apply(afterWrap, unwrapped)).toBe(doc)
  })

  it('converts an existing block line or wraps plain text with wrapBlockTag', () => {
    const doc = '  <p class="lead">第一章</p>\n<p>正文</p>'
    const converted = wrapBlockTag(doc, 12, 12, 'h1')
    expect(apply(doc, converted)).toBe('  <h1 class="lead">第一章</h1>\n<p>正文</p>')

    const plain = '  未包裹的一行'
    const wrapped = wrapBlockTag(plain, 4, 4, 'p')
    expect(apply(plain, wrapped)).toBe('  <p>未包裹的一行</p>')
  })

  it('converts multi-line selections into ul/ol lists and strips outer <p>', () => {
    const doc = '  <p>第一项</p>\n  <p>第二项</p>'
    const res = wrapList(doc, 0, doc.length, 'ul')
    expect(apply(doc, res)).toBe('  <ul>\n    <li>第一项</li>\n    <li>第二项</li>\n  </ul>')
  })

  it('injects or updates id on current line opening tag, or inserts anchor/span', () => {
    const heading = '  <h2>引言</h2>'
    const injected = insertAnchorId(heading, 5, 5, 'sec-intro')!
    expect(apply(heading, injected)).toBe('  <h2 id="sec-intro">引言</h2>')

    const updated = insertAnchorId('  <h2 id="old">引言</h2>', 5, 5, 'sec-new')!
    expect(apply('  <h2 id="old">引言</h2>', updated)).toBe('  <h2 id="sec-new">引言</h2>')

    const span = insertAnchorId('plain text', 0, 5, 'mark1')!
    expect(apply('plain text', span)).toBe('<span id="mark1">plain</span> text')

    expect(insertAnchorId(heading, 5, 5, '123 bad')).toBeNull()
  })

  it('inserts links, images, and horizontal rules', () => {
    const link = insertLinkTag('<p>参考资料</p>', 3, 7, 'ch002.xhtml#ref')!
    expect(apply('<p>参考资料</p>', link)).toBe('<p><a href="ch002.xhtml#ref">参考资料</a></p>')

    const img = insertImageTag('<p></p>', 3, 3, '../images/fig1.png', '示意图')!
    expect(apply('<p></p>', img)).toBe('<p><img src="../images/fig1.png" alt="示意图" /></p>')

    const hr = insertHorizontalRule('<p>a</p>', 8, 8)
    expect(apply('<p>a</p>', hr)).toBe('<p>a</p><hr />')
  })

  it('supports pre code blocks, del/mark/ruby, figure captions, scene/page breaks, basic tables, and block class toggles', () => {
    const pre = wrapBlockTag('<p>const x = 1</p>', 5, 5, 'pre')
    expect(apply('<p>const x = 1</p>', pre)).toBe('<pre><code>const x = 1</code></pre>')

    const del = wrapInlineTag('<p>旧词</p>', 3, 5, 'del')
    expect(apply('<p>旧词</p>', del)).toBe('<p><del>旧词</del></p>')

    const ruby = insertRubyTag('<p>漢字</p>', 3, 5, 'かんじ')!
    expect(apply('<p>漢字</p>', ruby)).toBe('<p><ruby>漢字<rt>かんじ</rt></ruby></p>')

    const fig = insertFigureImageTag('', 0, 0, '../images/fig1.png', '图 1', '示意图说明', 'img-w80')!
    expect(fig.insert).toContain('<figure class="figure-block">')
    expect(fig.insert).toContain('class="img-w80"')
    expect(fig.insert).toContain('<figcaption>示意图说明</figcaption>')

    expect(insertSceneBreakTag('', 0, 0).insert).toBe('<p class="scene-break">* * *</p>')
    expect(insertPageBreakTag('', 0, 0).insert).toBe('<div class="page-break"></div>')

    const tbl = insertBasicTableTag('', 0, 0, 3, 2)
    expect(tbl.insert).toContain('<thead>')
    expect(tbl.insert).toContain('<th>列 2</th>')
    expect(tbl.insert).toContain('<td>内容 2-2</td>')

    // Exclusive class toggle on opening block tag
    const line1 = '  <p class="align-left noindent">段落</p>'
    const centered = toggleBlockClassInCode(line1, 10, 10, 'align-center', ALIGN_CLASSES)!
    expect(apply(line1, centered)).toBe('  <p class="noindent align-center">段落</p>')

    const cleared = toggleBlockClassInCode('  <p class="align-center">段落</p>', 10, 10, 'align-center', ALIGN_CLASSES)!
    expect(apply('  <p class="align-center">段落</p>', cleared)).toBe('  <p>段落</p>')
  })
})
