import { mockDesktop } from './desktop-mock'
import { pixel } from './pixel'
import { expect, test } from './test'

// Settings from 1000px: the list of sections beside the chosen one.
test.use({ viewport: { width: 1280, height: 860 } })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('midden.theme', 'light'))
  await mockDesktop(page)
  await page.goto('/settings/interface')
  await expect(page.getByRole('slider', { name: '字号' })).toBeVisible()
})

test('a hairline parts the two columns from the top to the bottom', async ({
  page,
}) => {
  const pane = (await page
    .getByRole('region', { name: '界面', exact: true })
    .boundingBox())!
  // Wherever the line is drawn, on either side of the pane's edge, it shows
  // under both columns' sticky headings and further down alike.
  for (const y of [2, 30, 400, 840]) {
    const [left, right] = await Promise.all([
      pixel(page, pane.x - 1, y),
      pixel(page, pane.x, y),
    ])
    expect(Math.min(left[0], right[0]), `at ${y}px`).toBeLessThan(240)
  }
})

test("the size slider has a dot at every step, the filled part's too", async ({
  page,
}) => {
  const slider = page.getByRole('slider', { name: '字号' })
  // The standard size is the seventh of eleven steps: the first dot is in
  // the filled part, the last in the rest.
  const dots = slider.locator('xpath=preceding-sibling::*[1]/*')
  await expect(dots).toHaveCount(11)
  for (const [index, filled] of [
    [0, true],
    [10, false],
  ] as const) {
    const box = (await dots.nth(index).boundingBox())!
    // Inside the dot, above the 4px line it sits on.
    const [r, , b] = await pixel(
      page,
      box.x + box.width / 2,
      box.y + box.height / 2 - 3,
    )
    if (filled) expect(b - r, `dot ${index}`).toBeGreaterThan(80)
    else expect(Math.abs(b - r), `dot ${index}`).toBeLessThan(16)
    expect(r, `dot ${index} drawn`).toBeLessThan(240)
  }
})

test('the list of sections is in the text colour, the chosen one marked', async ({
  page,
}) => {
  const nav = page.getByRole('navigation', { name: '设置的分区' })
  const colours = await nav.evaluate((el) => {
    // As channels from 0 to 1, however the browser writes the colour.
    const channels = (of: Element) => {
      const color = getComputedStyle(of).color
      const values = color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
      return color.startsWith('rgb') ? values.map((v) => v / 255) : values
    }
    const logout = [...el.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('退出登录'),
    )!
    return {
      text: channels(document.documentElement),
      rows: [...el.querySelectorAll('a')].map((row) => channels(row)),
      logout: channels(logout),
    }
  })
  expect(colours.rows.length).toBeGreaterThan(3)
  for (const row of colours.rows)
    row.forEach((v, i) => expect(v).toBeCloseTo(colours.text[i]!, 2))
  // Log Out alone is in the destructive red.
  const [red, green] = colours.logout
  expect(red! - green!).toBeGreaterThan(0.3)
  await expect(nav.locator('a[aria-current="page"]')).toHaveText(/界面/)
})

test("a section's rows are in the text colour too: only what deletes is red", async ({
  page,
}) => {
  // What the admin's entries show their rows for.
  await page.route('**/v1/instance', (route) =>
    route.fulfill({
      json: {
        dev: false,
        bot: 'off',
        litestream: {
          enabled: true,
          last_heartbeat_at: '2026-11-27T03:00:00Z',
          stale: false,
          stale_after_minutes: 20,
        },
        telegram_app: { api_id: 123456, api_hash: null },
        telegram_storage: {
          chat: null,
          chats: [
            {
              id: '-1001234567890',
              type: 'channel',
              title: '存图',
              can_post: true,
            },
          ],
        },
      },
    }),
  )
  // Storage cannot be read: what failed to load offers to try again.
  await page.route('**/v1/storage**', (route) =>
    route.fulfill({ status: 500, json: { error: '读取失败' } }),
  )
  const pages: [string, RegExp][] = [
    ['/settings/admin/telegram', /填写ID或链接/],
    ['/settings/admin/backup', /备份心跳超时/],
    ['/settings/admin/jobs', /暂停全部/],
    ['/settings/admin/origins', /添加域名/],
    ['/settings/tokens', /创建令牌/],
    ['/settings/admin/storage', /重试/],
  ]
  let checked = 0
  for (const [path, row] of pages) {
    await page.goto(path)
    await expect(page.locator('main .row', { hasText: row })).toBeVisible()
    const colours = await page.evaluate(() => {
      // As channels from 0 to 1, however the browser writes the colour.
      const channels = (of: Element) => {
        const color = getComputedStyle(of).color
        const values = color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
        return color.startsWith('rgb') ? values.map((v) => v / 255) : values
      }
      return {
        text: channels(document.documentElement),
        // The rows of the section itself, not of the list of sections.
        rows: [...document.querySelectorAll('.row')]
          .filter((el) => !el.closest('nav'))
          .map((el) => ({
            label: el.querySelector('.label')?.textContent?.trim() ?? '',
            colour: channels(el.querySelector('.label') ?? el),
          })),
      }
    })
    expect(colours.rows.length, path).toBeGreaterThan(0)
    for (const { label, colour } of colours.rows) {
      colour.forEach((v, i) =>
        expect(v, `${path}: ${label}`).toBeCloseTo(colours.text[i]!, 2),
      )
      checked++
    }
  }
  expect(checked).toBeGreaterThanOrEqual(7)
})
