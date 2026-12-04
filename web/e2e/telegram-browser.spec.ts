import { FOLDER_SLUG, mockDesktop, POST_ID } from './desktop-mock'
import { miniApp } from './mini-app'
import { expect, test, type Page } from './test'

// Telegram's in-app browser, where a link tapped in a chat opens: Telegram's
// bridge (`TelegramWebviewProxy`) is in the page, but no Mini App launch
// data. The page offers the Mini App, copies its links, and names itself
// and colours Telegram's bars through the bridge.

const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    tidy: true,
    share: true,
    delete: true,
    admin: true,
  },
}
const MINI_APP = 'https://t.me/MiddenBot?startapp'

/** The bridge as Telegram's apps put it, its method on the prototype. */
const inAppBrowser = (page: Page) =>
  page.addInitScript(() => {
    const events: [string, unknown][] = []
    class Proxy {
      postEvent(type: string, data: string) {
        events.push([type, JSON.parse(data)])
      }
    }
    Object.assign(globalThis, {
      TelegramWebviewProxy: new Proxy(),
      telegramEvents: events,
    })
  })
const events = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { telegramEvents: unknown[] }).telegramEvents,
  )

async function mock(page: Page, bot: string | null = 'MiddenBot') {
  await mockDesktop(page)
  await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
  await page.route('**/v1/auth/telegram', (r) => r.fulfill({ json: { bot } }))
}
const bar = (page: Page) => page.getByRole('link', { name: '在小程序中打开' })

test('the in-app browser offers the Mini App at the page shown, until closed', async ({
  page,
}) => {
  await inAppBrowser(page)
  await mock(page)
  await page.goto(`/collection/${POST_ID}`)
  await expect(bar(page)).toHaveAttribute('href', `${MINI_APP}=c_${POST_ID}`)
  await expect(bar(page)).not.toHaveAttribute('target')
  await page.goto('/')
  await expect(bar(page)).toHaveAttribute('href', MINI_APP)
  // Closed for the visit.
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(bar(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('link', { name: '探索' }).first()).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
})

test('no bar behind a public link, nor without a running bot', async ({
  page,
}) => {
  await inAppBrowser(page)
  await mock(page)
  await page.goto(`/s/${FOLDER_SLUG}`)
  await expect(page.getByText('公开的风景').first()).toBeVisible()
  await expect(bar(page)).toHaveCount(0)

  await page.unrouteAll()
  await mock(page, null)
  await page.goto('/')
  await expect(page.getByRole('link', { name: '探索' }).first()).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
})

test('a browser and the Mini App have no bar', async ({ browser }) => {
  for (const telegram of [false, true]) {
    const context = await browser.newContext()
    const page = await context.newPage()
    if (telegram) await miniApp(page)
    await mock(page)
    await page.route('**/v1/auth/telegram', (r) =>
      r.fulfill({
        json: r.request().method() === 'GET' ? { bot: 'MiddenBot' } : {},
      }),
    )
    await page.goto('/')
    await expect(page.getByRole('link', { name: '探索' }).first()).toBeVisible()
    await expect(bar(page)).toHaveCount(0)
    await context.close()
  }
})

test('the in-app browser names the page and takes its colour, light and dark', async ({
  page,
}) => {
  await inAppBrowser(page)
  await mock(page)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await expect
    .poll(() => events(page))
    .toEqual([
      ['siteName', '存推'],
      ['navigationBarColor', [255, 255, 255, 1]],
      ['actionBarColor', [255, 255, 255, 1]],
    ])
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect
    .poll(async () => (await events(page)).slice(3))
    .toEqual([
      ['navigationBarColor', [18, 18, 18, 1]],
      ['actionBarColor', [18, 18, 18, 1]],
    ])
})

test('the in-app browser’s ⋯ copies the Mini App’s link as this site’s', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await inAppBrowser(page)
  await mock(page)
  await page.goto(`/collection/${POST_ID}`)
  await page.getByRole('button', { name: '更多操作' }).first().click()
  const menu = page.getByRole('menu')
  await expect(
    menu.getByRole('menuitem').filter({ hasText: /链接/ }),
  ).toHaveText(['复制X链接', '复制本站链接'])
  await menu.getByRole('menuitem', { name: '复制本站链接' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '已复制本站链接' }),
  ).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${MINI_APP}=c_${POST_ID}`)
})
