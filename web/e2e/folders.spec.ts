import { expect, test, type Page } from './test'

// A folder holds posts and accounts alike: the tab is the reader's choice,
// never part of its filter, and updating it covers what the server expands.

const folderId = '00000000-0000-7000-8000-0000000000c1'
const author = {
  key: 'profile',
  type: 'x.profile',
  external_id: '100',
  data: { name: '猫咪账号', username: 'cat' },
}
const profile = {
  id: '77777777-7777-4777-8777-777777777777',
  url: 'https://x.com/cat',
  observed_at: '2026-11-05T08:00:00Z',
  saved_at: '2026-11-01T08:00:00Z',
  revision_id: 'r1',
  author_name: '猫咪账号',
  text: '',
  assets: [],
  graph: { root: 'profile', relations: [], entities: [author] },
}
const post = {
  id: '55555555-5555-4555-8555-555555555555',
  url: 'https://x.com/cat/status/1',
  observed_at: '2026-11-05T08:00:00Z',
  saved_at: '2026-11-05T08:00:00Z',
  revision_id: 'r2',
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
const folder = {
  id: folderId,
  name: '猫',
  filter: 'q=cat',
  count: 2,
  types: { 'x.post': 1, 'x.profile': 1 },
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
}

test('a folder shows posts and accounts in tabs, and updates as expanded', async ({
  page,
}) => {
  const lists: string[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const accounts = (url.searchParams.get('entity_type') ?? '').includes(
      'profile',
    )
    const json = (() => {
      switch (url.pathname) {
        case '/v1/session':
          return {}
        case '/v1/folders':
          return [folder]
        case '/v1/collections':
          lists.push(url.search)
          return { items: [accounts ? profile : post] }
        case '/v1/collections/count':
          return {
            count: 1,
            types: accounts ? { 'x.profile': 1 } : { 'x.post': 1 },
          }
        case '/v1/updates/preview':
          // The server leaves out posts there only through an account.
          return { posts: 1, profiles: 1, listable: 1, name: '猫' }
        default:
          return url.pathname.endsWith('s') ? [] : { items: [] }
      }
    })()
    return route.fulfill({ json })
  })
  await page.goto(`/folder/${folderId}`)
  const tabs = page.getByRole('navigation', { name: '类型' })
  await expect(tabs.getByRole('link', { name: '帖子' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.getByText('一只猫')).toBeVisible()

  await tabs.getByRole('link', { name: '账号' }).click()
  await expect(page).toHaveURL(/tab=profile/)
  await expect(page.getByText('猫咪账号').first()).toBeVisible()
  expect(lists.at(-1)).toContain('q=cat')
  // Another tab is not another filter.
  await expect(page.getByText('筛选条件已修改')).toHaveCount(0)

  await page.getByRole('button', { name: '管理收藏夹' }).click()
  await page.getByRole('menuitem', { name: '更新收藏夹' }).click()
  await expect(
    page.getByRole('dialog', { name: '更新1个账号、1条帖子' }),
  ).toBeVisible()
})

/** The library as a mock: lists and counts answer by the kinds asked for. */
async function mockKinds(page: Page, folders: unknown[], lists: string[]) {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const types = (url.searchParams.get('entity_type') ?? '')
      .split(',')
      .filter(Boolean)
    const posts = !types.length || types.some((t) => t.endsWith('.post'))
    const accounts = !types.length || types.some((t) => t.endsWith('.profile'))
    const json = (() => {
      switch (url.pathname) {
        case '/v1/session':
          return {}
        case '/v1/folders':
          return folders
        case '/v1/collections':
          lists.push(url.search)
          return {
            items: [...(posts ? [post] : []), ...(accounts ? [profile] : [])],
          }
        case '/v1/collections/count':
          return {
            count: (posts ? 3 : 0) + (accounts ? 2 : 0),
            types: {
              ...(posts ? { 'x.post': 3 } : {}),
              ...(accounts ? { 'x.profile': 2 } : {}),
            },
          }
        default:
          return url.pathname.endsWith('s') ? [] : { items: [] }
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

test('posts or accounts typed in a folder’s query are its tab, never its query', async ({
  page,
}) => {
  const lists: string[] = []
  await mockKinds(page, [folder], lists)
  await page.goto(`/folder/${folderId}`)
  await expect(page).toHaveURL(/q=cat/)
  await expect(kindTab(page, '帖子')).toHaveAttribute('aria-current', 'page')

  // Typed, the term goes and the tab it asks for opens.
  await box(page).fill('cat type:profile')
  await box(page).press('Enter')
  await expect(page).toHaveURL(/tab=profile/)
  await expect(box(page)).toHaveValue('cat')
  await expect(kindTab(page, '账号')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.total')).toHaveText('2个账号')
  expect(new URLSearchParams(lists.at(-1)).get('q')).toBe('cat')
  // The tab is not a filter: nothing to save.
  await expect(page.getByText('筛选条件已修改')).toHaveCount(0)

  // As the language spells it otherwise, and on an address.
  await box(page).fill('-type:profile cat')
  await box(page).press('Enter')
  await expect(page).toHaveURL(/tab=post/)
  await expect(box(page)).toHaveValue('cat')
  await page.goto(`/folder/${folderId}?q=cat+type%3A%22account%22&tab=post`)
  await expect(page).toHaveURL(/tab=profile/)
  await expect(page).not.toHaveURL(/type/)
  await expect(box(page)).toHaveValue('cat')
  await expect(page.locator('.total')).toHaveText('2个账号')
  for (const search of lists)
    expect(new URLSearchParams(search).get('q') ?? '').not.toMatch(/type:/)
})

test('a folder’s tabs ask for their own kind of the address’s platforms', async ({
  page,
}) => {
  const lists: string[] = []
  await mockKinds(page, [folder], lists)
  // Types naming posts alone, on a folder of both kinds: a platform.
  await page.goto(`/folder/${folderId}?q=cat&entity_type=x.post`)
  await expect(kindTab(page, '帖子')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.total')).toHaveText('3条')

  await kindTab(page, '账号').click()
  await expect(page).toHaveURL(/tab=profile/)
  await expect(page.locator('.total')).toHaveText('2个账号')
  expect(new URLSearchParams(lists.at(-1)).get('entity_type')).toBe('x.profile')

  await kindTab(page, '帖子').click()
  await expect(page.locator('.total')).toHaveText('3条')
  expect(new URLSearchParams(lists.at(-1)).get('entity_type')).toBe('x.post')
})

test('reset in a folder returns to what it saved', async ({ page }) => {
  const lists: string[] = []
  await mockKinds(page, [folder], lists)
  await page.goto(`/folder/${folderId}?q=dog&media_type=image&tab=profile`)
  // Without the sidebar, above the list.
  await expect(
    page
      .getByRole('main')
      .getByRole('status')
      .filter({ hasText: '筛选条件已修改' }),
  ).toBeVisible()
  // In the column, as the sidebar's card names it.
  const reset = page.getByRole('button', { name: '重置', exact: true })
  await reset.click()
  await expect(page).toHaveURL(/q=cat/)
  await expect(page).not.toHaveURL(/media_type/)
  // The tab stays as it was.
  await expect(page).toHaveURL(/tab=profile/)
  await expect(box(page)).toHaveValue('cat')
  await expect(page.getByText('筛选条件已修改')).toHaveCount(0)
  expect(new URLSearchParams(lists.at(-1)).get('q')).toBe('cat')
  // What it saved leaves nothing to reset.
  await expect(reset).toHaveCount(0)
  // An empty filter is a change to it too.
  await box(page).fill('')
  await box(page).press('Enter')
  await expect(page.getByText('筛选条件已修改')).toBeVisible()
  await reset.click()
  await expect(box(page)).toHaveValue('cat')
  await expect(page.getByText('筛选条件已修改')).toHaveCount(0)
})

test.describe('at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the filter card’s reset in a folder returns to what it saved', async ({
    page,
  }) => {
    await mockKinds(page, [folder], [])
    await page.goto(`/folder/${folderId}`)
    const sidebar = page.getByRole('complementary', { name: '侧栏' })
    const card = sidebar.getByRole('region', { name: '筛选' })
    const reset = card.getByRole('button', { name: '重置' })
    await expect(reset).toBeDisabled()
    await box(page).fill('dog')
    await box(page).press('Enter')
    // At the top of the sidebar, over the filter card, and not in the column.
    const status = sidebar.getByRole('status').filter({
      hasText: '筛选条件已修改',
    })
    await expect(status).toBeVisible()
    await expect(page.getByText('筛选条件已修改')).toHaveCount(1)
    await expect(status.getByRole('button', { name: '保存条件' })).toBeVisible()
    await expect(status.getByRole('button', { name: '另存为' })).toBeVisible()
    const above = await status.boundingBox()
    const under = await card.boundingBox()
    expect(above!.y + above!.height).toBeLessThanOrEqual(under!.y)
    await expect(reset).toBeEnabled()
    await reset.click()
    await expect(page).toHaveURL(/q=cat/)
    await expect(box(page)).toHaveValue('cat')
    await expect(page.getByText('筛选条件已修改')).toHaveCount(0)
    await expect(reset).toBeDisabled()
  })
})
