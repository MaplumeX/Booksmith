import { describe, expect, it } from 'vitest'
import { computeEpubCompletions, type EpubCompletionData } from './epubCompletion'

const SAMPLE_DATA: EpubCompletionData = {
  currentPath: 'EPUB/text/ch001.xhtml',
  linkedClasses: [
    {
      className: 'align-center',
      sourcePath: 'EPUB/styles/main.css',
      declarations: ['text-align: center', 'text-indent: 0'],
      summary: '居中 · 无首行缩进',
    },
    {
      className: 'noindent',
      sourcePath: 'EPUB/styles/main.css',
      declarations: ['text-indent: 0'],
      summary: '无首行缩进',
    },
  ],
  unlinkedClasses: [
    {
      className: 'epigraph',
      sourcePath: 'EPUB/styles/extra.css',
      declarations: ['font-style: italic'],
      summary: '斜体',
    },
  ],
  chapters: [
    { path: 'EPUB/text/ch001.xhtml', relativeHref: 'ch001.xhtml' },
    { path: 'EPUB/text/ch002.xhtml', relativeHref: 'ch002.xhtml' },
  ],
  images: [{ path: 'EPUB/images/fig1.png', relativeHref: '../images/fig1.png' }],
  anchorsForPath: (path) => {
    if (path === 'EPUB/text/ch001.xhtml') return ['sec1', 'fn1']
    if (path === 'EPUB/text/ch002.xhtml') return ['ch2-top', 'ch2-note']
    return []
  },
}

describe('epubCompletion', () => {
  it('completes CSS classes inside class="..." including multi-class values', () => {
    const line = '<p class="noindent al'
    const res = computeEpubCompletions(line, line.length, SAMPLE_DATA)
    expect(res).not.toBeNull()
    expect(res?.from).toBe(line.length - 2)
    expect(res?.options.map((o) => o.label)).toEqual(['align-center', 'noindent', 'epigraph'])
    expect(res?.options[0]?.detail).toBe('居中 · 无首行缩进')
    expect(res?.options[2]?.detail).toContain('未关联')
  })

  it('completes chapter hrefs, same-file anchors, and cross-file anchors inside href="..."', () => {
    const plain = '<a href="ch'
    const resPlain = computeEpubCompletions(plain, plain.length, SAMPLE_DATA)
    expect(resPlain?.from).toBe(plain.length - 2)
    expect(resPlain?.options.map((o) => o.label)).toContain('ch002.xhtml')
    expect(resPlain?.options.map((o) => o.label)).toContain('#sec1')

    const cross = '<a href="ch002.xhtml#ch2'
    const resCross = computeEpubCompletions(cross, cross.length, SAMPLE_DATA)
    expect(resCross?.from).toBe(cross.length - 4)
    expect(resCross?.options.map((o) => o.label)).toEqual(['#ch2-top', '#ch2-note'])
  })

  it('completes relative book images inside src="..."', () => {
    const line = '<img src="../im'
    const res = computeEpubCompletions(line, line.length, SAMPLE_DATA)
    expect(res?.from).toBe(line.length - 5)
    expect(res?.options.map((o) => o.label)).toEqual(['../images/fig1.png'])
  })
})
