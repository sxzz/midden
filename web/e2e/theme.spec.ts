import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

// One toggle between light and dark: following the system until the reader
// picks the other, remembered in this browser (useDark, theme.ts).

const html = (page: Page) => page.locator('html')
const stored = (page: Page) =>
  page.evaluate(() => localStorage.getItem('midden.theme'))
const rail = (page: Page) => page.getByRole('banner')

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the rail flips the theme, and it is kept across a reload', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await mockDesktop(page)
    await page.goto('/')
    await expect(page.locator('h1')).toHaveText('收藏库')
    await expect(html(page)).not.toHaveClass(/\bdark\b/)
    // Light is one white surface, the browser's bar included.
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(255, 255, 255)',
    )
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      'rgb(255, 255, 255)',
    )
    await rail(page).getByRole('button', { name: '切换到深色模式' }).click()
    await expect(html(page)).toHaveClass(/\bdark\b/)
    expect(await stored(page)).toBe('dark')
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      'rgb(18, 18, 18)',
    )
    // Applied before the app runs, so a reload never flashes light.
    await page.reload()
    await expect(html(page)).toHaveClass(/\bdark\b/)
    await expect(
      rail(page).getByRole('button', { name: '切换到浅色模式' }),
    ).toBeVisible()

    // Back to the system's choice: it follows the system again.
    await rail(page).getByRole('button', { name: '切换到浅色模式' }).click()
    await expect(html(page)).not.toHaveClass(/\bdark\b/)
    expect(await stored(page)).toBe('auto')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(html(page)).toHaveClass(/\bdark\b/)
    await expect(
      rail(page).getByRole('button', { name: '切换到浅色模式' }),
    ).toBeVisible()
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(html(page)).not.toHaveClass(/\bdark\b/)
  })
})

for (const width of [1000, 1440]) {
  test.describe(`a small icon button at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('above the account, not set as a tab', async ({ page }) => {
      await mockDesktop(page)
      await page.goto('/')
      const toggle = rail(page).getByRole('button', {
        name: '切换到深色模式',
      })
      await expect(toggle).toHaveText('')
      const box = (await toggle.boundingBox())!
      expect(box.width).toBeLessThanOrEqual(36)
      expect(box.height).toBeLessThanOrEqual(36)
      const avatar = (await rail(page).locator('.avatar').boundingBox())!
      const tab = (await rail(page)
        .getByRole('link', { name: '设置' })
        .boundingBox())!
      // Below the tabs, on its own line directly above the avatar and
      // centred on it, at every rail width: the account row keeps its width.
      expect(box.y).toBeGreaterThan(tab.y + tab.height)
      expect(box.y + box.height).toBeLessThanOrEqual(avatar.y)
      expect(
        Math.abs(box.x + box.width / 2 - (avatar.x + avatar.width / 2)),
      ).toBeLessThan(2)
    })
  })
}

test('on a phone Settings has Dark Mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: '深色模式' })
  await expect(toggle).not.toBeChecked()
  // A row as the others in the list.
  const size = (row: string) =>
    page
      .locator('.rows .row')
      .filter({ hasText: row })
      .evaluate((el) => [
        getComputedStyle(el.querySelector('.row-label')!).fontSize,
        getComputedStyle(el).minHeight,
      ])
  expect(await size('深色模式')).toEqual(await size('关于'))
  await toggle.click()
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await expect(toggle).toBeChecked()
  await page.reload()
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await expect(page.getByRole('switch', { name: '深色模式' })).toBeChecked()
})

test('inside Telegram there is no toggle: its scheme rules, in the page’s colours', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  await page.route('https://telegram.org/js/telegram-web-app.js', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `(() => {
        const data = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || ''
        const noop = () => {}
        window.Telegram = { WebApp: {
          initData: data, colorScheme: 'dark',
          themeParams: { bg_color: '#212d3b', secondary_bg_color: '#151e27' },
          ready: noop, expand: noop, onEvent: noop, offEvent: noop,
          BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
        } }
      })()`,
    }),
  )
  await page.route('**/v1/auth/telegram', (r) => r.fulfill({ json: {} }))
  await page.goto('/#tgWebAppData=user%3D42%26hash%3Dabc')
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(html(page)).toHaveClass(/\bdark\b/)
  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    'rgb(18, 18, 18)',
  )
  await expect(page.getByRole('button', { name: /^切换到/ })).toHaveCount(0)
  await page.goto('/settings#tgWebAppData=user%3D42%26hash%3Dabc')
  await expect(page.getByRole('switch', { name: '深色模式' })).toHaveCount(0)
})

/**
 * The page's background and scheme at its first frame, before anything is
 * painted: read in the first animation frame, which comes before the first
 * paint, from a script that runs ahead of the page's own.
 */
async function firstFrame(page: Page) {
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      const style = getComputedStyle(document.documentElement)
      document.documentElement.dataset.firstFrame = `${style.backgroundColor} ${style.colorScheme}`
    })
  })
  return () =>
    expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.firstFrame),
      )
      .toBe('rgb(18, 18, 18) dark')
}

test('dark chosen on a light system is dark from the first frame', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  await page.addInitScript(() => localStorage.setItem('midden.theme', 'dark'))
  const dark = await firstFrame(page)
  await page.goto('/')
  await dark()
})

test('a dark Telegram is dark from the first frame, before its script loads', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  // Telegram's script arrives late, as over a slow network.
  await page.route('https://telegram.org/js/telegram-web-app.js', async (r) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    await r.fulfill({
      contentType: 'text/javascript',
      body: `(() => {
        const noop = () => {}
        window.Telegram = { WebApp: {
          initData: 'user%3D42%26hash%3Dabc', colorScheme: 'dark', themeParams: {},
          ready: noop, expand: noop, onEvent: noop, offEvent: noop,
          BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
        } }
      })()`,
    })
  })
  await page.route('**/v1/auth/telegram', (r) => r.fulfill({ json: {} }))
  const dark = await firstFrame(page)
  const theme = encodeURIComponent(JSON.stringify({ bg_color: '#212121' }))
  await page.goto(
    `/#tgWebAppData=user%3D42%26hash%3Dabc&tgWebAppThemeParams=${theme}`,
  )
  await dark()
  // Reloaded, with the launch parameters gone from the address: what
  // Telegram's script kept for the visit.
  await page.evaluate(() => {
    sessionStorage.setItem(
      '__telegram__themeParams',
      JSON.stringify({ bg_color: '#212121' }),
    )
    history.replaceState(null, '', '/settings')
  })
  await page.reload()
  await dark()
})

/**
 * The browser's chrome and the page agree: one theme-color, the page's
 * background, and whether it is a new element (Safari repaints only then).
 */
const chrome = (page: Page) =>
  page.evaluate(() => {
    const metas = document.querySelectorAll<HTMLMetaElement>(
      'meta[name="theme-color"]',
    )
    const style = getComputedStyle(document.documentElement)
    const fresh = !(metas[0] as unknown as { seen?: boolean }).seen
    ;(metas[0] as unknown as { seen?: boolean }).seen = true
    return {
      count: metas.length,
      meta: metas[0]!.content,
      background: style.backgroundColor,
      scheme: style.colorScheme,
      fresh,
    }
  })
const LIGHT = {
  count: 1,
  meta: 'rgb(255, 255, 255)',
  background: 'rgb(255, 255, 255)',
  scheme: 'light',
}
const DARK = {
  count: 1,
  meta: 'rgb(18, 18, 18)',
  background: 'rgb(18, 18, 18)',
  scheme: 'dark',
}

test('the browser’s bars follow every change of theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  await page.goto('/settings')
  await expect(page.getByRole('switch', { name: '深色模式' })).toBeVisible()
  expect(await chrome(page)).toMatchObject(LIGHT)
  // The reader's switch: a new theme-color, as the page.
  await page.getByRole('switch', { name: '深色模式' }).click()
  await expect.poll(() => chrome(page)).toMatchObject({ ...DARK, fresh: true })
  await page.getByRole('switch', { name: '深色模式' }).click()
  await expect.poll(() => chrome(page)).toMatchObject({ ...LIGHT, fresh: true })
  // Following the system, its appearance changing while the page is open.
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => chrome(page)).toMatchObject({ ...DARK, fresh: true })
})

test('a forced review theme sets the bars too', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mockDesktop(page)
  await page.goto('/settings?theme=dark')
  await expect.poll(() => chrome(page)).toMatchObject(DARK)
})
