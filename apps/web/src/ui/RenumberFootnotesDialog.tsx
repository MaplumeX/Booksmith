import {
  FOOTNOTE_NUMBER_STYLES,
  type FootnoteNumberStyle,
} from '@booksmith/core'
import { useEffect, useState } from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'

export type RenumberFootnoteTarget = 'chapter' | 'book' | 'per-chapter'

export interface RenumberFootnotesDialogProps {
  open: boolean
  initialTarget?: RenumberFootnoteTarget
  hasActiveChapter: boolean
  chapterTitle?: string
  chapterFootnoteCount: number
  bookFootnoteCount: number
  bookChapterCount: number
  onOpenChange: (open: boolean) => void
  onApply: (options: { target: RenumberFootnoteTarget; style: FootnoteNumberStyle }) => void
}

/**
 * Compact Radix Dialog for renumbering footnotes in the active chapter or across the whole book
 * using one of the 4 EPUB 3 numbering styles (`[1]`, `1`, `①`, `*`).
 * See ADR 2026-12-04-epub3-footnote-workflow.
 */
export function RenumberFootnotesDialog({
  open,
  initialTarget = 'book',
  hasActiveChapter,
  chapterTitle,
  chapterFootnoteCount,
  bookFootnoteCount,
  bookChapterCount,
  onOpenChange,
  onApply,
}: RenumberFootnotesDialogProps) {
  const [target, setTarget] = useState<RenumberFootnoteTarget>(
    initialTarget === 'chapter' && !hasActiveChapter ? 'book' : initialTarget,
  )
  const [style, setStyle] = useState<FootnoteNumberStyle>('bracket')

  useEffect(() => {
    if (!open) return
    setTarget(initialTarget === 'chapter' && !hasActiveChapter ? 'book' : initialTarget)
  }, [open, initialTarget, hasActiveChapter])

  const selectedStyle = FOOTNOTE_NUMBER_STYLES.find((s) => s.id === style) ?? FOOTNOTE_NUMBER_STYLES[0]!
  const affectedCount = target === 'chapter' ? chapterFootnoteCount : bookFootnoteCount

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="重排脚注编号"
      title="重排脚注编号"
      description="按文档顺序重新整理脚注上标与文末回跳编号，并保留原有样式与保护节点。应用后可通过提示条一键撤销。"
      className="footnote-renumber-dialog"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={affectedCount === 0}
            onClick={() => {
              onApply({ target, style })
              onOpenChange(false)
            }}
          >
            应用重编号
          </Button>
        </>
      }
    >
      <div className="footnote-dialog-body">
        <div className="footnote-dialog-section">
          <span className="footnote-dialog-label">重排范围</span>
          <div className="footnote-option-grid" role="radiogroup" aria-label="重排范围">
            {hasActiveChapter ? (
              <button
                type="button"
                role="radio"
                aria-checked={target === 'chapter'}
                className={`footnote-option-card${target === 'chapter' ? ' on' : ''}`}
                onClick={() => setTarget('chapter')}
              >
                <span className="footnote-option-title">仅当前章</span>
                <span className="footnote-option-sub">
                  {chapterTitle ? `${chapterTitle} · ` : ''}
                  {chapterFootnoteCount} 处脚注
                </span>
              </button>
            ) : null}
            <button
              type="button"
              role="radio"
              aria-checked={target === 'book'}
              className={`footnote-option-card${target === 'book' ? ' on' : ''}`}
              onClick={() => setTarget('book')}
            >
              <span className="footnote-option-title">全书连续编号</span>
              <span className="footnote-option-sub">
                跨 {bookChapterCount} 章连续递增（共 {bookFootnoteCount} 处）
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={target === 'per-chapter'}
              className={`footnote-option-card${target === 'per-chapter' ? ' on' : ''}`}
              onClick={() => setTarget('per-chapter')}
            >
              <span className="footnote-option-title">全书按章从 1 编号</span>
              <span className="footnote-option-sub">每章独立从 1 重新起编</span>
            </button>
          </div>
        </div>

        <div className="footnote-dialog-section">
          <span className="footnote-dialog-label">编号风格</span>
          <div className="footnote-style-grid" role="radiogroup" aria-label="脚注编号风格">
            {FOOTNOTE_NUMBER_STYLES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={style === item.id}
                className={`footnote-style-chip${style === item.id ? ' on' : ''}`}
                onClick={() => setStyle(item.id)}
              >
                <span className="footnote-style-example">{item.example}</span>
                <span className="footnote-style-name">{item.label}</span>
              </button>
            ))}
          </div>
        </div>

        <p className="footnote-dialog-summary">
          {affectedCount > 0
            ? `将按「${selectedStyle.example} ${selectedStyle.label}」重排 ${affectedCount} 处脚注。`
            : '所选范围内暂未检测到脚注。'}
        </p>
      </div>
    </Dialog>
  )
}
