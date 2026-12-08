import { mockDesktop } from './desktop-mock'
import { LIST_SCREENS, mockLists, showScreen } from './list-screens'
import { narrowShades } from './row-shade'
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

const INVITE = {
  id: 'invite',
  label: '朋友',
  created_at: '2026-11-27T00:00:00Z',
  expires_at: '2027-12-03T00:00:00Z',
  url: 'https://midden.test/invite#kept',
  mini_app_url: null,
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
      // One ready account, which can be chosen and removed.
      await page.route('**/v1/accounts', (r) =>
        r.fulfill({
          json: {
            platforms: [{ id: 'x', name: 'X', public: false, can_add: true }],
            accounts: [
              {
                id: 'a1',
                name: '备用账号',
                state: 'ready',
                platform: 'x',
                scope: 'personal',
              },
            ],
          },
        }),
      )
      await page.goto('/captures?dialog=accounts')
      const dialog = page.getByRole('dialog', { name: '采集账号' })
      await expect(
        dialog.getByRole('heading', { name: 'X', exact: true }),
      ).toBeVisible()
      const add = page.getByRole('button', { name: '添加账号' })
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      )
      await expectFullShade(
        page,
        add,
        page.locator('.section-body', { has: add }),
      )
      // The row of an account with a delete button of its own.
      await expectFullShade(
        page,
        dialog.locator('.account > .row').first(),
        page.locator('.section-body', { has: add }),
      )
    })

    test('a row with a button of its own shades its card, the button only itself', async ({
      page,
    }) => {
      await mockDesktop(page)
      await page.route(/\/v1\/(users|invites)$/, (r) =>
        r.fulfill({
          json: r.request().url().endsWith('/users') ? [] : [INVITE],
        }),
      )
      await page.goto('/settings/admin/users')
      const row = page.locator('.invite')
      const open = row.locator('> .row')
      const card = page.locator('.section-body', { has: row })
      await expectFullShade(page, open, card)
      const button = row.getByRole('button', { name: '撤销邀请朋友' })
      await button.hover()
      const shade = (el: Locator) =>
        el.evaluate((e) => getComputedStyle(e).backgroundColor)
      expect(await shade(button)).not.toBe('rgba(0, 0, 0, 0)')
      // Polled: the row's shade may still be fading.
      await expect.poll(() => shade(open)).toBe('rgba(0, 0, 0, 0)')
      const box = (await button.boundingBox())!
      expect(box.height).toBeLessThan(40)
      expect(box.width).toBeLessThan(64)
    })
  })
}

test('every user’s row keeps the inset on both sides, the admin’s too', async ({
  page,
}) => {
  await mockDesktop(page)
  await page.route(/\/v1\/(users|invites)$/, (r) =>
    r.fulfill({
      json: r.request().url().endsWith('/invites')
        ? []
        : ['admin', 'user'].map((role) => ({
            id: role,
            name: role,
            role,
            note: null,
            created_at: '2026-11-01T00:00:00Z',
            revoked_at: null,
            passkeys: 3,
            sessions: 5,
            tokens: 5,
            last_used_at: null,
          })),
    }),
  )
  await page.goto('/settings/admin/users')
  const rows = page.locator('.user')
  await expect(rows).toHaveCount(2)
  for (const row of await rows.all()) {
    await expect(row).toHaveCSS('padding-left', '16px')
    await expect(row).toHaveCSS('padding-right', '16px')
  }
})

// Every list on every screen and sheet (list-screens.ts), whoever built its
// rows: a square shade under the pointer narrower than its card fails, so a
// new list whose row is narrowed by an outer padding or by buttons beside
// it shows up here, not in the owner's hands.
test.describe('every list', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  for (const screen of LIST_SCREENS)
    test(`${screen.name}: each row's shade spans its card`, async ({
      page,
    }) => {
      await mockLists(page)
      await showScreen(page, screen)
      const { hovered, narrow } = await narrowShades(page)
      if (!screen.still) expect(hovered).toBeGreaterThan(0)
      expect(narrow).toEqual([])
    })
})
