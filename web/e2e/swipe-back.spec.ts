import { mockDesktop, POST_ID } from './desktop-mock'
import { expect, test, type Page } from './test'

// Navigating back by swiping right in Telegram on an iPhone (EdgeBack): from anywhere,
// along a curve, decided by the way the finger set off; what has gestures
// of its own keeps them.
test.use({ hasTouch: true, isMobile: true })

async function telegram(page: Page, platform = 'ios') {
  await page.addInitScript((platform) => {
    const noop = () => {}
    const button = { show: noop, hide: noop, onClick: noop, offClick: noop }
    Object.assign(globalThis, {
      Telegram: {
        WebApp: {
          initData: 'test',
          platform,
          themeParams: {},
          colorScheme: 'light',
          isVersionAtLeast: () => true,
          ready: noop,
          expand: noop,
          onEvent: noop,
          offEvent: noop,
          BackButton: button,
          SettingsButton: button,
          HapticFeedback: {
            selectionChanged: noop,
            notificationOccurred: noop,
            impactOccurred: (style: string) => {
              const root = document.documentElement
              root.dataset.impacts = `${root.dataset.impacts ?? ''}${style};`
            },
          },
        },
      },
    })
  }, platform)
  // Telegram's web view has no swipe back of its own. Chrome with a touch
  // screen has one (a sideways pan past the page's edge steps through its
  // history; the full browser, not the headless shell), which would take a
  // swipe the app leaves alone and go back across tabs. Without it only the
  // app's own is left.
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.overscrollBehaviorX = 'none'
    })
  })
  await mockDesktop(page)
  // From the library to a post, so back has somewhere to go.
  await page.goto('/')
  await page.goto(`/collection/${POST_ID}`)
  await expect(page.locator('h1')).toHaveText('帖子')
}

/** A finger along `points`, as Telegram's web view on an iPhone gets it. */
async function drag(page: Page, points: [number, number][]) {
  const touch = await page.context().newCDPSession(page)
  const [first, ...rest] = points
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: first![0], y: first![1] }],
  })
  for (const [x, y] of rest) {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y }],
    })
    await page.waitForTimeout(16)
  }
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
}

/** From (x, y), `steps` moves of (dx, dy) each, bent by `bend` per step. */
function path(x: number, y: number, steps: number, dx: number, bend = 0) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i - steps / 2
    return [x + dx * i, y + bend * (t * t - (steps / 2) ** 2)] as [
      number,
      number,
    ]
  })
}

test('a swipe from the middle of the screen along an arc goes back, with one tap', async ({
  page,
}) => {
  await telegram(page)
  // Starts mid-screen, rises and falls by some 40px as it goes.
  await drag(page, path(120, 500, 16, 12, 0.6))
  await expect(page.locator('h1')).not.toHaveText('帖子')
  await expect(page.locator('html')).toHaveAttribute('data-impacts', 'medium;')
})

test('a short swipe, or one that set off up or down, stays', async ({
  page,
}) => {
  await telegram(page)
  await drag(page, path(120, 500, 3, 10))
  await expect(page.locator('h1')).toHaveText('帖子')
  // Mostly downward first, then sideways: the page's scroll, not swipe-back.
  await drag(page, [
    [120, 300],
    [124, 330],
    [130, 360],
    [200, 380],
    [300, 390],
  ])
  await expect(page.locator('h1')).toHaveText('帖子')
  await expect(page.locator('html')).not.toHaveAttribute('data-impacts')
})

test('what scrolls sideways, a slider, an open menu keep the swipe', async ({
  page,
}) => {
  await telegram(page)
  await page.evaluate(() => {
    const main = document.querySelector('main')!
    const strip = document.createElement('div')
    strip.id = 'strip'
    strip.style.cssText =
      'position:fixed;top:300px;left:0;right:0;height:80px;overflow-x:auto;z-index:50;background:#ccc'
    strip.innerHTML = '<div style="width:2000px;height:80px"></div>'
    const range = document.createElement('input')
    range.type = 'range'
    range.style.cssText =
      'position:fixed;top:450px;left:20px;width:340px;z-index:50'
    main.append(strip, range)
  })
  await drag(page, path(60, 340, 16, 12))
  await drag(page, path(30, 460, 16, 12))
  await expect(page.locator('h1')).toHaveText('帖子')
  await page.evaluate(() => {
    document.querySelector('#strip')?.remove()
    document.querySelector('main input[type=range]')?.remove()
  })
  await page.getByRole('button', { name: '更多操作' }).first().click()
  await expect(page.getByRole('menu', { name: '帖子操作' })).toBeVisible()
  await drag(page, path(120, 200, 16, 12))
  await expect(page.locator('h1')).toHaveText('帖子')
})

test('a tap anywhere is still a tap', async ({ page }) => {
  await telegram(page)
  const touch = await page.context().newCDPSession(page)
  // The author's avatar, at the left edge where swipes start.
  const link = page.getByRole('link', { name: '查看山野记录的主页' })
  const box = (await link.boundingBox())!
  for (const type of ['touchStart', 'touchEnd'] as const)
    await touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchStart'
          ? [{ x: box.x + 4, y: box.y + box.height / 2 }]
          : [],
    })
  await expect(page.locator('h1')).toHaveText('账号')
})

test('Android has its own back gesture: none here', async ({ page }) => {
  await telegram(page, 'android')
  await drag(page, path(120, 500, 16, 12))
  await expect(page.locator('h1')).toHaveText('帖子')
})

test('a swipe back stays in the tab, and a tab’s first page has none', async ({
  page,
}) => {
  await telegram(page)
  const bar = page.getByRole('navigation', { name: '主导航' })
  const tab = (name: string) => bar.getByRole('link', { name, exact: true })
  // To Settings and back to Explore: Settings is behind the post in the
  // browser's history now.
  await tab('设置').click()
  await expect(page).toHaveURL(/\/settings$/)
  // A tab's own root has no way back: the swipe does nothing.
  await drag(page, path(40, 300, 12, 20))
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.locator('.edge-arrow')).toHaveCount(0)
  await tab('探索').click()
  await expect(page).toHaveURL(new RegExp(`/collection/${POST_ID}$`))
  // The swipe goes to Explore's list, never to Settings.
  await drag(page, path(40, 300, 12, 20))
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(tab('探索')).toHaveAttribute('aria-current', 'page')
})
