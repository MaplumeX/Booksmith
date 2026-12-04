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

test('renders the chapter inside the preview frame', async ({ page }) => {
  await openChapter(page, 'ch003.xhtml')
  const frame = page.frameLocator('.preview-frame')
  await expect(frame.locator('body')).toContainText('序言')
})

test('applies the book stylesheet to the preview', async ({ page }) => {
  await openChapter(page, 'ch003.xhtml')
  const frame = page.frameLocator('.preview-frame')
  const margin = await frame.locator('body').evaluate((body) => getComputedStyle(body).margin)
  // stylesheet1.css sets body { margin: 5% }
  expect(margin).not.toBe('0px')
  expect(parseFloat(margin)).toBeGreaterThan(0)
})

test('renders MathML as real boxes', async ({ page }) => {
  await openChapter(page, 'ch010.xhtml')
  const frame = page.frameLocator('.preview-frame')
  const math = frame.locator('math').first()
  await expect(math).toBeVisible()
  const box = await math.boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(4)
  expect(box?.height ?? 0).toBeGreaterThan(4)
  const scrollableMathCount = await frame.locator('math').evaluateAll((els) =>
    els.filter((el) => {
      const style = getComputedStyle(el)
      return style.overflowY !== 'visible' || style.overflowX !== 'visible'
    }).length,
  )
  expect(scrollableMathCount).toBe(0)
})

test('loads images from the book archive', async ({ page }) => {
  await openChapter(page, 'cover.xhtml')
  const frame = page.frameLocator('.preview-frame')
  const image = frame.locator('img').first()
  await expect(image).toBeVisible()
  await expect
    .poll(async () => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0)
})

test('patches preview in place on code edits and save without reloading the iframe or styles', async ({ page }) => {
  await openChapter(page, 'ch003.xhtml')
  const frame = page.frameLocator('.preview-frame')
  await expect(frame.locator('body')).toContainText('序言')

  await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    const win = iframe.contentWindow as unknown as Record<string, unknown>
    const doc = iframe.contentDocument!
    win.__previewSessionId = 'stable-preview'
    win.__initialStyle = doc.head.querySelector('style')
    win.__initialHeading = doc.body.querySelector('h1')
  })

  // Edit in code mode (multiple keystrokes after already dirty) and verify live preview updates in place.
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('<p>无闪烁实时预览测试</p>')

  await expect(frame.locator('body')).toContainText('无闪烁实时预览测试')

  const afterEdit = await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    const win = iframe.contentWindow as unknown as Record<string, unknown>
    const doc = iframe.contentDocument!
    return {
      sameWindow: win.__previewSessionId === 'stable-preview',
      sameStyle: doc.head.querySelector('style') === win.__initialStyle,
      sameHeading: doc.body.querySelector('h1') === win.__initialHeading,
    }
  })
  expect(afterEdit).toEqual({ sameWindow: true, sameStyle: true, sameHeading: true })

  // Save and verify the preview iframe still did not reload.
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.locator('.appbar-meta')).toHaveText('v2')
  await expect(page.locator('.statusbar')).toContainText('未修改')

  const afterSave = await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    const win = iframe.contentWindow as unknown as Record<string, unknown>
    const doc = iframe.contentDocument!
    return {
      sameWindow: win.__previewSessionId === 'stable-preview',
      sameStyle: doc.head.querySelector('style') === win.__initialStyle,
      sameHeading: doc.body.querySelector('h1') === win.__initialHeading,
    }
  })
  expect(afterSave).toEqual({ sameWindow: true, sameStyle: true, sameHeading: true })
})

test('applies reader baseline styles and adapts hardcoded grey quotes in dark mode without reloading iframe', async ({
  page,
}) => {
  await openChapter(page, 'ch003.xhtml')
  const frame = page.frameLocator('.preview-frame')
  await expect(frame.locator('body')).toContainText('序言')

  await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    ;(iframe.contentWindow as unknown as Record<string, unknown>).__previewSessionId = 'theme-stable'
  })

  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.insertText(
    '<blockquote id="base-quote"><p>基线引用</p></blockquote>' +
      '<blockquote id="grey-quote" style="color: #555; background: #f5f5f5;"><p>灰字引用</p></blockquote>' +
      '<pre><code>let x = 1;</code></pre>' +
      '<table><tr><th>列</th></tr><tr><td>值</td></tr></table>',
  )

  await expect(frame.locator('#base-quote')).toBeVisible()
  const lightMetrics = await frame.locator('body').evaluate(() => {
    const baseQuote = getComputedStyle(document.getElementById('base-quote')!)
    const greyQuote = getComputedStyle(document.getElementById('grey-quote')!)
    const pre = getComputedStyle(document.querySelector('pre')!)
    const th = getComputedStyle(document.querySelector('th')!)
    return {
      quoteBg: baseQuote.backgroundColor,
      quoteBorderLeft: baseQuote.borderLeftWidth,
      baseMarginBottom: baseQuote.marginBottom,
      baseBottomRightRadius: baseQuote.borderBottomRightRadius,
      greyMarginTop: greyQuote.marginTop,
      greyTopRightRadius: greyQuote.borderTopRightRadius,
      preBg: pre.backgroundColor,
      thBg: th.backgroundColor,
    }
  })
  expect(lightMetrics.quoteBg).toBe('rgb(244, 244, 246)')
  expect(lightMetrics.quoteBorderLeft).toBe('3px')
  // Adjacent blockquotes stitch seamlessly without an inter-card gap or seam corner radius.
  expect(lightMetrics.baseMarginBottom).toBe('0px')
  expect(lightMetrics.baseBottomRightRadius).toBe('0px')
  expect(lightMetrics.greyMarginTop).toBe('0px')
  expect(lightMetrics.greyTopRightRadius).toBe('0px')
  expect(lightMetrics.preBg).toBe('rgb(244, 244, 246)')
  expect(lightMetrics.thBg).toBe('rgb(244, 244, 246)')

  // Switch to dark theme and confirm both baseline and hardcoded inline quote colors adapt cleanly.
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '应用设置' })
  await dialog.getByRole('radio', { name: /深色/ }).click()
  await dialog.getByRole('button', { name: '完成', exact: true }).click()

  const darkMetrics = await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    const doc = iframe.contentDocument!
    const win = iframe.contentWindow as unknown as Record<string, unknown>
    const baseQuote = doc.defaultView!.getComputedStyle(doc.getElementById('base-quote')!)
    const greyQuote = doc.defaultView!.getComputedStyle(doc.getElementById('grey-quote')!)
    return {
      sameWindow: win.__previewSessionId === 'theme-stable',
      baseColor: baseQuote.color,
      baseBg: baseQuote.backgroundColor,
      greyColor: greyQuote.color,
      greyBg: greyQuote.backgroundColor,
    }
  })
  expect(darkMetrics.sameWindow).toBe(true)
  expect(darkMetrics.baseColor).toBe('rgb(180, 181, 199)')
  expect(darkMetrics.baseBg).toBe('rgb(34, 36, 48)')
  expect(darkMetrics.greyColor).toBe('rgb(180, 181, 199)')
  expect(darkMetrics.greyBg).toBe('rgb(34, 36, 48)')

  // Switch back to light theme and confirm original inline quote colors restore.
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await dialog.getByRole('radio', { name: /浅色/ }).click()
  await dialog.getByRole('button', { name: '完成', exact: true }).click()

  const restoredLight = await frame.locator('#grey-quote').evaluate((el) => {
    const style = getComputedStyle(el)
    return { color: style.color, bg: style.backgroundColor }
  })
  expect(restoredLight.color).toBe('rgb(85, 85, 85)')
  expect(restoredLight.bg).toBe('rgb(245, 245, 245)')
})

test('bidirectional click-to-jump syncs code and preview without reloading iframe or breaking drag selection', async ({
  page,
}) => {
  await openChapter(page, 'ch010.xhtml')
  const frame = page.frameLocator('.preview-frame')
  await expect(frame.locator('body')).toContainText('第')

  await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    ;(iframe.contentWindow as unknown as Record<string, unknown>).__syncSessionId = 'sync-stable'
  })

  // 1. Preview -> Code: scroll preview to a deep paragraph and click it.
  const targetParagraph = frame.locator('p').nth(35)
  await targetParagraph.scrollIntoViewIfNeeded()
  const targetText = ((await targetParagraph.textContent()) ?? '').trim()
  expect(targetText.length).toBeGreaterThan(4)
  const sampleSnippet = targetText.slice(0, Math.min(8, targetText.length))

  await targetParagraph.click()

  // CodePane scrolls down, focuses, places cursor on the matching line, and briefly flashes `.cm-sync-flash`.
  await expect(page.locator('.cm-line.cm-sync-flash')).toBeVisible()
  const afterPreviewClick = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.cm-scroller')!
    const activeLine = document.querySelector<HTMLElement>('.cm-activeLine')
    return {
      scrollTop: scroller.scrollTop,
      activeText: activeLine?.textContent ?? '',
      focused: document.activeElement?.closest('.code-pane') !== null,
    }
  })
  expect(afterPreviewClick.scrollTop).toBeGreaterThan(100)
  expect(afterPreviewClick.focused).toBe(true)
  expect(afterPreviewClick.activeText).toContain(sampleSnippet.slice(0, 4))

  // 2. Preview drag-selection should NOT jump code to another paragraph.
  const codeScrollBeforeDrag = afterPreviewClick.scrollTop
  const firstHeading = frame.locator('h1, h2').first()
  await firstHeading.scrollIntoViewIfNeeded()
  await firstHeading.evaluate((el) => {
    const doc = el.ownerDocument
    const range = doc.createRange()
    range.selectNodeContents(el)
    const sel = doc.defaultView?.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    doc.dispatchEvent(new Event('selectionchange'))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })

  const codeScrollAfterDrag = await page.evaluate(() => document.querySelector<HTMLElement>('.cm-scroller')!.scrollTop)
  expect(Math.abs(codeScrollAfterDrag - codeScrollBeforeDrag)).toBeLessThan(10)

  // 3. Code -> Preview: click near the start of the active `<p>` line in CodeMirror; preview scrolls back down and flashes.
  const activeLineLocator = page.locator('.cm-activeLine').first()
  await activeLineLocator.click({ position: { x: 16, y: 10 } })

  await expect(frame.locator('[data-booksmith-sync-flash="true"]')).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
        return iframe.contentWindow!.scrollY
      }),
    )
    .toBeGreaterThan(100)

  const afterCodeClick = await page.evaluate(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.preview-frame')!
    const win = iframe.contentWindow as unknown as Record<string, unknown> & Window
    const doc = iframe.contentDocument!
    const flashed = doc.querySelector('[data-booksmith-sync-flash="true"]')
    return {
      sameWindow: win.__syncSessionId === 'sync-stable',
      flashedText: flashed?.closest('p')?.textContent?.trim() ?? flashed?.textContent?.trim() ?? '',
    }
  })
  expect(afterCodeClick.sameWindow).toBe(true)
  expect(afterCodeClick.flashedText).toContain(sampleSnippet.slice(0, 4))

  // 4. Clicking a MathML formula in preview jumps code to the MathML block.
  const mathEl = frame.locator('math').first()
  await mathEl.scrollIntoViewIfNeeded()
  await mathEl.click()
  await expect(page.locator('.cm-line.cm-sync-flash')).toBeVisible()
  const mathLineText = await page.locator('.cm-activeLine').first().textContent()
  expect(mathLineText ?? '').toMatch(/<math|<m[a-z]+/i)
})

test('preview link plain click jumps to source while Alt+Click follows in-book link, and immediate post-edit click flushes preview', async ({
  page,
}) => {
  await openChapter(page, 'ch003.xhtml')
  const frame = page.frameLocator('.preview-frame')
  await expect(frame.locator('body')).toContainText('序言')

  // Append a link and a trailing paragraph in code mode.
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.insertText(
    '\n<p id="sync-link-p"><a href="ch004.xhtml">跨章链接测试</a></p>\n<p id="sync-instant-p">防抖内即时定位段落</p>\n',
  )

  // Immediately click on the newly inserted paragraph line BEFORE the 180ms debounce fires.
  const instantLine = page.locator('.cm-line', { hasText: '防抖内即时定位段落' }).first()
  await instantLine.click()
  await expect(frame.locator('#sync-instant-p[data-booksmith-sync-flash="true"]')).toBeVisible()

  // Move code cursor away to line 1, then plain-click the <a> link in preview: stays on ch003 and jumps to <a>.
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+Home')
  await frame.locator('#sync-link-p a').click()

  await expect(page.locator('.tab.on')).toContainText('ch003.xhtml')
  await expect(page.locator('.cm-activeLine').first()).toContainText('ch004.xhtml')

  // Alt+Click the <a> link in preview: follows the in-book link to ch004.xhtml.
  await frame.locator('#sync-link-p a').click({ modifiers: ['Alt'] })
  await expect(page.locator('.tab.on')).toContainText('ch004.xhtml')
})
