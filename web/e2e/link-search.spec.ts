import { expect, test, type Page } from './test'

// A link pasted into the library's search box opens the post or account it
// names when it is saved (the server's `GET /v1/collections/by-link`), and
// is searched as words, with a note, when it is not.

const listedId = '11111111-1111-4111-8111-111111111111'
const linkedId = '22222222-2222-4222-8222-222222222222'
const SAVED = 'https://fxtwitter.com/orla_fixture/status/1860000000000000001/ja'
const MISSING = 'https://x.com/orla_fixture/status/1860000000000000002'
const NOT_SAVED = '收藏库中没有这个链接的内容，以下是按文字搜索的结果'

const post = (id: string, text: string) => ({
  id,
  url: 'https://x.com/orla_fixture/status/1',
  text,
  author_name: '测试作者',
  published_at: '2026-11-24T08:00:00Z',
  saved_at: '2026-11-25T08:00:00Z',
  observed_at: '2026-11-25T08:00:00Z',
  revision_id: 'r1',
  assets: [],
  warnings: [],
})
const listed = post(listedId, '列表里的动态')
const linked = post(linkedId, '链接指向的动态')

/** The library, and the searches its list was asked for. */
async function mock(page: Page) {
  const searches: string[] = []
  await page.context().route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const q = url.searchParams.get('q') ?? ''
    if (path === '/v1/collections') {
      searches.push(q)
      return route.fulfill({ json: { items: q ? [] : [listed] } })
    }
    const fixed: Record<string, unknown> = {
      '/v1/session': {},
      '/v1/tags': [],
      '/v1/folders': [],
      '/v1/collections/count': { count: q ? 0 : 1, types: {} },
      '/v1/collections/perspectives': { items: [] },
      '/v1/collections/by-link': { id: q === SAVED ? linkedId : null },
      [`/v1/collections/${listedId}`]: listed,
      [`/v1/collections/${linkedId}`]: linked,
    }
    let json = fixed[path]
    if (json === undefined) {
      if (path.endsWith('/availability')) json = { available: true }
      else if (path.endsWith('/annotation')) json = { note: '', tags: [] }
      else if (path === '/v1/shares') json = []
      else json = { items: [] }
    }
    return route.fulfill({ json })
  })
  return searches
}

/** Paste `text` into the field, as the clipboard would. */
async function paste(
  page: Page,
  field: ReturnType<Page['getByRole']>,
  text: string,
) {
  await field.focus()
  await page.evaluate((value) => navigator.clipboard.writeText(value), text)
  await page.keyboard.press('ControlOrMeta+V')
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
})

for (const mode of ['advanced', 'basic'] as const)
  test.describe(`the ${mode} box`, () => {
    test.use({ filterMode: mode })
    const box = (page: Page) =>
      page
        .getByRole('combobox', { name: '搜索或筛选' })
        .or(page.getByRole('searchbox', { name: '搜索' }))

    test('a pasted saved link opens its page; Back returns to the list', async ({
      page,
    }) => {
      const searches = await mock(page)
      await page.goto('/')
      await expect(page.getByText(listed.text)).toBeVisible()
      await paste(page, box(page), SAVED)
      await expect(page).toHaveURL(new RegExp(`/collection/${linkedId}$`))
      await expect(page.getByText(linked.text)).toBeVisible()
      // Nothing was searched for it.
      expect(searches.filter(Boolean)).toEqual([])
      await page.goBack()
      await expect(page).toHaveURL(/\/$/)
      await expect(page.getByText(listed.text)).toBeVisible()
    })

    test('a link not saved is searched as words on Enter, with a note', async ({
      page,
    }) => {
      const searches = await mock(page)
      await page.goto('/')
      await expect(page.getByText(listed.text)).toBeVisible()
      // Pasted, it waits for Enter.
      await paste(page, box(page), MISSING)
      await expect(page.getByText(NOT_SAVED)).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect(page.getByText(NOT_SAVED)).toBeVisible()
      expect(searches).toContain(MISSING)
      await expect(page).toHaveURL(/\/\?/)
      await page.screenshot({ path: `test-results/link-search-${mode}.png` })
    })
  })

test.describe('the sidebar', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('opens a saved link from another page', async ({ page }) => {
    await mock(page)
    await page.goto(`/collection/${listedId}`)
    const sidebar = page.getByRole('complementary', { name: '侧栏' })
    const field = sidebar.getByRole('combobox', { name: '搜索收藏' })
    await field.fill(SAVED)
    await field.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/collection/${linkedId}$`))
    await expect(page.getByText(linked.text).first()).toBeVisible()
  })
})
