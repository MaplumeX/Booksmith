import { describe, expect, it } from 'vitest'
import { INTERNAL_CLIPBOARD_MARKER, plainTextToHtml, sanitizePastedHtml } from './wysiwygPaste'

describe('wysiwygPaste', () => {
  it('strips Word/web inline styles, classes, scripts, and Office junk while keeping clean semantics', () => {
    const dirty = `
      <!--StartFragment-->
      <style>.MsoNormal { font-size: 12pt; }</style>
      <script>alert('xss')</script>
      <p class="MsoNormal" style="margin:0; font-family: Calibri; color: #333;">
        <span style="font-weight: 700;">第一段</span>
        <b>加粗</b>与<i>斜体</i>还有<s>删除</s>
        <o:p></o:p>
      </p>
      <p class="MsoNormal">&nbsp;</p>
      <blockquote style="background: yellow"><p>引用内容</p></blockquote>
      <ul><li style="line-height: 2">条目 <a href="https://example.com" target="_blank" onclick="evil()">外链</a> <a href="javascript:alert(1)">危险链</a></li></ul>
      <!--EndFragment-->
    `
    const clean = sanitizePastedHtml(dirty)
    expect(clean).not.toContain('style=')
    expect(clean).not.toContain('MsoNormal')
    expect(clean).not.toContain('script')
    expect(clean).not.toContain('alert')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('<o:p')
    expect(clean).toContain('<strong>加粗</strong>')
    expect(clean).toContain('<em>斜体</em>')
    expect(clean).toContain('<del>删除</del>')
    expect(clean).toContain('<blockquote><p>引用内容</p></blockquote>')
    expect(clean).toContain('<a href="https://example.com">外链</a>')
    expect(clean).toContain('危险链')
  })

  it('preserves clean semantic classes only on internal Booksmith paste', () => {
    const internal = `<div ${INTERNAL_CLIPBOARD_MARKER}><p class="align-center noindent MsoNormal">题词</p></div>`
    const external = `<p class="align-center noindent">题词</p>`

    expect(sanitizePastedHtml(internal)).toBe('<p class="align-center noindent">题词</p>')
    expect(sanitizePastedHtml(external)).toBe('<p>题词</p>')
  })

  it('keeps ruby annotations, mark, and converts plain text into clean paragraphs', () => {
    const withRuby = '<p><mark style="bg:red">重点</mark> <ruby>漢字<rt>かんじ</rt></ruby></p>'
    expect(sanitizePastedHtml(withRuby)).toBe('<p><mark>重点</mark> <ruby>漢字<rt>かんじ</rt></ruby></p>')

    expect(plainTextToHtml('单行 <文本> & 符号')).toBe('单行 &lt;文本&gt; &amp; 符号')
    expect(plainTextToHtml('第一段\n\n第二段第一行\n第二段第二行')).toBe(
      '<p>第一段</p><p>第二段第一行<br />第二段第二行</p>',
    )
  })
})
