import { mockDesktop } from './desktop-mock'
import { expect, test, type Locator, type Page } from './test'

// A row's shade under a pointer spans its card or group from edge to edge
// (clipped by the card's corners), never from where its text starts: the
// row carries its inset as padding, not as a margin (CaptureOptions' rows
// once sat a margin in, so their shade began at the text).
test.use({ reducedMotion: 'reduce' })

/** Hovers `row` and checks that its shade spans `card`'s inner box. */
async function expectFullShade(page: Page, row: Locator, card: Locator) {
  await page.mouse.move(0, 0)
  await row.hover()
  const look = await row.evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(look, 'shaded under the pointer').not.toBe('rgba(0, 0, 0, 0)')
  // Inside its border (a dialog from 700px has one), equal on both sides.
  const inner = await card.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return { left: box.left + el.clientLeft, right: box.right - el.clientLeft }
  })
  const box = (await row.boundingBox())!
  const name = (await row.textContent())?.trim().slice(0, 20)
  expect(box.x, `${name}: left edge`).toBeCloseTo(inner.left, 0)
  expect(box.x + box.width, `${name}: right edge`).toBeCloseTo(inner.right, 0)
}

/** Two posts to select and update, as sheet-scroll.spec.ts has them. */
async function mockUpdate(page: Page) {
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({
        json: {
          items: [1, 2].map((n) => ({
            id: `11111111-1111-4111-8111-11111111111${n}`,
            url: `https://example.test/post/${n}`,
            text: `第 ${n} 条收藏`,
            author_name: `作者${n}`,
            saved_at: '2026-09-29T10:00:00Z',
            observed_at: '2026-09-29T10:00:00Z',
            revision_id: `r${n}`,
            assets: [],
          })),
        },
      })
    if (path === '/v1/updates/preview')
      return r.fulfill({ json: { posts: 2, profiles: 0, listable: 0 } })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
}

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('the capture options shade their card from edge to edge', async ({
      page,
    }) => {
      await mockDesktop(page)
      await page.goto('/captures')
      const options = page.locator('.capture-options')
      const card = page.locator('.section-body', { has: options })
      const summary = options.locator('summary')
      await summary.click()
      await expectFullShade(page, summary, card)
      // A row, and a choice's own option one step in.
      for (const name of ['采集引用、转发的原帖', '抓取范围'])
        await expectFullShade(
          page,
          options.locator('.row', { hasText: name }),
          card,
        )
    })

    test('a sheet’s rows shade the sheet or its group from edge to edge', async ({
      page,
    }) => {
      await mockUpdate(page)
      await page.goto('/')
      await page.getByRole('button', { name: '多选' }).click()
      await page.getByRole('checkbox', { name: /作者1/ }).click()
      await page.getByRole('checkbox', { name: /作者2/ }).click()
      await page.getByRole('button', { name: '更新', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: '更新2条动态' })
      await expect(sheet.getByLabel('采集引用、转发的原帖')).toBeVisible()
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      )
      for (const name of ['采集引用、转发的原帖', '文件大小上限'])
        await expectFullShade(
          page,
          sheet.locator('.row', { hasText: name }),
          sheet,
        )
    })

    test('Capture Accounts’ rows shade their group from edge to edge', async ({
      page,
    }) => {
      await mockDesktop(page)
      await page.goto('/captures?dialog=accounts')
      const dialog = page.getByRole('dialog', { name: '采集账号' })
      await expect(dialog).toContainText('X 采集来源')
      const add = page.getByRole('button', { name: '添加账号' })
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      )
      await expectFullShade(
        page,
        add,
        page.locator('.section-body', { has: add }),
      )
    })
  })
}
