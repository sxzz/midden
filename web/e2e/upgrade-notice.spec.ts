import { mockDesktop } from './desktop-mock'
import { miniApp } from './mini-app'
import { expect, test, type Page } from './test'

// While a deploy restarts the server, the app says so at the bottom of the
// screen instead of looking frozen, and recovers by itself; a new build of
// the server then offers to load the new page.

const UPGRADING = '服务器正在升级，大约需要半分钟到1分钟，完成后会自动恢复。'
const MAYBE_UPGRADING =
  '服务器可能正在升级，大约需要半分钟到1分钟，完成后会自动恢复。'
const NEW_VERSION = '已更新到新版本'

const items = Array.from({ length: 2 }, (_, index) => ({
  id: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
  text: `收藏 ${index}`,
  author_name: `作者 ${index}`,
  url: 'https://example.test/post',
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  revision_id: 'r1',
  assets: [],
}))
const slug = 'UpGrAdEnOtIcEsLuG_-0123a'

/**
 * Mocks the API: a server running `version`, which can be upgrading (its
 * own 503 that says so), away behind its proxy (502, no headers), or up.
 */
async function mock(page: Page) {
  const server = {
    state: 'up' as 'up' | 'upgrading' | 'away',
    version: 'build-1',
  }
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (server.state === 'away')
      return r.fulfill({ status: 502, body: 'Bad Gateway' })
    if (server.state === 'upgrading')
      return r.fulfill({
        status: 503,
        headers: { 'X-Midden-Upgrading': '1', 'Retry-After': '30' },
        json: { error: '服务器正在升级，请稍后再试', code: 'upgrading' },
      })
    const headers = { 'X-Midden-Version': server.version }
    if (path === '/v1/health') return r.fulfill({ status: 204, headers })
    if (path === '/v1/collections')
      return r.fulfill({ headers, json: { items } })
    if (path === `/v1/public/${slug}`)
      return r.fulfill({
        headers,
        json: { target: 'folder', name: '公开收藏夹', posts: 2, profiles: 0 },
      })
    if (path === `/v1/public/${slug}/collections`)
      return r.fulfill({ headers, json: { items } })
    const item = items.find((i) => path.endsWith(`/collections/${i.id}`))
    if (item) return r.fulfill({ headers, json: item })
    if (path.endsWith('/annotation'))
      return r.fulfill({ headers, json: { note: '', tags: [] } })
    if (path === '/v1/tags') return r.fulfill({ headers, json: [] })
    return r.fulfill({
      headers,
      json: path.endsWith('/availability')
        ? { available: true }
        : path.endsWith('/count')
          ? { count: items.length, types: { 'x.post': items.length } }
          : { items: [] },
    })
  })
  return server
}
const notice = (page: Page, text: string) =>
  page.getByRole('status').filter({ hasText: text })

test('an upgrading server is shown at the bottom, and the post loads by itself once it is back', async ({
  page,
}) => {
  const server = await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(2)
  server.state = 'upgrading'
  await page.locator('.row').first().locator('.head').click()
  await expect(notice(page, UPGRADING)).toBeVisible()
  // The notice sits above the bottom edge, clear of the tab bar.
  const box = (await notice(page, UPGRADING).locator('p').boundingBox())!
  const height = page.viewportSize()!.height
  expect(box.y + box.height).toBeLessThanOrEqual(height - 12)
  server.state = 'up'
  // No click: the health check finds it back, and the post reads again.
  await expect(page.getByText('收藏 0').first()).toBeVisible()
  await expect(page.getByText(UPGRADING)).toHaveCount(0)
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0)
})

test('with no word from the server it may be upgrading; a new build then offers a reload', async ({
  page,
}) => {
  const server = await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(2)
  server.state = 'away'
  await page.locator('.row').first().locator('.head').click()
  await expect(page.getByText(MAYBE_UPGRADING)).toBeVisible()
  await expect(page.getByText(UPGRADING)).toHaveCount(0)
  // Back on a new build.
  server.version = 'build-2'
  server.state = 'up'
  await expect(page.getByText(MAYBE_UPGRADING)).toHaveCount(0)
  await expect(page.getByText(NEW_VERSION)).toBeVisible()
  // Closed, it stays closed for this build.
  await notice(page, NEW_VERSION)
    .getByRole('button', { name: '关闭', exact: true })
    .click()
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0)
  // 刷新 loads the page again.
  server.version = 'build-3'
  await page.getByRole('link', { name: '返回', exact: true }).click()
  await expect(page.getByText(NEW_VERSION)).toBeVisible()
  const loaded = page.waitForEvent('load')
  await notice(page, NEW_VERSION)
    .getByRole('button', { name: '刷新页面', exact: true })
    .click()
  await loaded
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0)
})

test('a public link shows the same notice', async ({ page }) => {
  const server = await mock(page)
  server.state = 'upgrading'
  await page.goto(`/s/${slug}`)
  await expect(page.getByText(UPGRADING)).toBeVisible()
  server.state = 'up'
  await expect(page.locator('h1')).toHaveText('公开收藏夹')
  await expect(page.getByText(UPGRADING)).toHaveCount(0)
})

test('in the Mini App the notice keeps clear of the home indicator', async ({
  page,
}) => {
  await miniApp(page, {
    platform: 'ios',
    fullscreen: true,
    safe: { top: 59, right: 0, bottom: 34, left: 0 },
    content: { top: 46, right: 0, bottom: 0, left: 0 },
  })
  await mockDesktop(page)
  // Over the desktop mock: every request answers that it is upgrading.
  await page.route('**/v1/**', (r) =>
    r.fulfill({
      status: 503,
      headers: { 'X-Midden-Upgrading': '1' },
      json: { error: '服务器正在升级，请稍后再试', code: 'upgrading' },
    }),
  )
  await page.goto('/')
  const text = page.getByText(UPGRADING)
  await expect(text).toBeVisible()
  // Measured where it comes to rest: the notice slides in, and the region
  // eases up to its bottom once Telegram's safe area reaches the page.
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue(
          '--app-inset-bottom',
        ),
      ),
    )
    .toBe('34px')
  await text.evaluate((el) =>
    Promise.all(
      el
        .closest('[role="status"]')!
        .getAnimations({ subtree: true })
        // The spinner turns for as long as the notice shows.
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  )
  const box = (await text.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(
    page.viewportSize()!.height - 34,
  )
})
