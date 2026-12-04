import { detectDominantEol } from './chapterSplit'
import { dirname, relativePath } from './path'
import type { EpubArchive, EpubPackage } from './types'

/**
 * Zero-dependency EPUB CSS preset library, class extractor, idempotent utility-class appender,
 * and `@font-face` generator shared by WYSIWYG, CodeMirror autocomplete, and the built-in Agent.
 * See ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */

export type CssPresetId = 'blank' | 'modern-zh' | 'academic' | 'classic-en' | 'vertical-zh'

export interface CssPresetDefinition {
  id: CssPresetId
  label: string
  description: string
  defaultFilename: string
  css: string
}

export type UtilityClassKey =
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'align-justify'
  | 'noindent'
  | 'hanging-indent'
  | 'scene-break'
  | 'page-break'
  | 'figure-block'
  | 'img-w100'
  | 'img-w80'
  | 'img-w60'
  | 'img-w40'

export interface UtilityClassSpec {
  key: UtilityClassKey
  className: string
  label: string
  css: string
}

export interface CssClassInfo {
  className: string
  sourcePath?: string
  declarations: string[]
  summary: string
}

export interface FontFaceOptions {
  cssPath: string
  fontPath: string
  fontFamily?: string
  fontWeight?: string
  fontStyle?: string
}

export const UTILITY_CLASS_RULES: Readonly<Record<UtilityClassKey, UtilityClassSpec>> = {
  'align-left': {
    key: 'align-left',
    className: 'align-left',
    label: '左对齐',
    css: '.align-left {\n  text-align: left;\n}',
  },
  'align-center': {
    key: 'align-center',
    className: 'align-center',
    label: '居中对齐',
    css: '.align-center {\n  text-align: center;\n  text-indent: 0;\n}',
  },
  'align-right': {
    key: 'align-right',
    className: 'align-right',
    label: '右对齐',
    css: '.align-right {\n  text-align: right;\n  text-indent: 0;\n}',
  },
  'align-justify': {
    key: 'align-justify',
    className: 'align-justify',
    label: '两端对齐',
    css: '.align-justify {\n  text-align: justify;\n}',
  },
  noindent: {
    key: 'noindent',
    className: 'noindent',
    label: '取消首行缩进',
    css: '.noindent {\n  text-indent: 0;\n}',
  },
  'hanging-indent': {
    key: 'hanging-indent',
    className: 'hanging-indent',
    label: '悬挂缩进',
    css: '.hanging-indent {\n  padding-left: 2em;\n  text-indent: -2em;\n}',
  },
  'scene-break': {
    key: 'scene-break',
    className: 'scene-break',
    label: '场景分节符',
    css: '.scene-break {\n  margin: 1.5em 0;\n  text-align: center;\n  text-indent: 0;\n  letter-spacing: 0.4em;\n}',
  },
  'page-break': {
    key: 'page-break',
    className: 'page-break',
    label: '强制分页',
    css: '.page-break {\n  page-break-before: always;\n  break-before: page;\n}',
  },
  'figure-block': {
    key: 'figure-block',
    className: 'figure-block',
    label: '插图容器',
    css: '.figure-block {\n  margin: 1.25em 0;\n  text-align: center;\n  text-indent: 0;\n  page-break-inside: avoid;\n  break-inside: avoid;\n}\n.figure-block figcaption {\n  margin-top: 0.5em;\n  font-size: 0.875em;\n  line-height: 1.5;\n  text-align: center;\n  text-indent: 0;\n}',
  },
  'img-w100': {
    key: 'img-w100',
    className: 'img-w100',
    label: '图片通栏 100%',
    css: '.img-w100 {\n  width: 100%;\n  height: auto;\n}',
  },
  'img-w80': {
    key: 'img-w80',
    className: 'img-w80',
    label: '图片宽 80%',
    css: '.img-w80 {\n  width: 80%;\n  height: auto;\n}',
  },
  'img-w60': {
    key: 'img-w60',
    className: 'img-w60',
    label: '图片宽 60%',
    css: '.img-w60 {\n  width: 60%;\n  height: auto;\n}',
  },
  'img-w40': {
    key: 'img-w40',
    className: 'img-w40',
    label: '图片宽 40%',
    css: '.img-w40 {\n  width: 40%;\n  height: auto;\n}',
  },
}

const SHARED_UTILITY_SECTION = [
  '/* 排版工具类 */',
  UTILITY_CLASS_RULES['align-left'].css,
  UTILITY_CLASS_RULES['align-center'].css,
  UTILITY_CLASS_RULES['align-right'].css,
  UTILITY_CLASS_RULES['align-justify'].css,
  UTILITY_CLASS_RULES.noindent.css,
  UTILITY_CLASS_RULES['hanging-indent'].css,
  UTILITY_CLASS_RULES['scene-break'].css,
  UTILITY_CLASS_RULES['page-break'].css,
  UTILITY_CLASS_RULES['figure-block'].css,
  UTILITY_CLASS_RULES['img-w100'].css,
  UTILITY_CLASS_RULES['img-w80'].css,
  UTILITY_CLASS_RULES['img-w60'].css,
  UTILITY_CLASS_RULES['img-w40'].css,
].join('\n\n')

export const CSS_PRESETS: readonly CssPresetDefinition[] = [
  {
    id: 'blank',
    label: '空白样式表',
    description: '仅包含文件名注释，从零手写规则。',
    defaultFilename: 'style.css',
    css: '',
  },
  {
    id: 'modern-zh',
    label: '中文现代社科 / 小说',
    description: '首行缩进 2em、1.75 行高、防孤寡行标题、引文、图注与脚注基础样式。',
    defaultFilename: 'modern-zh.css',
    css: `/* 中文现代社科 / 小说排版样式 */
body {
  font-family: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", serif;
  font-size: 1em;
  line-height: 1.75;
  margin: 0;
  padding: 0;
  orphans: 2;
  widows: 2;
}

p {
  margin: 0.4em 0;
  text-indent: 2em;
  text-align: justify;
}

h1, h2, h3, h4 {
  font-family: "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif;
  font-weight: 600;
  line-height: 1.35;
  text-indent: 0;
  page-break-after: avoid;
  break-after: avoid;
}

h1 {
  font-size: 1.5em;
  margin: 1.4em 0 0.8em;
  text-align: center;
}

h2 {
  font-size: 1.25em;
  margin: 1.3em 0 0.6em;
}

h3 {
  font-size: 1.1em;
  margin: 1.1em 0 0.5em;
}

blockquote {
  margin: 1em 1.5em;
  padding: 0.25em 1em;
  border-left: 3px solid currentColor;
  font-size: 0.95em;
}

blockquote p {
  text-indent: 0;
}

img {
  max-width: 100%;
  height: auto;
}

hr {
  border: 0;
  border-top: 1px solid currentColor;
  margin: 1.5em auto;
  width: 40%;
  opacity: 0.35;
}

.epigraph {
  margin: 1.2em 2em;
  font-size: 0.92em;
  text-indent: 0;
}

.caption {
  font-size: 0.875em;
  text-align: center;
  text-indent: 0;
}

${SHARED_UTILITY_SECTION}
`,
  },
  {
    id: 'academic',
    label: '学术 / 公式与技术书',
    description: '清晰标题层级、代码块、表格边框、MathML 间距与悬挂缩进参考文献。',
    defaultFilename: 'academic.css',
    css: `/* 学术 / 公式与技术书籍样式 */
body {
  font-family: "Noto Serif CJK SC", "Source Han Serif SC", Georgia, serif;
  font-size: 1em;
  line-height: 1.7;
  margin: 0;
  orphans: 2;
  widows: 2;
}

p {
  margin: 0.5em 0;
  text-indent: 2em;
  text-align: justify;
}

h1, h2, h3, h4 {
  font-family: "Noto Sans CJK SC", "Source Han Sans SC", -apple-system, sans-serif;
  font-weight: 600;
  line-height: 1.3;
  text-indent: 0;
  page-break-after: avoid;
  break-after: avoid;
}

h1 { font-size: 1.5em; margin: 1.4em 0 0.7em; }
h2 { font-size: 1.25em; margin: 1.2em 0 0.55em; }
h3 { font-size: 1.1em; margin: 1em 0 0.45em; }
h4 { font-size: 1em; margin: 0.9em 0 0.4em; }

pre {
  margin: 1em 0;
  padding: 0.75em 1em;
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  font-size: 0.85em;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  border: 1px solid rgba(128, 128, 128, 0.35);
}

code {
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  font-size: 0.88em;
}

table {
  width: 100%;
  border-collapse: collapse;
  margin: 1em 0;
  font-size: 0.9em;
}

th, td {
  border: 1px solid rgba(128, 128, 128, 0.4);
  padding: 0.4em 0.6em;
  text-align: left;
}

th {
  font-weight: 600;
}

math[display="block"] {
  margin: 0.9em 0;
}

blockquote {
  margin: 0.9em 1.25em;
  padding-left: 0.9em;
  border-left: 3px solid rgba(128, 128, 128, 0.5);
}

blockquote p {
  text-indent: 0;
}

.theorem {
  margin: 1em 0;
  padding: 0.6em 0.9em;
  border-left: 3px solid currentColor;
  text-indent: 0;
}

${SHARED_UTILITY_SECTION}
`,
  },
  {
    id: 'classic-en',
    label: '英文经典衬线版',
    description: '衬线字体栈、两端对齐与连字符断词、首行缩进 1.5em 与 Small Caps。',
    defaultFilename: 'classic-en.css',
    css: `/* Classic English Serif Book Stylesheet */
body {
  font-family: Georgia, "Palatino Linotype", "Book Antiqua", Palatino, serif;
  font-size: 1em;
  line-height: 1.55;
  margin: 0;
  orphans: 2;
  widows: 2;
}

p {
  margin: 0;
  text-indent: 1.5em;
  text-align: justify;
  hyphens: auto;
  -webkit-hyphens: auto;
}

h1 + p, h2 + p, h3 + p, hr + p {
  text-indent: 0;
}

h1, h2, h3, h4 {
  font-weight: 600;
  line-height: 1.25;
  text-indent: 0;
  page-break-after: avoid;
  break-after: avoid;
}

h1 {
  font-size: 1.6em;
  margin: 1.8em 0 0.9em;
  text-align: center;
  letter-spacing: 0.04em;
}

h2 {
  font-size: 1.25em;
  margin: 1.4em 0 0.6em;
}

blockquote {
  margin: 1em 1.75em;
  font-style: italic;
}

blockquote p {
  text-indent: 0;
}

.small-caps {
  font-variant: small-caps;
  letter-spacing: 0.04em;
}

${SHARED_UTILITY_SECTION}
`,
  },
  {
    id: 'vertical-zh',
    label: '中文竖排古籍版',
    description: '竖排 writing-mode: vertical-rl、右起翻页排版与竖排标题/引文缩进。',
    defaultFilename: 'vertical-zh.css',
    css: `/* 中文竖排古籍样式 */
html {
  writing-mode: vertical-rl;
  -webkit-writing-mode: vertical-rl;
  line-break: strict;
}

body {
  font-family: "Songti TC", "Songti SC", "Noto Serif CJK TC", "Noto Serif CJK SC", serif;
  font-size: 1em;
  line-height: 1.85;
  margin: 0;
}

p {
  margin: 0 0.35em;
  text-indent: 2em;
  text-align: justify;
}

h1, h2, h3, h4 {
  font-weight: 600;
  text-indent: 0;
  page-break-after: avoid;
  break-after: avoid;
}

h1 {
  font-size: 1.45em;
  margin: 0 1.2em 0 0.8em;
}

h2 {
  font-size: 1.2em;
  margin: 0 1em 0 0.5em;
}

blockquote {
  margin: 1.5em 0.8em;
  padding-top: 0.5em;
}

.tcy {
  text-combine-upright: all;
  -webkit-text-combine: horizontal;
}

${SHARED_UTILITY_SECTION}
`,
  },
] as const

export function isCssPresetId(value: string): value is CssPresetId {
  return CSS_PRESETS.some((preset) => preset.id === value)
}

export function getCssPreset(id: CssPresetId): CssPresetDefinition {
  return CSS_PRESETS.find((preset) => preset.id === id) ?? CSS_PRESETS[0]!
}

function skipCssString(css: string, start: number, quote: string): number {
  let i = start + 1
  while (i < css.length) {
    if (css[i] === '\\') {
      i += 2
      continue
    }
    if (css[i] === quote) return i + 1
    i += 1
  }
  return css.length
}

function stripCssComments(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const ch = css[i]!
    if (ch === '"' || ch === "'") {
      const end = skipCssString(css, i, ch)
      out += css.slice(i, end)
      i = end
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : css.length
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function parseDeclarations(blockBody: string): string[] {
  const result: string[] = []
  let buffer = ''
  let parenDepth = 0
  for (let i = 0; i < blockBody.length; i += 1) {
    const ch = blockBody[i]!
    if (ch === '"' || ch === "'") {
      const end = skipCssString(blockBody, i, ch)
      buffer += blockBody.slice(i, end)
      i = end - 1
      continue
    }
    if (ch === '(') parenDepth += 1
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1
    else if (ch === ';' && parenDepth === 0) {
      const trimmed = buffer.replace(/\s+/g, ' ').trim()
      if (trimmed.includes(':')) result.push(trimmed)
      buffer = ''
      continue
    }
    buffer += ch
  }
  const rest = buffer.replace(/\s+/g, ' ').trim()
  if (rest.includes(':')) result.push(rest)
  return result
}

const SKIP_AT_RULE_BLOCKS = /^@(?:font-face|page|keyframes|-webkit-keyframes|-moz-keyframes|counter-style|font-palette-values)\b/i
const NESTED_AT_RULE_BLOCKS = /^@(?:media|supports|layer|container|document)\b/i

function extractClassesFromSelector(selector: string): string[] {
  // Strip attribute selectors `[...]` and functional pseudo arguments like `:not(...)` safely?
  // Removing `[...]` prevents dots inside attribute values (e.g. `[href$=".css"]`) from matching.
  const withoutAttrs = selector.replace(/\[[^\]]*\]/g, '')
  const out: string[] = []
  for (const match of withoutAttrs.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    const name = match[1]
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

function summarizeCssDeclarations(declarations: string[]): string {
  const hints: string[] = []
  const add = (label: string) => {
    if (!hints.includes(label)) hints.push(label)
  }

  for (const decl of declarations) {
    const colon = decl.indexOf(':')
    if (colon < 0) continue
    const prop = decl.slice(0, colon).trim().toLowerCase()
    const val = decl.slice(colon + 1).trim().toLowerCase()

    if (prop === 'text-align') {
      if (val === 'center') add('居中')
      else if (val === 'right') add('右对齐')
      else if (val === 'left') add('左对齐')
      else if (val === 'justify') add('两端对齐')
    } else if (prop === 'text-indent') {
      if (/^0(?:[a-z%]+)?$/.test(val)) add('无首行缩进')
      else if (val.startsWith('-')) add('悬挂缩进')
      else add(`缩进 ${val}`)
    } else if ((prop === 'break-before' || prop === 'page-break-before') && (val === 'page' || val === 'always')) {
      add('强制分页')
    } else if ((prop === 'break-inside' || prop === 'page-break-inside') && val === 'avoid') {
      add('防跨页拆分')
    } else if (prop === 'width' && /%$/.test(val)) {
      add(`宽 ${val}`)
    } else if (prop === 'font-style' && val === 'italic') {
      add('斜体')
    } else if (prop === 'font-weight' && (val === 'bold' || Number(val) >= 600)) {
      add('加粗')
    } else if (prop === 'font-variant' && val.includes('small-caps')) {
      add('小型大写')
    } else if (prop === 'font-size') {
      add(`字号 ${val}`)
    } else if (prop === 'writing-mode' && val.includes('vertical')) {
      add('竖排')
    } else if (prop === 'text-combine-upright') {
      add('纵中横')
    }
  }

  if (hints.length > 0) return hints.slice(0, 3).join(' · ')
  return declarations.slice(0, 2).join('; ')
}

function collectClassDeclarations(
  cleanCss: string,
  map: Map<string, string[]>,
): void {
  let i = 0
  let headerStart = 0

  while (i < cleanCss.length) {
    const ch = cleanCss[i]!
    if (ch === '"' || ch === "'") {
      i = skipCssString(cleanCss, i, ch)
      continue
    }
    if (ch === ';') {
      headerStart = i + 1
      i += 1
      continue
    }
    if (ch !== '{') {
      i += 1
      continue
    }

    const header = cleanCss.slice(headerStart, i).trim()
    let depth = 1
    let cursor = i + 1
    while (cursor < cleanCss.length && depth > 0) {
      const c = cleanCss[cursor]!
      if (c === '"' || c === "'") {
        cursor = skipCssString(cleanCss, cursor, c)
        continue
      }
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      cursor += 1
    }
    const body = cleanCss.slice(i + 1, Math.max(i + 1, cursor - 1))

    if (SKIP_AT_RULE_BLOCKS.test(header)) {
      // Ignore @font-face, @page, @keyframes, etc.
    } else if (NESTED_AT_RULE_BLOCKS.test(header)) {
      collectClassDeclarations(body, map)
    } else if (!header.startsWith('@')) {
      const decls = parseDeclarations(body)
      for (const selectorPart of header.split(',')) {
        const classes = extractClassesFromSelector(selectorPart.trim())
        for (const className of classes) {
          const existing = map.get(className) ?? []
          for (const d of decls) {
            if (!existing.includes(d)) existing.push(d)
          }
          map.set(className, existing)
        }
      }
    }

    headerStart = cursor
    i = cursor
  }
}

/** Extracts CSS class selectors and human-readable declaration summaries from a stylesheet. */
export function extractCssClasses(css: string, sourcePath?: string): CssClassInfo[] {
  const clean = stripCssComments(css)
  const map = new Map<string, string[]>()
  collectClassDeclarations(clean, map)

  const out: CssClassInfo[] = []
  for (const [className, declarations] of map) {
    out.push({
      className,
      ...(sourcePath ? { sourcePath } : {}),
      declarations,
      summary: summarizeCssDeclarations(declarations),
    })
  }
  return out
}

/**
 * Appends any missing semantic utility class rules to a stylesheet without ever overwriting
 * existing user-defined rules of the same class name.
 */
export function ensureUtilityClasses(
  css: string,
  keys: readonly UtilityClassKey[],
): { css: string; addedClasses: string[] } {
  const uniqueKeys = Array.from(new Set(keys))
  if (uniqueKeys.length === 0) return { css, addedClasses: [] }

  const existing = new Set(extractCssClasses(css).map((entry) => entry.className))
  const toAppend: UtilityClassSpec[] = []
  for (const key of uniqueKeys) {
    const spec = UTILITY_CLASS_RULES[key]
    if (!spec) continue
    if (existing.has(spec.className)) continue
    toAppend.push(spec)
  }

  if (toAppend.length === 0) return { css, addedClasses: [] }

  const eol = detectDominantEol(css)
  const block = toAppend.map((spec) => spec.css.replace(/\n/g, eol)).join(`${eol}${eol}`)
  const trimmedEnd = css.replace(/[ \t\r\n]+$/, '')
  const nextCss = trimmedEnd ? `${trimmedEnd}${eol}${eol}${block}${eol}` : `${block}${eol}`

  return {
    css: nextCss,
    addedClasses: toAppend.map((spec) => spec.className),
  }
}

const FONT_EXTENSION = /\.(woff2|woff|otf|ttf)$/i
const FONT_MEDIA_TYPE = /^(?:font\/|application\/(?:font|vnd\.ms-opentype|x-font))/i

/** Lists font asset paths registered in the EPUB manifest or archive. */
export function listBookFontPaths(pkg: EpubPackage, archive: EpubArchive): string[] {
  const paths = new Set<string>()
  for (const item of pkg.manifest) {
    if ((FONT_MEDIA_TYPE.test(item.mediaType) || FONT_EXTENSION.test(item.path)) && archive.entries.has(item.path)) {
      paths.add(item.path)
    }
  }
  for (const path of archive.order) {
    if (FONT_EXTENSION.test(path) && archive.entries.has(path)) {
      paths.add(path)
    }
  }
  return Array.from(paths).sort((a, b) => a.localeCompare(b, 'en'))
}

function cssFontFormatFor(fontPath: string): string {
  const ext = fontPath.slice(fontPath.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'woff2':
      return 'woff2'
    case 'woff':
      return 'woff'
    case 'otf':
      return 'opentype'
    case 'ttf':
      return 'truetype'
    default:
      return 'truetype'
  }
}

export function defaultFontFamilyName(fontPath: string): string {
  const file = fontPath.slice(fontPath.lastIndexOf('/') + 1)
  const stem = file.replace(/\.[^.]+$/, '')
  return stem.replace(/[_-]+/g, ' ').trim() || 'CustomFont'
}

function escapeCssQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Builds a clean EPUB-compatible `@font-face` rule with relative `url(...)` and `format(...)`. */
export function buildFontFaceRule(options: FontFaceOptions): {
  rule: string
  relativeUrl: string
  fontFamily: string
} {
  const relativeUrl = relativePath(dirname(options.cssPath), options.fontPath)
  const fontFamily = options.fontFamily?.trim() || defaultFontFamilyName(options.fontPath)
  const fontWeight = options.fontWeight?.trim() || 'normal'
  const fontStyle = options.fontStyle?.trim() || 'normal'
  const format = cssFontFormatFor(options.fontPath)

  const rule = [
    '@font-face {',
    `  font-family: "${escapeCssQuoted(fontFamily)}";`,
    `  src: url("${escapeCssQuoted(relativeUrl)}") format("${format}");`,
    `  font-weight: ${fontWeight};`,
    `  font-style: ${fontStyle};`,
    '}',
  ].join('\n')

  return { rule, relativeUrl, fontFamily }
}

/** Appends a `@font-face` rule to a CSS file unless the exact font URL is already declared. */
export function appendFontFaceToStylesheet(
  css: string,
  options: FontFaceOptions,
): { css: string; added: boolean; rule: string; fontFamily: string; relativeUrl: string } {
  const { rule, relativeUrl, fontFamily } = buildFontFaceRule(options)
  const escapedUrl = relativeUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const alreadyPresent = new RegExp(`url\\(\\s*["']?${escapedUrl}["']?\\s*\\)`, 'i').test(stripCssComments(css))
  if (alreadyPresent) {
    return { css, added: false, rule, fontFamily, relativeUrl }
  }

  const eol = detectDominantEol(css)
  const normalizedRule = rule.replace(/\n/g, eol)
  const trimmedEnd = css.replace(/[ \t\r\n]+$/, '')
  const nextCss = trimmedEnd ? `${trimmedEnd}${eol}${eol}${normalizedRule}${eol}` : `${normalizedRule}${eol}`
  return { css: nextCss, added: true, rule: normalizedRule, fontFamily, relativeUrl }
}
