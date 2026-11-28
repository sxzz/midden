import { expect, test, type Page } from './test'

// A failed load always says why with 重试, the page cache keeps no failure
// (shown again, it reads again), and the connection coming back reads it by
// itself: an installed app has no reload button of the browser's.

const items = Array.from({ length: 3 }, (_, index) => ({
  id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
  text: `收藏 ${index}`,
  author_name: `作者 ${index}`,
  url: 'https://example.test/post',
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  revision_id: 'r1',
  assets: [],
}))
const post = items[0]!
const slug = 'AbCdEfGhIjKlMnOpQrStUv_-'

/**
 * Mocks the API. Paths in `failing` answer 503 once each time they are
 * listed there, then as usual; `reads` counts every request by path.
 */
async function mock(page: Page) {
  const failing: string[] = []
  const reads = new Map<string, number>()
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    reads.set(path, (reads.get(path) ?? 0) + 1)
    const at = failing.indexOf(path)
    if (at !== -1) {
      failing.splice(at, 1)
      return r.fulfill({ status: 503, json: { error: '服务暂时不可用' } })
    }
    if (path === '/v1/collections') return r.fulfill({ json: { items } })
    if (path === `/v1/public/${slug}`)
      return r.fulfill({
        json: { target: 'folder', name: '公开收藏夹', posts: 1, profiles: 0 },
      })
    if (path === `/v1/public/${slug}/collections`)
      return r.fulfill({ json: { items } })
    const item = items.find((i) => path.endsWith(`/collections/${i.id}`))
    if (item) return r.fulfill({ json: item })
    return r.fulfill({
      json: path.endsWith('/availability')
        ? { available: true }
        : path.endsWith('/count')
          ? { count: items.length, types: { 'x.post': items.length } }
          : { items: [] },
    })
  })
  return {
    /** Fail the next request to `path`. */
    fail: (path: string) => failing.push(path),
    reads: (path: string) => reads.get(path) ?? 0,
  }
}
const alert = (page: Page) => page.getByRole('alert')
const retry = (page: Page) =>
  page.getByRole('button', { name: '重试', exact: true })
const online = (page: Page) =>
  page.evaluate(() => dispatchEvent(new Event('online')))

test('a post that failed to load says why, and 重试 loads it', async ({
  page,
}) => {
  const api = await mock(page)
  await page.goto('/')
  api.fail(`/v1/collections/${post.id}`)
  await page.locator('.row').first().locator('.head').click()
  await expect(alert(page)).toHaveText('服务暂时不可用')
  await retry(page).click()
  await expect(page.getByText('收藏 0').first()).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
})

test('a failed post is read again when opened again, by back and forward too', async ({
  page,
}) => {
  const api = await mock(page)
  await page.goto('/')
  const detail = `/v1/collections/${post.id}`
  api.fail(detail)
  await page.locator('.row').first().locator('.head').click()
  await expect(alert(page)).toHaveText('服务暂时不可用')
  // Back to the list, and the same post again: read again, not the failure.
  await page.getByRole('link', { name: '返回', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await page.locator('.row').first().locator('.head').click()
  await expect(page.getByText('收藏 0').first()).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
  expect(api.reads(detail)).toBe(2)
  // Another post failing, then back and forward: shown again from the
  // page cache, it reads again.
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('收藏库')
  const other = `/v1/collections/${items[1]!.id}`
  api.fail(other)
  await page.locator('.row').nth(1).locator('.head').click()
  await expect(alert(page)).toHaveText('服务暂时不可用')
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await page.goForward()
  await expect(page.getByText('收藏 1').first()).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
  expect(api.reads(other)).toBe(2)
})

test('the list and the post read again by themselves once back online', async ({
  page,
}) => {
  const api = await mock(page)
  api.fail('/v1/collections')
  await page.goto('/')
  await expect(alert(page)).toHaveText('服务暂时不可用')
  await expect(retry(page)).toBeVisible()
  await online(page)
  await expect(page.locator('.row')).toHaveCount(3)
  await expect(alert(page)).toHaveCount(0)
  // Once per event: still failing, it waits for the next one.
  const detail = `/v1/collections/${post.id}`
  api.fail(detail)
  api.fail(detail)
  await page.locator('.row').first().locator('.head').click()
  await expect(alert(page)).toBeVisible()
  await online(page)
  await expect.poll(() => api.reads(detail)).toBe(2)
  await expect(alert(page)).toBeVisible()
  await page.waitForTimeout(500)
  expect(api.reads(detail)).toBe(2)
  await online(page)
  await expect(page.getByText('收藏 0').first()).toBeVisible()
  await expect(alert(page)).toHaveCount(0)
})

test('a public link that failed to load has 重试', async ({ page }) => {
  const api = await mock(page)
  api.fail(`/v1/public/${slug}`)
  await page.goto(`/s/${slug}`)
  await expect(alert(page)).toHaveText('服务暂时不可用')
  await retry(page).click()
  await expect(page.locator('h1')).toHaveText('公开收藏夹')
  await expect(page.getByText('收藏 0')).toBeVisible()
})

test('采集’s records that failed to load have 重试', async ({ page }) => {
  const api = await mock(page)
  api.fail('/v1/captures')
  await page.goto('/captures')
  await expect(alert(page)).toHaveText('服务暂时不可用')
  await retry(page).click()
  await expect(alert(page)).toHaveCount(0)
  expect(api.reads('/v1/captures')).toBeGreaterThanOrEqual(2)
})
