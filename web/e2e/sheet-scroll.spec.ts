import process from 'node:process'
import { devices } from '@playwright/test'
import { mockDesktop } from './desktop-mock'
import { expect, test } from './test'

// A sheet with a text field opens at the top of a phone's screen, where the
// keyboard never covers the field, and the page behind stays where it was
// through focusing the field and closing (SheetDialog). Without a field a
// sheet stays at the bottom. On a touch phone in Chromium; with E2E_WEBKIT=1
// in an iPhone's WebKit, which needs the system libraries Playwright's
// WebKit asks for.
const { defaultBrowserType: _, ...iPhone } = devices['iPhone 13']
test.use(
  process.env.E2E_WEBKIT
    ? { ...iPhone, browserName: 'webkit', channel: undefined }
    : { viewport: iPhone.viewport, hasTouch: true, isMobile: true },
)

test('editing a tag opens at the top and leaves the list where it was scrolled', async ({
  page,
}) => {
  await mockDesktop(page)
  await page.route('**/v1/tags', (r) =>
    r.fulfill({
      json: [
        { id: 't1', name: '旅行' },
        { id: 't2', name: '猫' },
      ],
    }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const chip = page.getByRole('button', { name: '编辑标签「猫」' })
  await expect(chip).toBeVisible()
  // Scrolled so that the chip is still in view, well below the top.
  const { y } = (await chip.boundingBox())!
  await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), y - 120)
  const scrolled = await page.evaluate(() => scrollY)
  expect(scrolled).toBeGreaterThan(0)
  await chip.tap()
  const sheet = page.getByRole('dialog', { name: '编辑标签' })
  const field = sheet.getByRole('textbox')
  await expect(sheet).toBeVisible()
  const viewport = page.viewportSize()!
  // In the upper part of the screen, clear of a keyboard from the bottom.
  expect((await field.boundingBox())!.y).toBeLessThan(viewport.height / 3)
  await field.tap()
  await expect(field).toBeFocused()
  await field.fill('小猫')
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  await sheet.getByRole('button', { name: '取消' }).tap()
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  // Deleting asks in a sheet without a field: that one is at the bottom.
  await chip.tap()
  await sheet.getByRole('button', { name: '删除标签' }).tap()
  const confirm = page.getByRole('dialog', { name: /删除标签「猫」/ })
  const box = (await confirm
    .getByRole('button', { name: '取消' })
    .boundingBox())!
  expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.8)
})
