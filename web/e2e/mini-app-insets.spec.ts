import { mockDesktop } from './desktop-mock'
import { miniApp, telegramEvent, telegramState } from './mini-app'
import { expect, test, type Page } from './test'

// Telegram's fullscreen Mini App (Bot API 8.0): the page fills the screen,
// the status bar over its top and Telegram's own controls (close, the menu)
// below that. Nothing of the page's may sit under either; the bottom keeps
// clear of the home indicator. Telegram is faked with an iPhone's insets.

const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    share: true,
    delete: true,
    admin: true,
  },
}
const PORTRAIT = {
  safe: { top: 59, right: 0, bottom: 34, left: 0 },
  content: { top: 46, right: 0, bottom: 0, left: 0 },
}
const LANDSCAPE = {
  safe: { top: 0, right: 59, bottom: 21, left: 59 },
  content: { top: 46, right: 0, bottom: 0, left: 0 },
}
type Insets = typeof PORTRAIT

/** Inside Telegram in fullscreen, with `insets`, and signed in. */
async function fullscreen(page: Page, insets: Insets) {
  await miniApp(page, {
    platform: 'ios',
    fullscreen: true,
    safe: insets.safe,
    content: insets.content,
    // Telegram's own colours, which the page does not take.
    theme: { bg_color: '#ffffff', secondary_bg_color: '#f4f4f5' },
  })
  await mockDesktop(page)
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: ADMIN })
    if (path === '/v1/users') return r.fulfill({ json: [] })
    if (path === '/v1/invites')
      return r.fulfill({
        json: [
          {
            id: 'i1',
            label: '小红',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 86_400_000).toISOString(),
            url: 'https://midden.test/invite#token',
            mini_app_url: null,
          },
        ],
      })
    return r.fallback()
  })
}

const top = (insets: Insets) => insets.safe.top + insets.content.top
/** Telegram's pills are about 70px wide, 16px from the edges. */
const PILLS = 100
const box = async (locator: ReturnType<Page['locator']>) => {
  const found = await locator.boundingBox()
  expect(found).not.toBeNull()
  return found!
}

/**
 * In the middle of the row of Telegram's controls (portrait), clear of its
 * pills at both ends.
 */
async function expectInRow(locator: ReturnType<Page['locator']>) {
  const chip = await box(locator)
  // Less a desktop scrollbar, if any (a phone's float over the page).
  const width = await locator.evaluate(
    (el) => el.ownerDocument.documentElement.clientWidth,
  )
  const middle = PORTRAIT.safe.top + PORTRAIT.content.top / 2
  expect(chip.y).toBeGreaterThanOrEqual(PORTRAIT.safe.top)
  expect(chip.y + chip.height).toBeLessThanOrEqual(top(PORTRAIT))
  expect(chip.y + chip.height / 2).toBeCloseTo(middle, 0)
  expect(chip.x).toBeGreaterThanOrEqual(PILLS)
  expect(chip.x + chip.width).toBeLessThanOrEqual(width - PILLS)
  expect(chip.x + chip.width / 2).toBeCloseTo(width / 2, 0)
}

test.describe('fullscreen on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the page does not zoom, its text size still changes', async ({
    page,
  }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/settings/interface')
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute(
      'content',
      /maximum-scale=1, user-scalable=no$/,
    )
    // No pinch: pans only (sideways too but on a page that swipes back).
    await expect(page.locator('html')).toHaveCSS(
      'touch-action',
      /^(pan-x )?pan-y$/,
    )
    const slider = page.getByRole('slider', { name: '字号' })
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('html')).toHaveCSS('font-size', '17px')
    await expect
      .poll(async () => (await telegramState(page)).haptics)
      .toEqual(['selection_change'])
  })

  test('tapping another chip segment gives one selection pulse', async ({
    page,
  }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/captures')
    const tabs = page.getByRole('navigation', { name: '采集', exact: true })
    const watches = tabs.getByRole('link', { name: '定期更新' })
    await watches.tap()
    await expect(watches).toHaveAttribute('aria-current', 'page')
    await watches.tap()
    await expect
      .poll(async () => (await telegramState(page)).haptics)
      .toEqual(['selection_change'])
  })

  test('the tabs are a chip in the row of Telegram’s controls, the content right under it', async ({
    page,
  }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/')
    const tabs = page.getByRole('navigation', { name: '类型' })
    await expect(tabs.getByRole('link', { name: '动态' })).toBeVisible()
    await expectInRow(tabs)
    // Nothing of the page's between the row and the content.
    const first = await page.evaluate(() => {
      const shown = [...document.querySelector('main')!.children].find(
        (el) =>
          el.getBoundingClientRect().height > 0 &&
          getComputedStyle(el).position !== 'fixed' &&
          !el.classList.contains('visually-hidden'),
      )
      return shown!.getBoundingClientRect().top
    })
    expect(first).toBeGreaterThanOrEqual(top(PORTRAIT))
    expect(first).toBeLessThan(top(PORTRAIT) + 16)
    // Scrolled, the chip stays in the row and the content passes under the
    // status bar and the row, not under a band.
    await page.mouse.wheel(0, 1200)
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(400)
    await expectInRow(tabs)
    const under = await page.evaluate(
      () => !!document.elementFromPoint(30, 30)?.closest('main'),
    )
    expect(under).toBe(true)
    // The bottom bar, back as the page scrolls up, ends above the home
    // indicator.
    await page.mouse.wheel(0, -200)
    const bar = page.getByRole('navigation', { name: '主导航' })
    const link = bar.getByRole('link', { name: '设置' })
    await expect
      .poll(async () => {
        const { y, height } = await box(link)
        return y + height
      })
      .toBe(844 - PORTRAIT.safe.bottom)
    // The status bar's text takes the page's colour to stand out from.
    expect((await telegramState(page)).header).toBe('#ffffff')
  })

  test('a page without tabs has its title there, and its actions below', async ({
    page,
  }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/settings')
    const title = page.getByRole('heading', { level: 1, name: '设置' })
    await expect(title).toBeVisible()
    await expectInRow(title)
    // The header held only the title: nothing is left of it.
    const head = await box(page.locator('[data-page-head]'))
    expect(head.height).toBe(0)
  })

  test('a sheet and a toast keep clear', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await fullscreen(page, PORTRAIT)
    await page.goto('/captures/watches?dialog=accounts')
    const accounts = page.getByRole('dialog', { name: '采集账号' })
    await expect(accounts).toBeVisible()
    expect((await box(accounts)).y).toBeGreaterThanOrEqual(top(PORTRAIT))
    // However tall, it stops below the controls.
    expect(
      await accounts.evaluate((el) => getComputedStyle(el).maxHeight),
    ).toBe(`${844 - top(PORTRAIT) - 16}px`)
    await page.goto('/settings/users')
    await page.getByRole('button', { name: /^小红/ }).click()
    const sheet = page.getByRole('dialog', { name: '邀请小红' })
    await sheet.getByRole('button', { name: '复制链接' }).click()
    const toast = page.locator('.toast', { hasText: '已复制链接' })
    await expect(toast).toBeVisible()
    const shown = await box(toast)
    expect(shown.y).toBeGreaterThanOrEqual(top(PORTRAIT))
    expect(shown.y + shown.height).toBeLessThanOrEqual(
      844 - PORTRAIT.safe.bottom,
    )
  })

  test('the media viewer’s top bar sits below the controls, over black', async ({
    page,
  }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/')
    await page.getByRole('button', { name: '放大图片' }).first().click()
    const viewer = page.getByRole('dialog', { name: '图片预览' })
    const close = viewer.getByRole('button', { name: '关闭图片' })
    await expect(close).toBeVisible()
    expect((await box(close)).y).toBeGreaterThanOrEqual(top(PORTRAIT))
    const header = async () => (await telegramState(page)).header
    expect(await header()).toBe('#000000')
    await close.click()
    await expect(viewer).toBeHidden()
    expect(await header()).toBe('#ffffff')
  })

  test('the page follows Telegram leaving fullscreen', async ({ page }) => {
    await fullscreen(page, PORTRAIT)
    await page.goto('/')
    const tabs = page.getByRole('navigation', { name: '类型' })
    await expect(tabs).toBeVisible()
    await expectInRow(tabs)
    await telegramEvent(page, 'fullscreen_changed', { is_fullscreen: false })
    await expect.poll(async () => (await box(tabs)).y).toBe(0)
    // Across the column again.
    expect((await box(tabs)).width).toBeGreaterThan(360)
  })
})

test.describe('fullscreen turned sideways', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true })

  test('the rail and the header keep clear of the notch and the controls', async ({
    page,
  }) => {
    await fullscreen(page, LANDSCAPE)
    await page.goto('/')
    const rail = page.getByRole('navigation', { name: '主导航' })
    await expect(rail).toBeVisible()
    const railBox = await box(rail)
    expect(railBox.x).toBeGreaterThanOrEqual(LANDSCAPE.safe.left)
    expect(railBox.y).toBeGreaterThanOrEqual(top(LANDSCAPE))
    // The library has no visible title: its header is the row of tabs.
    const heading = await box(page.getByRole('navigation', { name: '类型' }))
    expect(heading.y).toBeGreaterThanOrEqual(top(LANDSCAPE))
    expect(heading.x + heading.width).toBeLessThanOrEqual(
      844 - LANDSCAPE.safe.right,
    )
  })
})

test.describe('Telegram Desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('stays in its window, leaving a fullscreen launch, the header in place', async ({
    page,
  }) => {
    // A launch mode set for the bot's Main Mini App opens it fullscreen on
    // every client; Telegram Desktop gives no safe areas.
    await miniApp(page, { platform: 'tdesktop', fullscreen: true })
    await mockDesktop(page)
    await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
    await page.goto('/')
    const tabs = page.getByRole('navigation', { name: '类型' })
    await expect(tabs).toBeVisible()
    await expect
      .poll(async () => (await telegramState(page)).methods)
      .toContain('web_app_exit_fullscreen')
    const { methods } = await telegramState(page)
    expect(methods).toContain('web_app_expand')
    expect(methods).not.toContain('web_app_request_fullscreen')
    await expect(page.locator('html')).not.toHaveClass(/host-control-row/)
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue(
          '--app-inset-top',
        ),
      ),
    ).toBe('0px')
    expect((await box(tabs)).y).toBe(0)
  })

  test('opened in its window asks for nothing', async ({ page }) => {
    await miniApp(page, { platform: 'tdesktop' })
    await mockDesktop(page)
    await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
    await page.goto('/')
    await expect(page.getByRole('navigation', { name: '类型' })).toBeVisible()
    await expect
      .poll(async () => (await telegramState(page)).methods)
      .toContain('web_app_expand')
    const { methods } = await telegramState(page)
    expect(methods).not.toContain('web_app_request_fullscreen')
    expect(methods).not.toContain('web_app_exit_fullscreen')
  })
})

test('in a browser nothing moves', async ({ page }) => {
  await mockDesktop(page)
  await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
  await page.goto('/')
  const tabs = page.getByRole('navigation', { name: '类型' })
  await expect(tabs).toBeVisible()
  const { y, width } = await box(tabs)
  expect(y).toBe(0)
  expect(width).toBeGreaterThan(360)
})
