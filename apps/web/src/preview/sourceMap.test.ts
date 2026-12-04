import { describe, expect, it } from 'vitest'
import {
  alignBodyDomWithSource,
  findPreviewElementForOffset,
  findSourceLocationForDomClick,
  mapDecodedOffsetToRawSegment,
  offsetToLineColumn,
  parseBodySourceTree,
  type DomElementLike,
  type DomNodeLike,
} from './sourceMap'

interface MockText extends DomNodeLike {
  nodeType: 3
  nodeValue: string
  parentElement: MockElement | null
  childNodes: []
}

interface MockElement extends DomElementLike {
  nodeType: 1
  tagName: string
  localName: string
  id?: string
  attrs: Record<string, string>
  parentElement: MockElement | null
  childNodes: Array<MockElement | MockText>
  hasAttribute: (name: string) => boolean
}

function el(
  tag: string,
  children: Array<MockElement | MockText | string> = [],
  attrs: Record<string, string> = {},
): MockElement {
  const node: MockElement = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    id: attrs.id,
    attrs,
    parentElement: null,
    childNodes: [],
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
  }
  for (const child of children) {
    if (typeof child === 'string') {
      node.childNodes.push({
        nodeType: 3,
        nodeValue: child,
        parentElement: node,
        childNodes: [],
      })
    } else {
      child.parentElement = node
      node.childNodes.push(child)
    }
  }
  return node
}

describe('sourceMap', () => {
  it('parses body source tree and ignores head, comments, and handles void/MathML/SVG tags', () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>章节</title></head>
<body>
  <!-- 注释里的 <p>假标签</p> -->
  <h1 id="t1">第一章</h1>
  <p>前半段<em>强调</em>后半段</p>
  <math><mfrac><mi>x</mi><mi>y</mi></mfrac></math>
  <img src="a.png" alt="图" />
</body>
</html>`

    const tree = parseBodySourceTree(xhtml)
    expect(tree).not.toBeNull()
    expect(tree!.children.map((c) => c.tag)).toEqual(['h1', 'p', 'math', 'img'])
    expect(tree!.children[1]!.children.map((c) => c.tag)).toEqual(['em'])
    expect(tree!.children[1]!.textSegments.map((s) => s.raw)).toEqual(['前半段', '后半段'])
    expect(tree!.children[2]!.children[0]!.children.map((c) => c.tag)).toEqual(['mi', 'mi'])
  })

  it('maps code offsets to the deepest preview element, returns null in head, and falls back on blank lines', () => {
    const xhtml = `<html>
<head><title>标题</title></head>
<body>
  <h1 id="h">序言</h1>

  <p id="p1">第一段 <em>关键词</em> 结尾</p>
  <p id="p2">第二段</p>
</body>
</html>`

    const h1 = el('h1', ['序言'], { id: 'h' })
    const em = el('em', ['关键词'])
    const p1 = el('p', ['第一段 ', em, ' 结尾'], { id: 'p1' })
    const p2 = el('p', ['第二段'], { id: 'p2' })
    const body = el('body', [h1, p1, p2])

    // Inside <head> -> null
    expect(findPreviewElementForOffset(body, xhtml, xhtml.indexOf('标题'))).toBeNull()

    // Inside <em> -> em element
    expect(findPreviewElementForOffset(body, xhtml, xhtml.indexOf('关键词'))).toBe(em)

    // Inside <p id="p1"> text -> p1
    expect(findPreviewElementForOffset(body, xhtml, xhtml.indexOf('第一段'))).toBe(p1)

    // On blank line between h1 and p1 -> falls forward to p1
    const blankOffset = xhtml.indexOf('\n\n') + 1
    expect(findPreviewElementForOffset(body, xhtml, blankOffset)).toBe(p1)

    // Inside p2 -> p2
    expect(findPreviewElementForOffset(body, xhtml, xhtml.indexOf('第二段'))).toBe(p2)
  })

  it('transparently aligns tables where the browser synthesized an implicit <tbody>', () => {
    const xhtml = `<html><body><table><tr><th>列A</th></tr><tr><td>值B</td></tr></table></body></html>`

    const th = el('th', ['列A'])
    const td = el('td', ['值B'])
    const tr1 = el('tr', [th])
    const tr2 = el('tr', [td])
    const tbody = el('tbody', [tr1, tr2])
    const table = el('table', [tbody])
    const body = el('body', [table])

    expect(findPreviewElementForOffset(body, xhtml, xhtml.indexOf('值B'))).toBe(td)

    const loc = findSourceLocationForDomClick(body, xhtml, td, {
      node: td.childNodes[0]!,
      offset: 1,
    })
    expect(loc).not.toBeNull()
    expect(xhtml.slice(loc!.sourceOffset, loc!.sourceOffset + 1)).toBe('B')
  })

  it('maps preview text clicks back to exact source offsets across entities, inline tags, and CRLF', () => {
    const xhtml =
      '<html>\r\n<body>\r\n<p>A &amp; B&#x2014;C <em>斜体</em> 马克思经济学</p>\r\n</body>\r\n</html>'

    const em = el('em', ['斜体'])
    const p = el('p', ['A & B\u2014C ', em, ' 马克思经济学'])
    const body = el('body', [p])

    // Click 'C' right after `&#x2014;` (decoded index: "A & B—".length === 6)
    const firstText = p.childNodes[0]!
    const locC = findSourceLocationForDomClick(body, xhtml, p, { node: firstText, offset: 6 })
    expect(locC).not.toBeNull()
    expect(xhtml[locC!.sourceOffset]).toBe('C')
    expect(locC!.line).toBe(3)

    // Click '经' inside trailing text node (" 马克思经" -> index 4)
    const trailingText = p.childNodes[2]!
    const locWord = findSourceLocationForDomClick(body, xhtml, p, { node: trailingText, offset: 4 })
    expect(locWord).not.toBeNull()
    expect(xhtml.slice(locWord!.sourceOffset, locWord!.sourceOffset + 3)).toBe('经济学')
    expect(locWord!.line).toBe(3)

    // Click inside <em>
    const locEm = findSourceLocationForDomClick(body, xhtml, em, { node: em.childNodes[0]!, offset: 1 })
    expect(locEm).not.toBeNull()
    expect(xhtml[locEm!.sourceOffset]).toBe('体')
  })

  it('maps non-text elements (img, a, math) to their opening tag start and recovers on HTML5 self-closing anchor', () => {
    const xhtml = `<html><body>
<p><a id="p1" />前文<a href="ch002.xhtml#n1">注1</a></p>
<p><img src="fig.png" alt="图1" /></p>
</body></html>`

    // Simulate HTML5 parser leaving `<a id="p1" />` open around "前文" before closing on next `<a>`
    const a1 = el('a', ['前文'], { id: 'p1' })
    const a2 = el('a', ['注1'], { href: 'ch002.xhtml#n1' })
    const p1 = el('p', [a1, a2])
    const img = el('img', [], { src: 'fig.png', alt: '图1' })
    const p2 = el('p', [img])
    const body = el('body', [p1, p2])

    const tree = parseBodySourceTree(xhtml)!
    const { domToSource } = alignBodyDomWithSource(body, tree)
    expect(domToSource.get(a2)?.openStart).toBe(xhtml.indexOf('<a href="ch002.xhtml#n1">'))

    const imgLoc = findSourceLocationForDomClick(body, xhtml, img)
    expect(imgLoc).not.toBeNull()
    expect(xhtml.slice(imgLoc!.sourceOffset, imgLoc!.sourceOffset + 4)).toBe('<img')
  })

  it('survives half-typed broken markup without throwing', () => {
    const broken = '<html><body><p>未闭合段落\n<div class="box"><p>第二段</p></body></html>'
    const tree = parseBodySourceTree(broken)
    expect(tree).not.toBeNull()
    expect(tree!.children.length).toBeGreaterThan(0)
    expect(mapDecodedOffsetToRawSegment('a&amp;b', 2)).toBe(6)
    expect(offsetToLineColumn('a\r\nb\nc', 4)).toEqual({ line: 2, column: 2 })
  })
})
