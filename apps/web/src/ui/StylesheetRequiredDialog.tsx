import { CSS_PRESETS, getCssPreset, type CssPresetId } from '@booksmith/core'
import { FileCode2, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { basename } from '../state/bookStore'
import { Button } from './Button'
import { Dialog } from './Dialog'

interface StylesheetRequiredDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  chapterPath: string
  actionLabel: string
  existingStylesheets: string[]
  chapterCount: number
  onCreatePresetAndLink: (preset: CssPresetId, applyToAllChapters: boolean) => void
  onLinkExisting: (cssPath: string, applyToAllChapters: boolean) => void
}

/**
 * Lightweight guidance modal shown when a user applies a CSS utility class typesetting action
 * on a chapter that has no linked stylesheet yet. Never mutates OPF or `<head>` silently.
 * See ADR 2026-12-04-editor-typesetting-and-style-workflow.
 */
export function StylesheetRequiredDialog({
  open,
  onOpenChange,
  chapterPath,
  actionLabel,
  existingStylesheets,
  chapterCount,
  onCreatePresetAndLink,
  onLinkExisting,
}: StylesheetRequiredDialogProps) {
  const [mode, setMode] = useState<'preset' | 'existing'>('preset')
  const [preset, setPreset] = useState<CssPresetId>('modern-zh')
  const [selectedExisting, setSelectedExisting] = useState('')
  const [applyToAll, setApplyToAll] = useState(false)

  useEffect(() => {
    if (!open) return
    setMode(existingStylesheets.length > 0 ? 'existing' : 'preset')
    setPreset('modern-zh')
    setSelectedExisting(existingStylesheets[0] ?? '')
    setApplyToAll(false)
  }, [open, existingStylesheets])

  const handleConfirm = () => {
    if (mode === 'existing' && selectedExisting) {
      onLinkExisting(selectedExisting, applyToAll)
    } else {
      onCreatePresetAndLink(preset, applyToAll)
    }
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="为章节关联样式表"
      title={`应用「${actionLabel}」需要关联样式表`}
      description={`当前章节 ${basename(chapterPath)} 尚未关联任何 CSS 样式表。Booksmith 使用干净的语义 CSS 类落盘排版规则，请先选择一份样式表：`}
      className="stylesheet-required-dialog"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={mode === 'existing' && !selectedExisting}
            onClick={handleConfirm}
          >
            {mode === 'existing' ? '关联并应用排版' : '创建预设并应用排版'}
          </Button>
        </>
      }
    >
      <div className="stylesheet-required-body">
        {existingStylesheets.length > 0 ? (
          <div className="segmented stylesheet-required-tabs" role="tablist" aria-label="样式表来源">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'existing'}
              className={`seg-btn${mode === 'existing' ? ' on' : ''}`}
              onClick={() => setMode('existing')}
            >
              <FileCode2 size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>使用书内已有 CSS</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'preset'}
              className={`seg-btn${mode === 'preset' ? ' on' : ''}`}
              onClick={() => setMode('preset')}
            >
              <Sparkles size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>新建出版级预设</span>
            </button>
          </div>
        ) : null}

        {mode === 'existing' && existingStylesheets.length > 0 ? (
          <label className="panel-field">
            <span>选择书内样式表</span>
            <select
              value={selectedExisting}
              onChange={(event) => setSelectedExisting(event.target.value)}
            >
              {existingStylesheets.map((cssPath) => (
                <option key={cssPath} value={cssPath}>
                  {basename(cssPath)} ({cssPath})
                </option>
              ))}
            </select>
            <span className="stylesheets-preset-desc">
              若所选样式表缺少对应工具类规则，会自动补齐到文件末尾且不覆盖已有规则。
            </span>
          </label>
        ) : (
          <label className="panel-field">
            <span>选择出版级 CSS 预设</span>
            <select
              value={preset}
              onChange={(event) => setPreset(event.target.value as CssPresetId)}
            >
              {CSS_PRESETS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <span className="stylesheets-preset-desc">{getCssPreset(preset).description}</span>
          </label>
        )}

        {chapterCount > 1 ? (
          <label className="stylesheet-required-checkbox">
            <input
              type="checkbox"
              checked={applyToAll}
              onChange={(event) => setApplyToAll(event.target.checked)}
            />
            <span>同时关联到全书所有章节（共 {chapterCount} 章）</span>
          </label>
        ) : null}
      </div>
    </Dialog>
  )
}
