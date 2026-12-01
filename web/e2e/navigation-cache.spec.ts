import { expect, test, type Page } from './test'
import { thumb } from './viewer'

const uuid = (n: number) =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const profileId = uuid(1)
const relatedIds = [11, 12, 13, 14, 15].map(uuid)
const fillerIds = [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].map(uuid)
const base = {
  url: 'https://example.test/item',
  observed_at: '2026-09-30T10:00:00Z',
  saved_at: '2026-09-30T10:00:00Z',
  revision_id: 'revision-1',
}
const profile = {
  ...base,
  id: profileId,
  text: '合成主页简介',
  author_name: '合成主页',
  assets: [],
  graph: {
    root: 'profile',
    relations: [],
    entities: [
      {
        key: 'profile',
        type: 'x.profile',
        external_id: '100',
        data: { username: 'synthetic' },
      },
    ],
  },
}
const post = (id: string, label: string) => ({
  ...base,
  id,
  text: `合成帖子 ${label}`,
  author_name: '合成主页',
  assets: [
    {
      id: `asset-${label}`,
      url: `/v1/assets/asset-${label}?inline=1`,
      mime: 'image/png',
      state: 'ready',
    },
  ],
})
const related = relatedIds.map((id, index) => post(id, String(index + 1)))
const fillers = fillerIds.map((id, index) => post(id, `填充 ${index + 1}`))
/** A post of three images, on the second page of the paged list. */
const albumId = uuid(40)
const album = {
  ...post(albumId, '相册'),
  assets: [1, 2, 3].map((n) => ({
    id: `album-${n}`,
    url: `/v1/assets/album-${n}?inline=1`,
    mime: 'image/png',
    state: 'ready',
    alt_text: `相册 ${n}`,
  })),
}
const details = [profile, ...related, ...fillers, album]

/** Mocks the whole API from synthetic records and records every request. */
async function setup(page: Page) {
  const requests: URL[] = []
  await page.route('https://telegram.org/**', (route) =>
    route.fulfill({ body: '' }),
  )
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path.startsWith('/v1/assets/'))
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#678"/></svg>',
      })
    requests.push(url)
    if (path === '/v1/collections') {
      // Two pages: the album on the second.
      if (url.searchParams.get('q') === 'paged')
        return route.fulfill({
          json: url.searchParams.has('cursor')
            ? { items: [...fillers.slice(7), album] }
            : { items: [profile, ...fillers.slice(0, 7)], next_cursor: 'p2' },
        })
      if (url.searchParams.get('related_to') !== profileId)
        return route.fulfill({ json: { items: [profile, ...fillers] } })
      const ordered =
        url.searchParams.get('order') === 'asc' ? related : related.toReversed()
      return route.fulfill({
        json: url.searchParams.has('cursor')
          ? { items: ordered.slice(3), total_storage_bytes: 2048 }
          : {
              items: ordered.slice(0, 3),
              next_cursor: 'page-2',
              total_storage_bytes: 2048,
            },
      })
    }
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [] } })
    if (path.endsWith('/availability'))
      return route.fulfill({ json: { available: true } })
    if (path.endsWith('/annotation'))
      return route.fulfill({ json: { note: '', tags: [] } })
    if (path === '/v1/tags') return route.fulfill({ json: [] })
    return route.fulfill({
      json: details.find((item) => path === `/v1/collections/${item.id}`) || {},
    })
  })
  return {
    relatedLoads: () =>
      requests.filter(
        (url) =>
          url.pathname === '/v1/collections' &&
          url.searchParams.get('related_to') === profileId,
      ).length,
    detailLoads: (id: string) =>
      requests.filter((url) => url.pathname === `/v1/collections/${id}`).length,
  }
}

const backButton = (page: Page) =>
  page.getByRole('link', { name: '返回', exact: true })
const scrollTo = (page: Page, top: number) =>
  page.evaluate((y) => {
    window.scrollTo(0, y)
    return window.scrollY
  }, top)
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)

test('a profile keeps its related order, layout and pages after a nested post', async ({
  page,
}) => {
  const counts = await setup(page)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`/collection/${profileId}`)
  const list = page.getByRole('region', { name: '关联的收藏' })
  await expect(list.locator('.row')).toHaveCount(3)
  await expect(list.locator('.row').first()).toContainText('合成帖子 5')
  const order = list.getByRole('combobox', { name: '排序方向' })
  await order.selectOption('asc')
  await expect(order).toHaveValue('asc')
  await expect(list.locator('.row').first()).toContainText('合成帖子 1')
  // Reach the second page, then remember the whole list in album layout.
  await scrollTo(page, 100_000)
  await expect(list.locator('.row')).toHaveCount(5)
  const album = list.getByRole('button', { name: '相册', exact: true })
  await album.click()
  await expect(list.locator('.album button')).toHaveCount(5)
  const relatedLoads = counts.relatedLoads()
  expect(counts.detailLoads(profileId)).toBe(1)

  await list.locator('.album button').first().click()
  await page
    .getByRole('dialog')
    .getByRole('link', { name: '查看帖子', exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`/collection/${relatedIds[0]}$`))
  await expect(page.locator('.post .body')).toHaveText('合成帖子 1')
  await backButton(page).click()

  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  // The cached profile keeps its own identity, order, layout and both pages.
  await expect(page.locator('.post .body')).toHaveText('合成主页简介')
  await expect(order).toHaveValue('asc')
  await expect(album).toHaveAttribute('aria-pressed', 'true')
  await expect(list.locator('.album button')).toHaveCount(5)
  expect(counts.relatedLoads()).toBe(relatedLoads)
  expect(counts.detailLoads(profileId)).toBe(1)
  expect(errors).toEqual([])
})

test('the list and a profile each return to their own scroll position', async ({
  page,
}) => {
  const counts = await setup(page)
  await page.goto('/?q=fixture')
  await expect(page.locator('.row')).toHaveCount(13)
  const listScroll = await scrollTo(page, 300)
  expect(listScroll).toBeGreaterThan(0)

  // Dispatch instead of click: a real click would scroll the row into view.
  await page
    .locator('.row', { hasText: '@synthetic' })
    .locator('.head')
    .dispatchEvent('click')
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  await expect.poll(() => scrollY(page)).toBe(0)
  const list = page.getByRole('region', { name: '关联的收藏' })
  await expect(list.locator('.row')).toHaveCount(3)
  await scrollTo(page, 100_000)
  await expect(list.locator('.row')).toHaveCount(5)
  const profileScroll = await scrollTo(page, 600)
  expect(profileScroll).toBeGreaterThan(0)

  await list.locator('.row .head').first().dispatchEvent('click')
  await expect(page).toHaveURL(new RegExp(`/collection/${relatedIds[4]}$`))
  await expect.poll(() => scrollY(page)).toBe(0)

  await backButton(page).click()
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  await expect.poll(() => scrollY(page)).toBe(profileScroll)
  await expect(list.locator('.row')).toHaveCount(5)

  await page.goBack()
  await expect(page).toHaveURL(/\/\?q=fixture$/)
  await expect.poll(() => scrollY(page)).toBe(listScroll)
  await expect(page.locator('.row')).toHaveCount(13)
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  await expect.poll(() => scrollY(page)).toBe(profileScroll)
  await page.goBack()
  await expect.poll(() => scrollY(page)).toBe(listScroll)
  await page
    .locator('.row', { hasText: '@synthetic' })
    .locator('.head')
    .dispatchEvent('click')
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  await expect.poll(() => scrollY(page)).toBe(0)
  // Opened anew it is another page of history, with a view of its own: read
  // again, where going back and forward to the first read nothing.
  expect(counts.detailLoads(profileId)).toBe(2)
})

test('a profile rebuilt after a reload has its related order, layout and pages again', async ({
  page,
}) => {
  await setup(page)
  await page.goto(`/collection/${profileId}`)
  const list = page.getByRole('region', { name: '关联的收藏' })
  await expect(list.locator('.row')).toHaveCount(3)
  const order = list.getByRole('combobox', { name: '排序方向' })
  await order.selectOption('asc')
  await expect(list.locator('.row').first()).toContainText('合成帖子 1')
  await scrollTo(page, 100_000)
  await expect(list.locator('.row')).toHaveCount(5)
  const album = list.getByRole('button', { name: '相册', exact: true })
  await album.click()
  await expect(list.locator('.album button')).toHaveCount(5)
  await list.locator('.album button').first().click()
  await page
    .getByRole('dialog')
    .getByRole('link', { name: '查看帖子', exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`/collection/${relatedIds[0]}$`))
  // Nothing of the profile's view is left in memory after this: what comes
  // back is rebuilt from what its entry of history kept.
  await page.reload()
  await expect(page.locator('.post .body')).toHaveText('合成帖子 1')
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
  await expect(page.locator('.post .body')).toHaveText('合成主页简介')
  await expect(order).toHaveValue('asc')
  await expect(album).toHaveAttribute('aria-pressed', 'true')
  await expect(list.locator('.album button')).toHaveCount(5)
  // The viewer it was left with, on the same item.
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('1 / 5')
})

test('back from a post opened from the viewer: the list as it was, the viewer on the same item', async ({
  page,
}) => {
  await setup(page)
  await page.goto('/?q=paged')
  await expect(page.locator('.row')).toHaveCount(8)
  await scrollTo(page, 100_000)
  await expect(page.locator('.row')).toHaveCount(14)
  const row = page.locator('.row', { hasText: '合成帖子 相册' })
  await row.scrollIntoViewIfNeeded()
  const listScroll = await scrollY(page)
  expect(listScroll).toBeGreaterThan(0)
  await row.getByRole('button', { name: '放大图片' }).nth(1).click()
  const dialog = page.getByRole('dialog')
  const counter = dialog.getByRole('status')
  await expect(counter).toHaveText('2 / 3')
  await thumb(page, 3).click()
  await expect(counter).toHaveText('3 / 3')
  await dialog.getByRole('link', { name: '查看帖子', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/collection/${albumId}$`))
  await expect(dialog).toHaveCount(0)

  // The browser's back (a phone's swipe): both pages read, the search, the
  // viewer on the third image, and the place under it.
  await page.goBack()
  await expect(page).toHaveURL(/\/\?q=paged$/)
  await expect(counter).toHaveText('3 / 3')
  await expect(dialog.getByAltText('相册 3')).toBeVisible()
  await expect(page.locator('.row')).toHaveCount(14)
  await expect(page.getByRole('combobox').first()).toHaveValue('paged')
  await dialog.getByRole('button', { name: '关闭图片' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => scrollY(page)).toBe(listScroll)

  // Left without the viewer, the list comes back without it.
  await row.locator('.head').dispatchEvent('click')
  await expect(page).toHaveURL(new RegExp(`/collection/${albumId}$`))
  await page.goBack()
  await expect(page).toHaveURL(/\/\?q=paged$/)
  await expect.poll(() => scrollY(page)).toBe(listScroll)
  await expect(page.locator('.row')).toHaveCount(14)
  await expect(dialog).toHaveCount(0)
})
