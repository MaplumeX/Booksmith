import { createEmptyEpub, unzipArchive, zipArchive } from '../packages/core/src/index'
import { expect, request as playwrightRequest, test, type Page } from '@playwright/test'
import { API, E2E_EMAIL, E2E_PASSWORD, expectLoggedIn, login, resetLibrary } from './helpers'

async function seedBlankBook(twoChapters = false): Promise<string> {
  await resetLibrary()
  const context = await playwrightRequest.newContext({ baseURL: API })
  const res = await context.post('/api/auth/login', {
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  })
  if (!res.ok()) throw new Error(`blank book login failed: ${res.status()}`)
  let bytes = createEmptyEpub({ title: '脚注工作流测试书' })
  if (twoChapters) {
    const archive = unzipArchive(bytes)
    const ch2Path = 'EPUB/text/ch002.xhtml'
    const ch2Xhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">\n<head><meta charset="utf-8"/><title>第二章</title></head>\n<body>\n<h1>第二章</h1>\n<p>第二章正文内容。</p>\n</body>\n</html>\n`
    archive.entries.set(ch2Path, new TextEncoder().encode(ch2Xhtml))
    archive.order.push(ch2Path)
    const opfPath = 'EPUB/content.opf'
    const opf = new TextDecoder()
      .decode(archive.entries.get(opfPath)!)
      .replace(
        '</manifest>',
        '  <item id="ch002" href="text/ch002.xhtml" media-type="application/xhtml+xml"/>\n  </manifest>',
      )
      .replace('</spine>', '  <itemref idref="ch002"/>\n  </spine>')
    archive.entries.set(opfPath, new TextEncoder().encode(opf))
    bytes = zipArchive(archive)
  }
  const upload = await context.post('/api/books', {
    headers: { 'content-type': 'application/epub+zip' },
    data: Buffer.from(bytes),
  })
  if (!upload.ok()) throw new Error(`blank book upload failed: ${upload.status()} ${await upload.text()}`)
  const body = (await upload.json()) as { book: { id: string } }
  await context.dispose()
  return body.book.id
}

async function openFile(page: Page, bookId: string, filename: string) {
  await login(page)
  await expectLoggedIn(page)
  await page.goto(`/books/${bookId}`)
  await expect(page.getByLabel('书籍文件')).toBeVisible()
  await page.getByRole('button', { name: filename, exact: true }).click()
  await expect(page.locator('.tab.on')).toContainText(filename)
}

test('blank book footnote insertion auto-adds xmlns:epub, edits body in place, and persists across reload', async ({
  page,
}) => {
  const bookId = await seedBlankBook()
  await openFile(page, bookId, 'ch001.xhtml')

  // Confirm initial blank chapter has no xmlns:epub
  await expect(page.locator('.cm-content')).not.toContainText('xmlns:epub')

  // Switch to WYSIWYG and insert a footnote via the "+" insert popover
  await page.getByRole('button', { name: '可视化', exact: true }).click()
  const frame = page.frameLocator('.wysiwyg-frame')
  const firstPara = frame.locator('p').first()
  await expect(firstPara).toContainText('从这里开始写。')
  await firstPara.click()

  await page.getByRole('button', { name: '插入排版元素', exact: true }).click()
  await page.getByRole('button', { name: '插入脚注', exact: true }).click()

  const insertForm = page.locator('.wysiwyg-footnote-popover')
  await expect(insertForm).toBeVisible()
  await insertForm.locator('input[type="text"]').fill('初版注释正文')
  await insertForm.getByRole('button', { name: '插入脚注', exact: true }).click()

  // Both superscript reference and bottom footnote definition appear
  const noteref = frame.locator('a[href^="#fn"]').first()
  await expect(noteref).toHaveText('[1]')
  await expect(frame.locator('section.footnotes')).toContainText('初版注释正文')

  // Switch to Code mode to verify strict EPUB 3 markup and auto-added xmlns:epub
  await page.getByRole('button', { name: '代码', exact: true }).click()
  const codeText = (await page.locator('.cm-content').textContent()) ?? ''
  expect(codeText).toContain('xmlns:epub="http://www.idpf.org/2007/ops"')
  expect(codeText).toContain('epub:type="noteref"')
  expect(codeText).toContain('epub:type="footnote"')

  // Switch back to WYSIWYG (proves strict XML check passes with zero errors)
  await page.getByRole('button', { name: '可视化', exact: true }).click()
  await expect(page.locator('.wysiwyg-error-banner')).toHaveCount(0)

  // Click the [1] superscript to open inline footnote editing context bar
  await frame.locator('a[href^="#fn"]').first().click()
  const ctxBar = page.locator('.wysiwyg-context-footnote')
  await expect(ctxBar).toBeVisible()
  await expect(ctxBar).toContainText('脚注 [1]')

  const bodyInput = ctxBar.getByLabel('脚注正文内容')
  await expect(bodyInput).toHaveValue('初版注释正文')
  await bodyInput.fill('修订后的脚注说明')
  await ctxBar.getByRole('button', { name: '保存注释', exact: true }).click()

  await expect(frame.locator('section.footnotes')).toContainText('修订后的脚注说明')

  // Save & reload to verify persistence
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.locator('.statusbar')).toContainText('未修改')

  await page.reload()
  await expect(page.getByLabel('书籍文件')).toBeVisible()
  await page.getByRole('button', { name: 'ch001.xhtml', exact: true }).click()
  await page.getByRole('button', { name: '可视化', exact: true }).click()
  await expect(frame.locator('section.footnotes')).toContainText('修订后的脚注说明')
})

test('safely removes footnote references with opt-in definition deletion', async ({ page }) => {
  const bookId = await seedBlankBook()
  await openFile(page, bookId, 'ch001.xhtml')
  await page.getByRole('button', { name: '可视化', exact: true }).click()

  const frame = page.frameLocator('.wysiwyg-frame')
  const firstPara = frame.locator('p').first()
  await expect(firstPara).toBeVisible()

  // Insert first footnote
  await firstPara.click()
  await page.getByRole('button', { name: '插入排版元素', exact: true }).click()
  await page.getByRole('button', { name: '插入脚注', exact: true }).click()
  await page.locator('.wysiwyg-footnote-popover input[type="text"]').fill('保留正文注释')
  await page.locator('.wysiwyg-footnote-popover').getByRole('button', { name: '插入脚注', exact: true }).click()

  // Insert second footnote
  await firstPara.click()
  await page.getByRole('button', { name: '插入排版元素', exact: true }).click()
  await page.getByRole('button', { name: '插入脚注', exact: true }).click()
  await page.locator('.wysiwyg-footnote-popover input[type="text"]').fill('联动删除注释')
  await page.locator('.wysiwyg-footnote-popover').getByRole('button', { name: '插入脚注', exact: true }).click()

  await expect(frame.locator('section.footnotes')).toContainText('保留正文注释')
  await expect(frame.locator('section.footnotes')).toContainText('联动删除注释')

  // Remove first reference WITHOUT checking linked deletion -> definition remains
  await frame.locator('a[href^="#fn"]', { hasText: '[1]' }).click()
  await page.locator('.wysiwyg-context-footnote').getByRole('button', { name: '移除引用', exact: true }).click()
  const removePopover = page.locator('.footnote-remove-popover')
  await expect(removePopover).toBeVisible()
  await expect(removePopover.locator('input[type="checkbox"]')).not.toBeChecked()
  await removePopover.getByRole('button', { name: '确认移除', exact: true }).click()

  await expect(frame.locator('a[href^="#fn"]', { hasText: '[1]' })).toHaveCount(0)
  await expect(frame.locator('section.footnotes')).toContainText('保留正文注释')

  // Remove second reference WITH linked deletion checked -> both ref & definition removed
  await frame.locator('a[href^="#fn"]', { hasText: '[2]' }).click()
  await page.locator('.wysiwyg-context-footnote').getByRole('button', { name: '移除引用', exact: true }).click()
  await expect(removePopover).toBeVisible()
  await removePopover.locator('input[type="checkbox"]').check()
  await removePopover.getByRole('button', { name: '确认移除', exact: true }).click()

  await expect(frame.locator('a[href^="#fn"]', { hasText: '[2]' })).toHaveCount(0)
  await expect(frame.locator('section.footnotes')).not.toContainText('联动删除注释')
  await expect(frame.locator('section.footnotes')).toContainText('保留正文注释')
})

test('renumbers footnotes continuously across chapters in circled style and reverts via structure undo', async ({
  page,
}) => {
  const bookId = await seedBlankBook(true)
  await openFile(page, bookId, 'ch001.xhtml')

  // Place caret inside <body> in ch001 and insert footnote via CodeToolbar
  const cmContent = page.locator('.cm-content')
  await cmContent.locator('.cm-line', { hasText: '从这里开始写。' }).first().click()
  await page.getByRole('button', { name: '插入脚注', exact: true }).click()
  await page.locator('.code-popover input[type="text"]').fill('第一章测试注释')
  await page.locator('.code-popover').getByRole('button', { name: '插入脚注', exact: true }).click()
  await expect(cmContent).toContainText('epub:type="noteref"')
  await expect(cmContent).toContainText('>[1]</a>')

  // Open ch002 and insert another footnote via CodeToolbar
  await page.getByRole('button', { name: 'ch002.xhtml', exact: true }).click()
  await expect(page.locator('.tab.on')).toContainText('ch002.xhtml')
  await cmContent.locator('.cm-line', { hasText: '第二章正文内容。' }).first().click()
  await page.getByRole('button', { name: '插入脚注', exact: true }).click()
  await page.locator('.code-popover input[type="text"]').fill('第二章测试注释')
  await page.locator('.code-popover').getByRole('button', { name: '插入脚注', exact: true }).click()
  await expect(cmContent).toContainText('epub:type="noteref"')
  await expect(cmContent).toContainText('>[1]</a>')

  // Open CommandPalette -> 重排全书脚注编号
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByRole('dialog', { name: '命令面板' })
  await palette.getByLabel('搜索命令').fill('重排全书脚注编号')
  await palette.getByRole('option', { name: /重排全书脚注编号/ }).click()

  const renumberDialog = page.getByRole('dialog', { name: '重排脚注编号' })
  await expect(renumberDialog).toBeVisible()
  await renumberDialog.getByRole('radio', { name: /全书连续编号/ }).click()
  await renumberDialog.getByRole('radio', { name: /带圈数字/ }).click()
  await renumberDialog.getByRole('button', { name: '应用重编号', exact: true }).click()
  await expect(renumberDialog).toHaveCount(0)

  // ch002 (active) should now have ②
  const toast = page.locator('.structure-toast')
  await expect(toast).toBeVisible()
  await expect(toast).toContainText('重排全书')
  await expect(cmContent).toContainText('>②</a>')

  // Switch to ch001 and verify ①
  await page.getByRole('button', { name: 'ch001.xhtml', exact: true }).click()
  await expect(cmContent).toContainText('>①</a>')

  // Click Undo on the structure toast -> both chapters revert to [1]
  await toast.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(cmContent).toContainText('>[1]</a>')

  await page.getByRole('button', { name: 'ch002.xhtml', exact: true }).click()
  await expect(cmContent).toContainText('>[1]</a>')
})
