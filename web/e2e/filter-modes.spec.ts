import { expect, test, type Page } from './test'

const TAGS = Array.from({ length: 24 }, (_, i) => ({
  id: `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
  name: `标签${i}`,
}))

test.use({ filterMode: 'basic' })

/** The list's API, answering the filters' reads; the queries it was asked. */
async function mock(page: Page) {
  const queries: URLSearchParams[] = []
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
  await page
    .getByRole('group', { name: '内容', exact: true })
    .getByText('图片')
    .click()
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

test('basic: platforms and post types are chips of any of them, a condition chip each', async ({
  page,
}) => {
  const queries = await mock(page)
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  const choice = (group: string, name: string) =>
    page
      .getByRole('group', { name: group, exact: true })
      .getByRole('button', { name, exact: true })
  const chips = page.locator('.condition-chips li')
  const last = () => {
    const q = queries.at(-1)
    return q && [q.get('entity_type'), q.get('post_type'), q.get('q') || null]
  }
  await choice('平台', 'Instagram').click()
  await choice('平台', 'Telegram').click()
  await choice('动态类型', '引用').click()
  await choice('动态类型', '转发').click()
  await expect(chips).toHaveText(['Instagram', 'Telegram', '引用', '转发'])
  await expect
    .poll(last)
    .toEqual(['instagram.post,telegram.post', 'quote,repost', null])
  await page.screenshot({ path: 'test-results/filter-modes-choices.png' })
  // All the types is none.
  await choice('动态类型', '原创').click()
  await expect(choice('动态类型', '全部')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(chips).toHaveText(['Instagram', 'Telegram'])
  // Each × lifts its value, the others stay.
  await page.getByRole('button', { name: '移除条件：Instagram' }).click()
  await expect(chips).toHaveText(['Telegram'])
  await expect(choice('平台', 'Instagram')).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect.poll(last).toEqual(['telegram.post', null, null])

  // Exclusions from a link are the others, still basic: no syntax left.
  await page.goto(`/?q=${encodeURIComponent('-is:original -platform:x')}`)
  await expect(chips).toHaveText([
    'Instagram',
    'Threads',
    'Telegram',
    '引用',
    '转发',
  ])
  await expect(page.getByRole('combobox', { name: '搜索或筛选' })).toHaveCount(
    0,
  )
  await expect
    .poll(last)
    .toEqual([
      'instagram.post,threads.post,telegram.post',
      'quote,repost',
      null,
    ])
  // Nothing left of the types is no selection: the query keeps it.
  await page.goto(
    `/?q=${encodeURIComponent('-is:original -is:quote -is:repost')}`,
  )
  await expect(page.getByRole('combobox', { name: '搜索或筛选' })).toHaveValue(
    '-is:original -is:quote -is:repost',
  )
})

test('articles and polls are chips beside the media', async ({ page }) => {
  const queries = await mock(page)
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  const media = page.getByRole('group', { name: '内容', exact: true })
  await expect(media.getByRole('button')).toHaveText([
    '全部',
    '图片',
    '视频',
    '纯文字',
    '文章',
    '投票',
  ])
  await media.getByRole('button', { name: '文章：不限' }).click()
  await media.getByRole('button', { name: '投票：不限' }).click()
  await expect
    .poll(() => queries.at(-1)?.get('media_type'))
    .toBe('article,poll')
  const chips = page.locator('.condition-chips li')
  await expect(chips).toHaveText(['文章', '投票'])
  // A second tap excludes it, said in `q`.
  await media.getByRole('button', { name: '投票：包含' }).click()
  await expect.poll(() => queries.at(-1)?.get('q')).toBe('-has:poll')
  await expect(chips).toHaveText(['文章', '非投票'])
})

test('the sort direction is a button; the source state segments', async ({
  page,
}) => {
  const queries = await mock(page)
  await page.goto('/')
  const order = page.getByRole('button', { name: /^排序方向：/ })
  await expect(order).toHaveText('从新到旧')
  await expect(page.getByRole('combobox', { name: '排序方向' })).toHaveCount(0)
  await order.click()
  await expect(order).toHaveAccessibleName('排序方向：从旧到新')
  await expect.poll(() => queries.at(-1)?.get('order')).toBe('asc')
  await page.getByRole('button', { name: /^筛选/ }).click()
  const state = page.getByRole('radiogroup', { name: '原站状态' })
  await expect(state.locator('label')).toHaveText([
    '全部',
    '已删除',
    '作者被封禁',
  ])
  await state.getByText('作者被封禁').click()
  await expect.poll(() => queries.at(-1)?.get('source_state')).toBe('suspended')
  // Alone, the condition's chip says it in full.
  await expect(page.locator('.condition-chips li')).toHaveText([
    '作者被封禁的动态',
  ])
  await state.scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'test-results/filter-modes-panel.png' })
  await page.getByRole('button', { name: '移除条件：作者被封禁的动态' }).click()
  await expect(state.getByRole('radio', { name: '全部' })).toBeChecked()
  await expect.poll(() => queries.at(-1)?.get('source_state')).toBeNull()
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
