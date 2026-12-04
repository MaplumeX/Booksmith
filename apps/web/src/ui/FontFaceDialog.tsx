import { buildFontFaceRule, defaultFontFamilyName, type FontFaceOptions } from '@booksmith/core'
import { FileCode2, Plus, Type } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { basename } from '../state/bookStore'
import { Button } from './Button'
import { Dialog } from './Dialog'

interface FontFaceDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  fonts: string[]
  stylesheets: string[]
  initialFontPath?: string | null
  initialStylesheetPath?: string | null
  onApply: (options: FontFaceOptions) => { added: boolean; error?: string }
  onCreateStylesheet?: () => { path: string } | { error: string }
}

/**
 * Generates and appends a standard `@font-face` CSS rule for an imported book font.
 * See ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */
export function FontFaceDialog({
  open,
  onOpenChange,
  fonts,
  stylesheets,
  initialFontPath,
  initialStylesheetPath,
  onApply,
  onCreateStylesheet,
}: FontFaceDialogProps) {
  const [fontPath, setFontPath] = useState('')
  const [cssPath, setCssPath] = useState('')
  const [fontFamily, setFontFamily] = useState('')
  const [fontWeight, setFontWeight] = useState('normal')
  const [fontStyle, setFontStyle] = useState('normal')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const pickedFont =
      initialFontPath && fonts.includes(initialFontPath) ? initialFontPath : (fonts[0] ?? '')
    const pickedCss =
      initialStylesheetPath && stylesheets.includes(initialStylesheetPath)
        ? initialStylesheetPath
        : (stylesheets[0] ?? '')
    setFontPath(pickedFont)
    setCssPath(pickedCss)
    setFontFamily(pickedFont ? defaultFontFamilyName(pickedFont) : '')
    setFontWeight('normal')
    setFontStyle('normal')
    setError(null)
  }, [open, initialFontPath, initialStylesheetPath, fonts, stylesheets])

  const preview = useMemo(() => {
    if (!fontPath || !cssPath) return null
    return buildFontFaceRule({ cssPath, fontPath, fontFamily, fontWeight, fontStyle })
  }, [cssPath, fontPath, fontFamily, fontWeight, fontStyle])

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!fontPath) {
      setError('请先选择一个字体文件。')
      return
    }
    if (!cssPath) {
      setError('请先选择或新建一个目标 CSS 样式表。')
      return
    }
    if (!fontFamily.trim()) {
      setError('请输入 font-family 名称。')
      return
    }
    const res = onApply({
      cssPath,
      fontPath,
      fontFamily: fontFamily.trim(),
      fontWeight,
      fontStyle,
    })
    if (res.error) {
      setError(res.error)
      return
    }
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="生成字体声明"
      title="生成 @font-face 字体声明"
      description="自动计算相对路径与字体格式，将规范的 @font-face 规则追加到指定样式表。"
      className="font-face-dialog"
      footer={
        fonts.length > 0 && stylesheets.length > 0 ? (
          <>
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button variant="primary" type="submit" form="font-face-form">
              写入样式表
            </Button>
          </>
        ) : (
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        )
      }
    >
      {fonts.length === 0 ? (
        <div className="structure-empty">
          <Type size={20} strokeWidth={1.6} aria-hidden="true" />
          <p className="structure-empty-title">这本书还没有字体文件</p>
          <p className="structure-empty-desc">
            先点击顶部「加资源」导入 .woff2 / .woff / .otf / .ttf 字体，再生成 @font-face 声明。
          </p>
        </div>
      ) : stylesheets.length === 0 ? (
        <div className="structure-empty">
          <FileCode2 size={20} strokeWidth={1.6} aria-hidden="true" />
          <p className="structure-empty-title">还没有可写入的 CSS 样式表</p>
          <p className="structure-empty-desc">先新建一份样式表，再把字体声明写入其中。</p>
          {onCreateStylesheet ? (
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => {
                const created = onCreateStylesheet()
                if ('error' in created) {
                  setError(created.error)
                } else {
                  setCssPath(created.path)
                  setError(null)
                }
              }}
            >
              <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>新建样式表</span>
            </Button>
          ) : null}
          {error ? <p className="banner banner-error">{error}</p> : null}
        </div>
      ) : (
        <form id="font-face-form" className="font-face-form" onSubmit={handleSubmit}>
          <label className="panel-field">
            <span>书内字体文件</span>
            <select
              value={fontPath}
              onChange={(event) => {
                const next = event.target.value
                setFontPath(next)
                setFontFamily(defaultFontFamilyName(next))
                setError(null)
              }}
            >
              {fonts.map((p) => (
                <option key={p} value={p}>
                  {basename(p)} ({p})
                </option>
              ))}
            </select>
          </label>

          <label className="panel-field">
            <span>写入目标样式表</span>
            <select
              value={cssPath}
              onChange={(event) => {
                setCssPath(event.target.value)
                setError(null)
              }}
            >
              {stylesheets.map((p) => (
                <option key={p} value={p}>
                  {basename(p)} ({p})
                </option>
              ))}
            </select>
          </label>

          <label className="panel-field">
            <span>字体名称（font-family）</span>
            <input
              type="text"
              placeholder="例如 思源宋体 或 BookSerif"
              value={fontFamily}
              onChange={(event) => {
                setFontFamily(event.target.value)
                setError(null)
              }}
            />
          </label>

          <div className="font-face-grid">
            <label className="panel-field">
              <span>字重（font-weight）</span>
              <select value={fontWeight} onChange={(event) => setFontWeight(event.target.value)}>
                <option value="normal">normal (400)</option>
                <option value="500">500</option>
                <option value="600">600</option>
                <option value="bold">bold (700)</option>
                <option value="300">300</option>
              </select>
            </label>
            <label className="panel-field">
              <span>字形（font-style）</span>
              <select value={fontStyle} onChange={(event) => setFontStyle(event.target.value)}>
                <option value="normal">normal（常规）</option>
                <option value="italic">italic（斜体）</option>
              </select>
            </label>
          </div>

          {preview ? (
            <div className="panel-field">
              <span>生成预览</span>
              <pre className="font-face-preview">{preview.rule}</pre>
            </div>
          ) : null}

          {error ? <p className="banner banner-error">{error}</p> : null}
        </form>
      )}
    </Dialog>
  )
}
