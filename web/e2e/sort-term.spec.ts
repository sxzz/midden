import { expect, test, type Page } from './test'

// `sort:` in the query box: the order moves to the sort control and the
// address's `sort`/`order`, never into `q`; an order the list cannot take
// is said under the box and left for the default. The basic box searches
// it as words.

const post = {
  id: '11111111-1111-4111-8111-111111111111',
  url: 'https://x.com/orla_fixture/status/1',
  text: '排序用的动态',
  author_name: '测试作者',
  published_at: '2026-11-24T08:00:00Z',
  saved_at: '2026-11-25T08:00:00Z',
  observed_at: '2026-11-25T08:00:00Z',
  revision_id: 'r1',
  assets: [],
  warnings: [],
}

/** The library, and the list requests it was asked for. */
async function mock(page: Page) {
  const lists: URLSearchParams[] = []
  await page.context().route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/v1/collections') {
      lists.push(url.searchParams)
      return route.fulfill({ json: { items: [post] } })
    }
    const fixed: Record<string, unknown> = {
      '/v1/session': {},
      '/v1/tags': [],
      '/v1/folders': [],
      '/v1/collections/count': { count: 1, types: {} },
      '/v1/collections/perspectives': { items: [] },
      '/v1/collections/by-link': { id: null },
    }
    return route.fulfill({ json: fixed[path] ?? { items: [] } })
  })
  return lists
}

test.describe('the advanced box', () => {
  test.use({ filterMode: 'advanced' })

  test('sort: sets the order, and says when the list cannot take it', async ({
    page,
  }) => {
    const lists = await mock(page)
    await page.goto('/')
    await expect(page.getByText(post.text)).toBeVisible()
    const box = page.getByRole('combobox', { name: '搜索或筛选' })
    const sort = page.getByRole('combobox', { name: '排序', exact: true })

    await box.fill('猫 sort:published-asc')
    await box.press('Enter')
    await expect(page).toHaveURL(/\?q=%E7%8C%AB&sort=published&order=asc$/)
    await expect(sort).toHaveValue('published')
    await expect(
      page.getByRole('button', { name: '排序方向：从旧到新' }),
    ).toBeVisible()
    await expect(box).toHaveValue('猫 sort:published-asc')
    expect(lists.at(-1)?.get('q')).toBe('猫')

    // The control changed: the box follows.
    await sort.selectOption('updated')
    await expect(box).toHaveValue('猫 sort:updated-asc')

    // A whole value typed is meant, not the longer one offered.
    await box.fill('猫 sort:published')
    await expect(
      page.getByRole('option', { name: /published-asc/ }),
    ).toBeVisible()
    await box.press('Enter')
    await expect(page).toHaveURL(/\?q=%E7%8C%AB&sort=published$/)
    await expect(box).toHaveValue('猫 sort:published')

    // Accounts' counts on the posts tab: said, and the default kept.
    await box.fill('猫 sort:followers')
    await box.press('Enter')
    await expect(page.getByText('粉丝数排序只适用于账号，已忽略')).toBeVisible()
    await expect(page).toHaveURL(/\?q=%E7%8C%AB$/)
    await expect(sort).toHaveValue('relevance')
    await page.screenshot({ path: 'test-results/sort-term-ignored.png' })

    // Malformed: the box says why, nothing is searched.
    const before = lists.length
    await box.fill('猫 OR sort:saved')
    await expect(page.getByText('sort: 不能放在OR或-里')).toBeVisible()
    await box.press('Enter')
    await expect(page).toHaveURL(/\?q=%E7%8C%AB$/)
    expect(lists.length).toBe(before)

    // Another list, here the accounts tab: the note was the posts'.
    await page
      .getByRole('navigation', { name: '类型' })
      .getByRole('link', { name: '账号' })
      .click()
    await expect(page).toHaveURL(/entity_type=/)
    await expect(page.getByText('粉丝数排序只适用于账号，已忽略')).toHaveCount(
      0,
    )
  })

  test('the default order can be written, and is offered', async ({ page }) => {
    await mock(page)
    await page.goto('/')
    await expect(page.getByText(post.text)).toBeVisible()
    const box = page.getByRole('combobox', { name: '搜索或筛选' })
    const sort = page.getByRole('combobox', { name: '排序', exact: true })
    await box.fill('sort:')
    await expect(page.getByRole('option').first()).toContainText(
      'sort:published',
    )
    await expect(page.getByRole('option', { name: /followers/ })).toHaveCount(0)
    await box.fill('sort:published')
    await box.press('Enter')
    await expect(page).toHaveURL(/\?sort=published$/)
    await expect(box).toHaveValue('sort:published')
    // Chosen away and back, the order stays named.
    await sort.selectOption('updated')
    await expect(box).toHaveValue('sort:updated')
    await sort.selectOption('published')
    await expect(box).toHaveValue('sort:published')
    await expect(page).toHaveURL(/\?sort=published$/)
    // Taken out of the box: the default, unnamed.
    await box.fill('')
    await box.press('Enter')
    await expect(page).toHaveURL(/\/$/)
    await expect(box).toHaveValue('')
  })
})

test.describe('the basic box', () => {
  test.use({ filterMode: 'basic' })

  test('searches sort: as words', async ({ page }) => {
    const lists = await mock(page)
    await page.goto('/')
    await expect(page.getByText(post.text)).toBeVisible()
    const box = page.getByRole('searchbox', { name: '搜索' })
    await box.fill('sort:saved')
    await box.press('Enter')
    await expect.poll(() => lists.at(-1)?.get('q')).toBe('"sort:saved"')
    // Words: the list's order is relevance, as for any search.
    expect(lists.at(-1)?.get('sort')).toBe('relevance')
  })
})
