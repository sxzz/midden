import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

/** The library's posts and accounts tabs. */
const kindTab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: '类型' })
    .getByRole('link', { name, exact: true })

/** A value of a row of segments in the filter panel, and picking it. */
const segment = (page: Page, group: RegExp | string, value: string) =>
  page
    .getByRole('radiogroup', { name: group })
    .getByRole('radio', { name: value, exact: true })
const pick = (page: Page, group: RegExp | string, value: string) =>
  page
    .getByRole('radiogroup', { name: group })
    .getByText(value, { exact: true })
    .click()
const VISIBILITY = /^(作者)?可见性$/

const id = '11111111-1111-4111-8111-111111111111'
const profile = {
  id,
  url: 'https://example.test/profile',
  text: '简介',
  author_name: '测试账号',
  observed_at: '2026-09-30T10:00:00Z',
  revision_id: 'r1',
  assets: [],
  graph: {
    root: 'profile',
    relations: [],
    entities: [
      {
        key: 'profile',
        type: 'x.profile',
        data: {
          username: 'fixture',
          metadata: {
            followers: 8320,
            following: 2965,
            statuses: 66883,
            media_count: 6145,
            likes: 202562,
          },
        },
      },
    ],
  },
}

test('platform chips filter by any of the platforms chosen and keep legacy X links', async ({
  page,
}) => {
  let query = new URLSearchParams()
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/collections') query = url.searchParams
    return r.fulfill({ json: { items: [] } })
  })
  const platform = (name: string) =>
    page
      .getByRole('group', { name: '平台', exact: true })
      .getByRole('button', { name, exact: true })
  await page.goto('/')
  await expect
    .poll(() => query.get('entity_type'))
    .toBe('x.post,instagram.post,threads.post,telegram.post')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await expect(platform('全部')).toHaveAttribute('aria-pressed', 'true')
  await platform('Instagram').click()
  await expect.poll(() => query.get('entity_type')).toBe('instagram.post')
  await platform('Telegram').click()
  await expect
    .poll(() => query.get('entity_type'))
    .toBe('instagram.post,telegram.post')
  await page.reload()
  await expect(platform('Instagram')).toHaveAttribute('aria-pressed', 'true')
  await expect(platform('Telegram')).toHaveAttribute('aria-pressed', 'true')
  await expect(platform('X')).toHaveAttribute('aria-pressed', 'false')
  // Each chip wears its platform's logo.
  await expect(platform('Telegram').locator('[class*="i-ri-"]')).toBeVisible()
  // All of them is no filter.
  await platform('Threads').click()
  await platform('X').click()
  await expect
    .poll(() => query.get('entity_type'))
    .toBe('x.post,instagram.post,threads.post,telegram.post')
  await expect(platform('全部')).toHaveAttribute('aria-pressed', 'true')
  await expect(platform('X')).toHaveAttribute('aria-pressed', 'false')
  await kindTab(page, '账号').click()
  await expect
    .poll(() => query.get('entity_type'))
    .toBe('x.profile,instagram.profile,threads.profile,telegram.profile')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await platform('Instagram').click()
  await expect.poll(() => query.get('entity_type')).toBe('instagram.profile')
  await page.goto('/?entity_type=x.post')
  await expect.poll(() => query.get('entity_type')).toBe('x.post')
  await expect(platform('X')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/?entity_type=x.profile')
  await expect.poll(() => query.get('entity_type')).toBe('x.profile')
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
})

test('entity tabs share their filters and mobile statistic layout', async ({
  page,
}) => {
  const queries: URLSearchParams[] = []
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/collections') queries.push(url.searchParams)
    return r.fulfill({
      json:
        url.pathname === `/v1/collections/${id}`
          ? profile
          : url.pathname.endsWith('/availability')
            ? { available: true }
            : { items: [profile] },
    })
  })
  const type = () => queries.at(-1)?.get('entity_type')
  await page.goto('/')
  await expect(
    page.locator('.head').filter({ hasText: '测试账号' }),
  ).toBeVisible()
  expect(type()).toBe('x.post,instagram.post,threads.post,telegram.post')
  const posts = kindTab(page, '动态')
  const accounts = kindTab(page, '账号')
  await expect(posts).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await pick(page, VISIBILITY, '公开')
  await expect.poll(() => queries.at(-1)?.get('visibility')).toBe('public')
  await accounts.click()
  await expect(accounts).toHaveAttribute('aria-current', 'page')
  await expect
    .poll(type)
    .toBe('x.profile,instagram.profile,threads.profile,telegram.profile')
  // The posts tab's filter comes along: both tabs show one set of filters.
  expect(queries.at(-1)?.get('visibility')).toBe('public')
  await expect(page).toHaveURL(/visibility=public/)
  await expect(page.getByRole('button', { name: /^筛选/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  // An account has no author, media or sensitivity to filter by.
  await expect(page.locator('summary[aria-label="作者"]')).toHaveCount(0)
  await expect(page.locator('[aria-label="内容"]')).toHaveCount(0)
  await expect(page.getByLabel('敏感内容', { exact: true })).toHaveCount(0)
  await pick(page, VISIBILITY, '私密')
  await expect.poll(() => queries.at(-1)?.get('visibility')).toBe('private')
  expect(type()).toBe(
    'x.profile,instagram.profile,threads.profile,telegram.profile',
  )
  await posts.click()
  await expect(segment(page, VISIBILITY, '私密')).toBeChecked()
  // Its list was left with other filters, so it reads again.
  await expect
    .poll(type)
    .toBe('x.post,instagram.post,threads.post,telegram.post')
  expect(queries.at(-1)?.get('visibility')).toBe('private')
  const requests = queries.length
  await accounts.click()
  await expect(segment(page, VISIBILITY, '私密')).toBeChecked()
  // Its list was left with the same filters: kept, not asked for again.
  expect(queries.length).toBe(requests)
  await page.reload()
  await expect(accounts).toHaveAttribute('aria-current', 'page')
  await expect
    .poll(type)
    .toBe('x.profile,instagram.profile,threads.profile,telegram.profile')
  expect(queries.at(-1)?.get('visibility')).toBe('private')
  // Clearing drops the filters, not the tab.
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await expect.poll(() => queries.at(-1)?.get('visibility')).toBeNull()
  expect(type()).toBe(
    'x.profile,instagram.profile,threads.profile,telegram.profile',
  )
  await expect(accounts).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: '清除' })).toHaveCount(0)
  // Accounts also order by their counts, most first unless asked; posts
  // have none to order by.
  const sort = page.getByLabel('排序', { exact: true })
  await sort.selectOption('followers')
  await expect.poll(() => queries.at(-1)?.get('sort')).toBe('followers')
  await expect(
    page.getByRole('button', { name: /^排序方向：/ }),
  ).toHaveAccessibleName('排序方向：从多到少')
  await sort.selectOption('updated')
  await expect.poll(() => queries.at(-1)?.get('sort')).toBe('updated')
  // An order posts have too comes along to them.
  await posts.click()
  await expect(sort).toHaveValue('updated')
  await expect(page).toHaveURL(/sort=updated/)
  await accounts.click()
  await sort.selectOption('followers')
  await expect.poll(() => queries.at(-1)?.get('sort')).toBe('followers')
  // One they lack goes back to their default.
  await posts.click()
  await expect(sort.locator('option[value="followers"]')).toHaveCount(0)
  await expect(sort.locator('option[value="following"]')).toHaveCount(0)
  await expect(sort).toHaveValue('published')
  await expect(page).not.toHaveURL(/sort=/)
  await accounts.click()
  await expect(sort).toHaveValue('saved')
  await page.locator('.head').filter({ hasText: '测试账号' }).click()
  for (const width of [320, 390, 560]) {
    await page.setViewportSize({ width, height: 844 })
    const counts = page.locator('.stat dd')
    await expect(counts).toHaveCount(5)
    for (const count of await counts.all()) {
      expect(
        await count.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          const rects = [...range.getClientRects()]
          return (
            rects.length === 1 &&
            rects[0]!.right <= document.documentElement.clientWidth
          )
        }),
      ).toBe(true)
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'test-results/profile-stats-mobile.png' })
})

test('Chinese filters support multiple media, date bounds and storage order', async ({
  page,
}) => {
  let query = new URLSearchParams()
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/collections') query = url.searchParams
    return r.fulfill({
      json: { items: [{ ...profile, storage_bytes: 2097152 }] },
    })
  })
  await page.goto('/')
  await expect(page.locator('.row .storage')).toContainText('2.0 MB')
  await page.getByRole('button', { name: /^筛选/ }).click()
  const media = (name: string) =>
    page
      .getByRole('group', { name: '内容', exact: true })
      .getByRole('button', { name: new RegExp(`^${name}：`) })
  await media('图片').click()
  await media('视频').click()
  // No date field is on screen until a custom range is asked for.
  const range = page.getByLabel('收藏日期', { exact: true })
  await expect(page.getByLabel('收藏开始日期')).toHaveCount(0)
  // A quick range stays relative: the server counts the days each time.
  await range.selectOption('7d')
  await expect.poll(() => query.get('saved_within')).toBe('7d')
  expect(query.get('tz')).toBeTruthy()
  expect(query.get('saved_from')).toBeNull()
  expect(query.get('saved_before')).toBeNull()
  await expect(page.locator('.filter-summary')).toContainText('最近7天')
  await range.selectOption('custom')
  // The fields start at the days the quick range covered.
  await expect(page.getByLabel('收藏开始日期')).not.toHaveValue('')
  await page.getByLabel('收藏开始日期').fill('2026-09-01')
  await page.getByLabel('收藏结束日期').fill('2026-09-30')
  await pick(page, VISIBILITY, '私密')
  await expect.poll(() => query.get('visibility')).toBe('private')
  await expect.poll(() => query.get('media_type')).toBe('image,video')
  await expect.poll(() => query.get('saved_from')).toBeTruthy()
  await expect.poll(() => query.get('saved_before')).toBeTruthy()
  await page.reload()
  await expect(page.getByLabel('收藏日期', { exact: true })).toHaveValue(
    'custom',
  )
  await expect(page.getByLabel('收藏开始日期')).toHaveValue('2026-09-01')
  await expect(media('图片')).toHaveAccessibleName('图片：包含')
  await expect(media('视频')).toHaveAccessibleName('视频：包含')
  await page.getByLabel('排序', { exact: true }).selectOption('storage')
  await expect.poll(() => query.get('sort')).toBe('storage')
  // Two directions: one button that says the one shown, and turns it over.
  const order = page.getByRole('button', { name: /^排序方向：/ })
  await expect(order).toHaveText('从大到小')
  await expect(order).toHaveAccessibleName('排序方向：从大到小')
  await order.click()
  await expect.poll(() => query.get('order')).toBe('asc')
  await expect(order).toHaveText('从小到大')
  await expect(order.locator('.i-lucide-arrow-up-narrow-wide')).toBeVisible()
  await order.click()
  await expect.poll(() => query.get('order')).toBeNull()
  await expect(order).toHaveText('从大到小')
  await order.click()
  await expect.poll(() => query.get('order')).toBe('asc')
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await expect.poll(() => query.get('media_type')).toBeNull()
  await expect(page.getByLabel('收藏日期', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('收藏开始日期')).toHaveCount(0)
})

test('author dropdown searches names but filters by stable identity', async ({
  page,
}) => {
  let query = new URLSearchParams()
  // The last two are different accounts under one display name: picking one
  // must send only its own id, never the shared name.
  const authors = [
    { id: 'x/x.profile/1', name: '作者甲', count: 3 },
    { id: 'x/x.profile/2', name: "作者乙, O'Reilly", count: 2 },
    { id: 'x/x.profile/3', name: "作者乙, O'Reilly", count: 1 },
  ]
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    // Searches and resolves selections like the server.
    if (url.pathname === '/v1/collections/authors') {
      const q = url.searchParams.get('q') || ''
      const wanted = url.searchParams.getAll('author')
      return r.fulfill({
        json: {
          items: authors.filter((author) =>
            wanted.length
              ? wanted.includes(author.id)
              : author.name.includes(q),
          ),
        },
      })
    }
    if (url.pathname === '/v1/collections') query = url.searchParams
    return r.fulfill({ json: { items: [profile] } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await page.locator('summary[aria-label="作者"]').click()
  await page.getByRole('option', { name: '作者甲', exact: true }).click()
  await page.getByRole('searchbox', { name: '搜索作者' }).fill('乙')
  const list = page.getByRole('listbox', { name: '作者', exact: true })
  await expect(list.getByRole('option')).toHaveCount(2)
  await list
    .getByRole('option', { name: authors[1]!.name, exact: true })
    .first()
    .click()
  await expect
    .poll(() => query.getAll('author'))
    .toEqual([authors[0]!.id, authors[1]!.id])
  await page.reload()
  await page.locator('summary[aria-label="作者"]').click()
  // The same-named account that was not chosen stays unselected.
  await expect(
    page.getByRole('option', { name: '作者甲', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  const named = page.getByRole('option', {
    name: authors[1]!.name,
    exact: true,
  })
  await expect(named.nth(0)).toHaveAttribute('aria-selected', 'true')
  await expect(named.nth(1)).toHaveAttribute('aria-selected', 'false')
  await page.getByRole('option', { name: '作者甲', exact: true }).click()
  await expect.poll(() => query.getAll('author')).toEqual([authors[1]!.id])
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await expect.poll(() => query.getAll('author')).toEqual([])
})

test('sensitive filter applies immediately and clears', async ({ page }) => {
  let query = new URLSearchParams()
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/collections/authors')
      return r.fulfill({ json: { items: [] } })
    if (url.pathname === '/v1/collections') query = url.searchParams
    return r.fulfill({ json: { items: [profile] } })
  })
  await page.goto('/')
  const panel = page.getByRole('button', { name: /^筛选/ })
  await panel.click()
  // Segments in a row, as the source state's.
  const sensitive = page.getByRole('radiogroup', { name: '敏感内容' })
  await expect(sensitive.locator('label')).toHaveText(['全部', '包含', '不含'])
  await pick(page, '敏感内容', '包含')
  await expect.poll(() => query.get('sensitive')).toBe('contains')
  await expect(page.locator('.filter-summary')).toHaveText('包含敏感内容')
  await pick(page, '敏感内容', '不含')
  await expect.poll(() => query.get('sensitive')).toBe('not_contains')
  await page.reload()
  await expect(segment(page, '敏感内容', '不含')).toBeChecked()
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await expect.poll(() => query.get('sensitive')).toBeNull()
})

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the sort pickers read at the filter card’s size, their selects 16px against iOS’s zoom', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.goto('/')
    const sort = page.getByRole('combobox', { name: '排序', exact: true })
    await expect(sort).toBeVisible()
    const size = (locator: ReturnType<Page['locator']>) =>
      locator.evaluate((el) => getComputedStyle(el).fontSize)
    const toggle = page.getByRole('button', { name: '筛选' })
    const shown = sort.locator('xpath=..').locator('.sort-value')
    await expect(shown).toHaveText('发布时间')
    expect(await size(shown)).toBe(await size(toggle))
    expect(await size(sort)).toBe('16px')
    // Picking still goes through the select.
    await sort.selectOption('updated')
    await expect(shown).toHaveText('更新时间')
  })
})
