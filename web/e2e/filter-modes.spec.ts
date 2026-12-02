import { expect, test, type Page } from './test'

const TAGS = Array.from({ length: 24 }, (_, i) => ({
  id: `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
  name: `标签${i}`,
}))

test.use({ filterMode: 'basic' })

/** The list's API, answering the filters' reads; the queries it was asked. */
async function mock(page: Page) {
  const queries: URLSearchParams[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/tags') return r.fulfill({ json: TAGS })
    if (url.pathname === '/v1/collections') {
      queries.push(url.searchParams)
      // Quotes and reposts at once: no post is both. The controls' own
      // pair stands in for one the server finds among them.
      const asked = decodeURIComponent(url.search)
      const quotes =
        asked.includes('is:quote') || asked.includes('post_type=quote')
      if (
        (quotes && asked.includes('is:repost')) ||
        (quotes && asked.includes('visibility=private'))
      )
        return r.fulfill({
          json: {
            items: [],
            contradiction: {
              terms: [
                'is:quote',
                asked.includes('is:repost') ? 'is:repost' : 'protected:yes',
              ],
            },
          },
        })
    }
    return r.fulfill({ json: { items: [] } })
  })
  return queries
}

test('basic: no query box, a chip per condition; advanced is remembered', async ({
  page,
}) => {
  const queries = await mock(page)
  await page.goto('/')
  const box = page.getByRole('combobox', { name: '搜索或筛选' })
  await expect(box).toHaveCount(0)
  await page.getByRole('button', { name: /^筛选/ }).click()
  const tags = page.getByRole('group', { name: '标签筛选' })
  await tags.getByRole('button', { name: '标签0：不限' }).click()
  await tags.getByRole('button', { name: '标签1：不限' }).click()
  await tags.getByRole('button', { name: '标签1：包含' }).click()
  await page.getByRole('group', { name: '媒体类型' }).getByText('图片').click()
  const chips = page.locator('.condition-chips li')
  await expect(chips).toHaveText(['「标签0」', '非「标签1」', '图片'])
  await expect(page.locator('.filter-summary')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/filter-modes-basic.png' })

  // Each × lifts its own condition.
  await page.getByRole('button', { name: '移除条件：非「标签1」' }).click()
  await expect(chips).toHaveText(['「标签0」', '图片'])
  const last = () => {
    const q = queries.at(-1)
    return q && [q.get('tag'), q.get('not_tag'), q.get('media_type')]
  }
  await expect.poll(last).toEqual([TAGS[0]!.id, null, 'image'])

  // The same controls with the query box, and the summary instead of chips.
  const mode = page.getByRole('radiogroup', { name: '筛选模式' })
  await mode.getByText('高级').click()
  await expect(box).toHaveValue('has:image tag:标签0')
  await expect(page.locator('.filter-summary')).toHaveText('「标签0」 · 图片')
  await expect(chips).toHaveCount(0)
  // Remembered on the device.
  await page.goto('/')
  await expect(box).toBeVisible()
  await page.getByRole('button', { name: /^筛选/ }).click()
  await mode.getByText('基本').click()
  await expect(box).toHaveCount(0)
})

test('a query in the address opens advanced; a contradiction is said where the query is', async ({
  page,
}) => {
  await mock(page)
  await page.goto(`/?q=${encodeURIComponent('is:quote is:repost')}`)
  const box = page.getByRole('combobox', { name: '搜索或筛选' })
  await expect(box).toHaveValue('is:repost is:quote')
  const note = page.getByRole('status').filter({ hasText: '互斥' })
  await expect(note).toHaveText('is:quote 和 is:repost 互斥，没有结果')
  await expect(note).toBeVisible()
  await page.screenshot({ path: 'test-results/filter-modes-conflict.png' })

  // A query with terms keeps advanced, and the switch says why.
  await page.getByRole('button', { name: /^筛选/ }).click()
  const mode = page.getByRole('radiogroup', { name: '筛选模式' })
  await mode.getByText('基本').click()
  await expect(box).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: '语法' })).toHaveText(
    '查询用到了语法，基本模式只能搜索文字。',
  )

  // In basic, by the chips.
  await page.goto('/?post_type=quote&visibility=private')
  await expect(box).toHaveCount(0)
  await expect(page.locator('.condition-chips + p')).toHaveText(
    'is:quote 和 protected:yes 互斥，没有结果',
  )
})

test('basic searches words, syntax as words, and offers advanced', async ({
  page,
}) => {
  const queries = await mock(page)
  await page.goto('/')
  const words = page.getByRole('searchbox', { name: '搜索' })
  await words.fill('is:repost 猫')
  const hint = page.locator('.word-search p')
  // The button's own spaces are not drawn: it is an inline block.
  await expect(hint).toHaveText(
    /^\s*按文字搜索，不解析查询语法。\s*切换到高级\s*$/,
  )
  await words.press('Enter')
  await expect.poll(() => queries.at(-1)?.get('q')).toBe('"is:repost" 猫')
  await expect(page.locator('.condition-chips li')).toHaveText([
    '搜索：is:repost 猫',
  ])
  await page.screenshot({ path: 'test-results/filter-modes-words.png' })
  await hint.getByRole('button', { name: '切换到高级' }).click()
  await expect(page.getByRole('combobox', { name: '搜索或筛选' })).toHaveValue(
    '"is:repost" 猫',
  )
})
