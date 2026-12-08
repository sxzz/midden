import { expect, test, type Page } from './test'

// A list's filters, its order, layout and posts/accounts tab are how one page
// shows: changing them replaces the address, so Back leaves the list rather
// than step through them, on the library, in a folder and behind a share.
// Opening another page (a folder) still adds one.

const FOLDER = '00000000-0000-7000-8000-0000000000e1'
const SLUG = 'AbCdEfGhIjKlMnOpQrStUv_-'
const author = {
  key: 'profile',
  type: 'x.profile',
  external_id: '100',
  data: { name: '猫咪账号', username: 'cat' },
}
const post = {
  id: '55555555-5555-4555-8555-555555555555',
  url: 'https://x.com/cat/status/1',
  observed_at: '2026-11-05T08:00:00Z',
  saved_at: '2026-11-05T08:00:00Z',
  created_at: '2026-11-05T08:00:00Z',
  revision_id: 'r1',
  author_name: '猫咪账号',
  text: '一只猫',
  assets: [],
  graph: {
    root: 'post',
    entities: [
      { key: 'post', type: 'x.post', external_id: '1', data: {} },
      author,
    ],
    relations: [{ source: 'post', target: 'profile', type: 'authored_by' }],
  },
}
const profile = {
  ...post,
  id: '77777777-7777-4777-8777-777777777777',
  url: 'https://x.com/cat',
  text: '',
  graph: { root: 'profile', relations: [], entities: [author] },
}

/** The library, a folder of both kinds and a share of it, as a mock. */
async function mock(page: Page) {
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(`/public/${SLUG}`, '')
    const types = url.searchParams.get('entity_type') ?? ''
    const accounts = types.includes('profile')
    const json = (() => {
      switch (path) {
        case '/v1/session':
          return {}
        case `/v1`:
          return {
            slug: SLUG,
            target: 'folder',
            name: '公开收藏夹',
            posts: 1,
            profiles: 1,
          }
        case '/v1/folders':
          return [
            {
              id: FOLDER,
              name: '猫',
              query: 'cat',
              filter: 'q=cat',
              sort: '',
              order: '',
              tz: '',
              count: 2,
              types: { 'x.post': 1, 'x.profile': 1 },
              counted_at: '2026-11-05T08:00:00.000Z',
              stale: false,
              created_at: '2026-11-01T00:00:00.000Z',
              updated_at: '2026-11-01T00:00:00.000Z',
            },
          ]
        case '/v1/collections':
          return { items: [accounts ? profile : post] }
        case '/v1/collections/count': {
          // A folder counts both kinds at once, for its tabs.
          if (!types)
            return { count: 2, types: { 'x.post': 1, 'x.profile': 1 } }
          // Accounts have no media: a list of them leaves it out.
          const media =
            accounts &&
            (url.searchParams.has('media_type') ||
              /has:/.test(url.searchParams.get('q') ?? ''))
          return {
            count: 1,
            types: { [accounts ? 'x.profile' : 'x.post']: 1 },
            ...(media ? { ignored: ['media'] } : {}),
          }
        }
        default:
          return path.endsWith('s') ? [] : { items: [] }
      }
    })()
    return route.fulfill({ json })
  })
}

const box = (page: Page) => page.getByRole('combobox', { name: '搜索或筛选' })
const kindTab = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: '类型' })
    .getByRole('link', { name, exact: true })

/** Search, switch tabs by a tab and by a typed term, order, lay out, clear. */
async function filterAround(page: Page, clear: string) {
  await box(page).fill('cat')
  await box(page).press('Enter')
  await expect(page).toHaveURL(/q=cat/)
  await kindTab(page, '账号').click()
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await box(page).fill('type:post dog')
  await box(page).press('Enter')
  await expect(kindTab(page, '动态')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/q=dog/)
  await page.getByRole('combobox', { name: '排序', exact: true }).selectOption({
    label: '更新时间',
  })
  await expect(page).toHaveURL(/sort=updated/)
  await page.getByRole('button', { name: '相册' }).click()
  await expect(page).toHaveURL(/layout=album/)
  await page.getByRole('button', { name: clear, exact: true }).click()
  await expect(page).not.toHaveURL(/q=dog/)
}

test.beforeEach(({ page }) => mock(page))

test('filtering the library adds no step to go back through', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByText('一只猫')).toBeVisible()
  await filterAround(page, '清除')
  await page.goBack()
  await expect(page).toHaveURL('about:blank')
})

test('the library’s two tabs show one set of filters', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('一只猫')).toBeVisible()
  await box(page).fill('cat has:image')
  await box(page).press('Enter')
  await expect(page).toHaveURL(/q=cat/)
  await page.getByRole('combobox', { name: '排序', exact: true }).selectOption({
    label: '更新时间',
  })
  await expect(page).toHaveURL(/sort=updated/)
  // Posts to accounts: the query, media and an order both have go along.
  await kindTab(page, '账号').click()
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(
    /entity_type=x\.profile(,|%2C)instagram\.profile/,
  )
  await expect(page).toHaveURL(/media_type=image/)
  await expect(page).toHaveURL(/sort=updated/)
  // The order the box says goes along too.
  await expect(box(page)).toHaveValue('cat has:image sort:updated')
  // Accounts to posts, with what was changed there; their followers sort is not
  // the posts', which go back to their default order.
  await box(page).fill('dog')
  await box(page).press('Enter')
  await expect(page).toHaveURL(/q=dog/)
  await page.getByRole('combobox', { name: '排序', exact: true }).selectOption({
    label: '粉丝数',
  })
  await page.getByRole('button', { name: '排序方向：从多到少' }).click()
  await expect(page).toHaveURL(/sort=followers&order=asc/)
  await kindTab(page, '动态').click()
  await expect(kindTab(page, '动态')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/\/\?q=dog$/)
  await expect(box(page)).toHaveValue('dog')
  await expect(
    page.getByRole('combobox', { name: '排序', exact: true }),
  ).toHaveValue('relevance')
  // A kind typed in the box switches as the tab does, filters and all.
  await box(page).fill('type:profile dog')
  await box(page).press('Enter')
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/q=dog/)
  await expect(box(page)).toHaveValue('dog')
  // The tabs replaced the address: Back leaves the list.
  await page.goBack()
  await expect(page).toHaveURL('about:blank')
})

test('tapping Explore again clears the filters of both tabs', async ({
  page,
}) => {
  await page.goto(
    '/?q=cat&entity_type=x.profile%2Cinstagram.profile%2Cthreads.profile%2Ctelegram.profile',
  )
  await expect(box(page)).toHaveValue('cat')
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '探索', exact: true })
    .click()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(kindTab(page, '动态')).toHaveAttribute('aria-current', 'page')
  await expect(box(page)).toHaveValue('')
  await expect(kindTab(page, '账号')).toHaveAttribute(
    'href',
    '/?entity_type=x.profile%2Cinstagram.profile%2Cthreads.profile%2Ctelegram.profile',
  )
  await kindTab(page, '账号').click()
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await expect(box(page)).toHaveValue('')
})

test('the accounts tab says what it leaves out, on the library, in a folder and behind a share', async ({
  page,
}) => {
  const total = page.locator('.layout-bar .total')
  for (const start of [
    '/?media_type=image',
    `/folder/${FOLDER}?q=cat&media_type=image&tab=post`,
    `/s/${SLUG}?media_type=image`,
  ]) {
    await page.goto(start)
    await expect(total, start).toHaveText('1条')
    const counted = page.waitForRequest(
      (r) =>
        r.url().includes('/collections/count') &&
        r.url().includes('entity_type=x.profile'),
    )
    await kindTab(page, '账号').click()
    await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
    // A folder's list names the folder it started from: what it saved
    // applies as saved there, only what was added is left out.
    const from = new URL((await counted).url()).searchParams.get('from_folder')
    expect(from, start).toBe(start.startsWith('/folder/') ? FOLDER : null)
    // Kept in the address, said beside the count.
    await expect(page).toHaveURL(/media_type=image/)
    await expect(total, start).toHaveText('1个账号 · 已忽略：内容')
    // Back on posts it applies again, and nothing is left out.
    await kindTab(page, '动态').click()
    await expect(page).toHaveURL(/media_type=image/)
    await expect(total, start).toHaveText('1条')
  }
})

test('filtering a folder adds no step: Back returns to where it was opened', async ({
  page,
}) => {
  await page.goto('/')
  await page
    .getByRole('navigation', { name: '收藏夹' })
    .getByRole('link', { name: /猫/ })
    .click()
  await expect(page).toHaveURL(new RegExp(`/folder/${FOLDER}`))
  await filterAround(page, '重置')
  await expect(page).toHaveURL(/q=cat/)
  await page.goBack()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(page.getByText('一只猫')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL('about:blank')
})

test('filtering a share’s list adds no step to go back through', async ({
  page,
}) => {
  await page.goto(`/s/${SLUG}`)
  await expect(page.getByText('一只猫')).toBeVisible()
  await filterAround(page, '清除')
  await page.goBack()
  await expect(page).toHaveURL('about:blank')
})

test('a share’s other tab keeps the filters, but not an order it has not', async ({
  page,
}) => {
  await page.goto(`/s/${SLUG}?q=cat&media_type=image&sort=published&order=asc`)
  await expect(box(page)).toHaveValue('cat has:image sort:published-asc')
  await kindTab(page, '账号').click()
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/q=cat/)
  await expect(page).toHaveURL(/media_type=image/)
  await expect(page).toHaveURL(/entity_type=x\.profile/)
  await expect(page).not.toHaveURL(/sort=|order=/)
  await expect(box(page)).toHaveValue('cat has:image')
  await kindTab(page, '动态').click()
  await expect(kindTab(page, '动态')).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(/q=cat/)
  await expect(page).not.toHaveURL(/entity_type/)
  await expect(box(page)).toHaveValue('cat has:image')
})
