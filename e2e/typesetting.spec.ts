import { expect, test, type Page } from '@playwright/test'
import { expectLoggedIn, login, seedBook } from './helpers'

let bookId: string

test.beforeEach(async () => {
  bookId = await seedBook()
})

async function openChapter(page: Page, file: string) {
  await login(page)
  await expectLoggedIn(page)
  await page.goto(`/books/${bookId}`)
  await expect(page.getByLabel('书籍文件')).toBeVisible()
  await page.getByRole('button', { name: file, exact: true }).click()
  await expect(page.locator('.tab.on')).toContainText(file)
}

test('sanitizes external HTML on paste in WYSIWYG mode without leaking inline styles or scripts', async ({
  page,
}) => {
  await openChapter(page, 'ch003.xhtml')
  await page.getByRole('button', { name: '可视化', exact: true }).click()

  const frame = page.frameLocator('.wysiwyg-frame')
  const firstPara = frame.locator('p').first()
  await expect(firstPara).toBeVisible()
  await firstPara.click()

  await frame.locator('body').evaluate((body) => {
    const dt = new DataTransfer()
    dt.setData(
      'text/html',
      '<p class="MsoNormal" style="color:red; font-family:Calibri;"><script>window.__xss=1</script><b>净化粗体</b>与<i>净化斜体</i>与<s>净化删除</s></p>',
    )
    dt.setData('text/plain', '净化粗体与净化斜体与净化删除')
    const evt = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
    body.dispatchEvent(evt)
  })

  await expect(frame.locator('body')).toContainText('净化粗体')

  await page.getByRole('button', { name: '代码', exact: true }).click()
  const code = (await page.locator('.cm-content').textContent()) ?? ''
  expect(code).toContain('<strong>净化粗体</strong>')
  expect(code).toContain('<em>净化斜体</em>')
  expect(code).toContain('<del>净化删除</del>')
  expect(code).not.toContain('MsoNormal')
  expect(code).not.toContain('font-family:Calibri')
  expect(code).not.toContain('<script>')
})

test('applies alignment, class picker, lists, and auto-appends missing utility rules to linked CSS', async ({
  page,
}) => {
  await openChapter(page, 'ch003.xhtml')
  await page.getByRole('button', { name: '可视化', exact: true }).click()

  const frame = page.frameLocator('.wysiwyg-frame')
  const firstPara = frame.locator('p').first()
  await expect(firstPara).toBeVisible()
  await firstPara.click()

  // Apply center alignment -> auto-appends `.align-center` to stylesheet1.css
  await page.getByRole('button', { name: '对齐与缩进', exact: true }).click()
  await page.getByRole('button', { name: '居中对齐', exact: true }).click()

  await expect(firstPara).toHaveClass(/align-center/)

  // Class picker shows active `.align-center` chip
  await page.getByRole('button', { name: '样式类', exact: true }).click()
  await expect(page.locator('.class-active-chip', { hasText: '.align-center' })).toBeVisible()
  await page.keyboard.press('Escape')

  // Convert paragraph to unordered list and verify in code mode
  await page.getByRole('button', { name: '无序列表', exact: true }).click()
  await expect(frame.locator('ul li').first()).toBeVisible()

  // Verify stylesheet1.css received the `.align-center` rule automatically
  await page.getByRole('button', { name: 'stylesheet1.css', exact: true }).click()
  await expect(page.locator('.cm-content')).toContainText('.align-center')
  await expect(page.locator('.cm-content')).toContainText('text-align: center;')
})

test('guides unlinked chapter through StylesheetRequiredDialog to create preset CSS and apply alignment', async ({
  page,
}) => {
  await openChapter(page, 'ch003.xhtml')

  // Unlink existing stylesheet via CommandPalette -> LinkStylesheetsDialog
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByRole('dialog', { name: '命令面板' })
  await palette.getByLabel('搜索命令').fill('关联样式表')
  await palette.getByRole('option', { name: /为当前章关联样式表/ }).click()

  const linkDialog = page.getByRole('dialog', { name: '关联样式表' })
  await expect(linkDialog).toBeVisible()
  await linkDialog.locator('input[type="checkbox"]').first().uncheck()
  await linkDialog.getByRole('button', { name: '应用样式表' }).click()

  // Switch to WYSIWYG and try applying center alignment -> triggers StylesheetRequiredDialog
  await page.getByRole('button', { name: '可视化', exact: true }).click()
  const frame = page.frameLocator('.wysiwyg-frame')
  const firstPara = frame.locator('p').first()
  await expect(firstPara).toBeVisible()
  await firstPara.click()

  await page.getByRole('button', { name: '对齐与缩进', exact: true }).click()
  await page.getByRole('button', { name: '居中对齐', exact: true }).click()

  const guide = page.getByRole('dialog', { name: '为章节关联样式表' })
  await expect(guide).toBeVisible()
  await guide.getByRole('tab', { name: /新建出版级预设/ }).click()
  await guide.getByRole('button', { name: '创建预设并应用排版' }).click()
  await expect(guide).toHaveCount(0)

  await expect(firstPara).toHaveClass(/align-center/)
})

test('supports image width presets and figure caption editing in WYSIWYG image context bar', async ({
  page,
}) => {
  await openChapter(page, 'cover.xhtml')
  await page.getByRole('button', { name: '可视化', exact: true }).click()

  const frame = page.frameLocator('.wysiwyg-frame')
  const img = frame.locator('img').first()
  await expect(img).toBeVisible()
  await img.click()

  const bar = page.locator('.wysiwyg-context-bar')
  await expect(bar.locator('.wysiwyg-image-meta')).toBeVisible()
  await bar.getByRole('button', { name: '80%', exact: true }).click()

  // cover.xhtml may not link a stylesheet yet; if guide opens, link existing stylesheet
  const guide = page.getByRole('dialog', { name: '为章节关联样式表' })
  if (await guide.isVisible()) {
    await guide.getByRole('button', { name: /应用排版/ }).click()
    await expect(guide).toHaveCount(0)
  }

  await expect(img).toHaveClass(/img-w80/)

  await bar.getByRole('button', { name: '添加图注' }).click()
  const capInput = page.getByPlaceholder('输入图片说明文字')
  await expect(capInput).toBeVisible()
  await capInput.fill('封面插图说明')
  await page.getByRole('button', { name: '保存图注' }).click()

  await page.getByRole('button', { name: '代码', exact: true }).click()
  const code = (await page.locator('.cm-content').textContent()) ?? ''
  expect(code).toContain('<figure class="figure-block">')
  expect(code).toContain('class="img-w80"')
  expect(code).toContain('<figcaption>封面插图说明</figcaption>')
})

test('inserts basic table skeleton and offers CSS class autocomplete in Code mode', async ({ page }) => {
  await openChapter(page, 'ch003.xhtml')

  // Focus a paragraph line inside <body> before inserting table skeleton so XML stays well-formed
  const firstParaLine = page.locator('.cm-line', { hasText: '<p' }).first()
  await firstParaLine.click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')

  await page.getByRole('button', { name: '对齐与段落排版', exact: true }).click()
  await page.getByRole('button', { name: '基础表格' }).click()
  await expect(page.locator('.cm-content')).toContainText('<table>')
  await expect(page.locator('.cm-content')).toContainText('<thead>')

  // Create a preset stylesheet and link it so class autocomplete has rich classes
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByRole('dialog', { name: '命令面板' })
  await palette.getByLabel('搜索命令').fill('关联样式表')
  await palette.getByRole('option', { name: /为当前章关联样式表/ }).click()
  const linkDialog = page.getByRole('dialog', { name: '关联样式表' })
  await linkDialog.getByRole('button', { name: '新建样式表' }).click()
  await linkDialog.getByRole('button', { name: '创建', exact: true }).click()
  await linkDialog.getByRole('button', { name: '应用样式表' }).click()

  // Trigger EPUB class completion inside `class="`
  await firstParaLine.click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('<p class="align')
  await page.keyboard.press('Control+Space')
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible()
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('align-center')
})
