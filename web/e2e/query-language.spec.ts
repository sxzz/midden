import { expect, test, type Page } from './test'

// The owner's search box takes the query language: it says how it reads a
// query and where it cannot, completes terms, and is one list with the
// filter controls. Any query saves as a folder. Refresh reads a list again in
// place.

const TAG = '0193b6e0-0000-7000-8000-00000000000a'
const CAT = 'x/x.profile/100'
const TWIN = 'x/x.profile/200'
const FOLDER = '00000000-0000-7000-8000-0000000000d1'

function post(i: number) {
  return {
    id: `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`,
    url: `https://x.com/cat/status/${i}`,
    observed_at: '2026-11-05T08:00:00Z',
    saved_at: '2026-11-05T08:00:00Z',
    revision_id: `r${i}`,
    author_name: '猫咪账号',
    text: `第 ${i} 只猫`,
    assets: [],
    graph: {
      root: 'post',
      entities: [
        { key: 'post', type: 'x.post', external_id: String(i), data: {} },
        {
          key: 'profile',
          type: 'x.profile',
          external_id: '100',
          data: { name: '猫咪账号', username: 'cat' },
        },
      ],
      relations: [{ source: 'post', target: 'profile', type: 'authored_by' }],
    },
  }
}

interface Mock {
  /** The list requests' query strings, in order. */
  lists: URLSearchParams[]
  /** Bodies of the folders written. */
  folders: unknown[]
}

async function mock(page: Page, size = 3): Promise<Mock> {
  const seen: Mock = { lists: [], folders: [] }
  const saved = {
    id: FOLDER,
    name: '链接',
    query: 'domain:a.test',
    filter: null,
    sort: '',
    order: '',
    tz: '',
    count: 1,
    types: { 'x.post': 1 },
    counted_at: '2026-11-05T08:00:00.000Z',
    stale: false,
    created_at: '2026-11-05T08:00:00.000Z',
    updated_at: '2026-11-05T08:00:00.000Z',
  }
  const folders: unknown[] = []
  await page.route('**/v1/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const json = (() => {
      switch (url.pathname) {
        case '/v1/session':
          return {}
        case '/v1/folders':
          if (request.method() === 'POST') {
            seen.folders.push(request.postDataJSON())
            folders.push(saved)
            return saved
          }
          return folders
        case '/v1/tags':
          return [{ id: TAG, name: '猫', collections: 2 }]
        case '/v1/collections':
          seen.lists.push(url.searchParams)
          // A tag the archive does not have, as the server answers it.
          if (url.searchParams.get('q')?.includes('tag:nope'))
            return {
              status: 400,
              body: {
                error: 'Unknown tag nope. GET /agent/v1/tags lists them.',
                code: 'query_invalid',
                kind: 'unknown_tag',
                detail: { value: 'nope' },
                position: 0,
              },
            }
          return {
            items: Array.from({ length: size }, (_, i) => post(i + 1)),
          }
        case '/v1/collections/authors':
          return {
            items: [
              { id: CAT, name: '猫咪账号', count: 3, term: '@cat' },
              // No handle names it alone: its key does.
              { id: TWIN, name: '双胞胎', count: 1 },
            ],
          }
        case '/v1/collections/count':
          return { count: size, types: { 'x.post': size } }
        case '/v1/query/suggest':
          return {
            items:
              url.searchParams.get('kind') === 'handle'
                ? [
                    { value: '@alice', label: 'Alice', count: 3 },
                    { value: '@albert', label: 'Albert', count: 1 },
                  ]
                : [],
          }
        default:
          return url.pathname.endsWith('s') ? [] : { items: [] }
      }
    })()
    if (json && typeof json === 'object' && 'status' in json)
      return route.fulfill({
        status: (json as { status: number }).status,
        json: (json as { body: unknown }).body,
      })
    return route.fulfill({ json })
  })
  return seen
}

const box = (page: Page) => page.getByRole('combobox', { name: '搜索或筛选' })

test('a query filters the list, and the controls show what they can say', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.getByText('第 1 只猫')).toBeVisible()

  await box(page).fill('has:image #猫 cat')
  // How it reads, before it is run.
  await expect(page.getByText('解析为')).toHaveCount(0)
  await box(page).press('Enter')
  await expect(page).toHaveURL(/media_type=image/)
  await expect.poll(() => seen.lists.at(-1)?.get('media_type')).toBe('image')
  expect(seen.lists.at(-1)?.get('q')).toBe('#猫 cat')
  // The box says the whole query; the control says its part.
  await expect(box(page)).toHaveValue('#猫 cat has:image')
  await page.getByRole('button', { name: '筛选' }).click()
  await expect(page.locator('.filter-summary')).toHaveText('图片 · 自定义')

  // A control's change is a term in the box.
  await page
    .getByRole('group', { name: '动态类型' })
    .getByRole('button', { name: '引用', exact: true })
    .click()
  await expect(box(page)).toHaveValue('#猫 cat has:image is:quote')
  await expect.poll(() => seen.lists.at(-1)?.get('post_type')).toBe('quote')

  // A term the box takes off is gone from the control.
  await box(page).fill('#猫 cat is:quote tag:猫')
  await box(page).press('Enter')
  await expect(page).toHaveURL(new RegExp(`tag=${TAG}`))
  await expect.poll(() => seen.lists.at(-1)?.get('media_type')).toBeNull()
  await expect(page.locator('.filter-summary')).toHaveText(
    '「猫」 · 引用 · 自定义',
  )
  // Alternatives across fields stay the query's.
  await box(page).fill('has:image OR is:quote')
  await box(page).press('Enter')
  await expect
    .poll(() => seen.lists.at(-1)?.get('q'))
    .toBe('has:image OR is:quote')
  await expect(page.locator('.filter-summary')).toHaveText('自定义')
})

test('posts or accounts typed in the query are the library’s tab, never its query', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  const kindTab = (name: string) =>
    page
      .getByRole('navigation', { name: '类型' })
      .getByRole('link', { name, exact: true })

  await box(page).fill('cat type:account')
  await box(page).press('Enter')
  await expect(page).toHaveURL(
    /entity_type=x\.profile(,|%2C)instagram\.profile/,
  )
  await expect(kindTab('账号')).toHaveAttribute('aria-current', 'page')
  await expect(box(page)).toHaveValue('cat')
  await expect
    .poll(() => seen.lists.at(-1)?.get('entity_type'))
    .toBe('x.profile,instagram.profile,threads.profile,telegram.profile')
  expect(seen.lists.at(-1)?.get('q')).toBe('cat')
  // Both tabs show one set of filters: the posts tab has the query too.
  await kindTab('动态').click()
  await expect(page).toHaveURL(/\/\?q=cat$/)
  await expect(box(page)).toHaveValue('cat')

  // A platform stays with the kind; from an address too, as the sidebar's
  // search gives one.
  await page.goto('/?entity_type=x.post&q=-type%3Apost+dog')
  await expect(page).toHaveURL(/entity_type=x\.profile&q=dog$/)
  await expect(kindTab('账号')).toHaveAttribute('aria-current', 'page')
  await expect(box(page)).toHaveValue('dog platform:x')
  for (const list of seen.lists)
    expect(list.get('q') ?? '').not.toMatch(/type:/)
})

test('a query it cannot read says why and where, and is not run', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  const before = seen.lists.length
  await box(page).fill('cat (dog')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('这个 ( 没有闭合')
  await expect(alert.locator('mark')).toHaveText('(')
  await expect(box(page)).toHaveAttribute('aria-invalid', 'true')
  await box(page).press('Enter')
  // The caret goes to the place.
  expect(
    await box(page).evaluate((el: HTMLInputElement) => el.selectionStart),
  ).toBe(4)
  expect(seen.lists.length).toBe(before)

  // What only the server knows, said the same way.
  await box(page).fill('tag:nope')
  await box(page).press('Enter')
  await expect(page.getByText('没有标签「nope」')).toBeVisible()

  // A query read otherwise than written says how.
  await box(page).fill('a  b OR c')
  await expect(page.getByText('解析为')).toContainText('(a b) OR c')

  // The terms, with examples.
  await page.getByRole('button', { name: '查询语法' }).click()
  await expect(page.getByRole('dialog', { name: '查询语法' })).toContainText(
    'from:@alice',
  )
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '查询语法' })).toHaveCount(0)
})

test('terms are completed: keys, values and handles the library knows', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  // The list and its count are in, so nothing rewrites the box meanwhile.
  await expect(page.locator('.total')).toHaveText('3条')
  await box(page).click()
  await page.keyboard.type('cat ha')
  await expect(box(page)).toHaveValue('cat ha')
  const options = page.getByRole('listbox', { name: '补全' })
  const option = (name: string | RegExp) =>
    options.getByRole('option', { name })
  // Each step waits for the option it takes to be the chosen one.
  await expect(option('has:')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(box(page)).toHaveValue('cat has:')
  await expect(option('image')).toHaveAttribute('aria-selected', 'true')
  // Articles and polls are content too.
  await expect(option('article')).toBeVisible()
  await expect(option('poll')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(option('video')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(box(page)).toHaveValue('cat has:video ')

  // Handles come from the server, after a pause in typing. Typed on with
  // the keyboard alone: focusing the field again would put the caret at
  // its start when another page of the browser has the focus.
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes('/v1/query/suggest') && r.url().includes('prefix=al'),
  )
  await page.keyboard.type('from:@al')
  await expect(box(page)).toHaveValue('cat has:video from:@al')
  await answered
  await expect(option(/@alice/)).toHaveAttribute('aria-selected', 'true')
  await expect(option(/@albert/)).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(box(page)).toHaveValue('cat has:video from:@alice ')
  // Nothing left to complete: Enter runs it.
  await expect(options).toBeHidden()
  await page.keyboard.press('Enter')
  await expect.poll(() => seen.lists.at(-1)?.get('q')).toBe('cat from:@alice')
  expect(seen.lists.at(-1)?.get('media_type')).toBe('video')
})

test('keys an input method takes are never the box’s', async ({ page }) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.locator('.total')).toHaveText('3条')
  await box(page).click()
  await page.keyboard.type('cat ha')
  const options = page.getByRole('listbox', { name: '补全' })
  const option = (name: string) => options.getByRole('option', { name })
  await expect(option('has:')).toHaveAttribute('aria-selected', 'true')
  const lists = seen.lists.length
  // Choosing and committing the input method's candidates: Chrome says
  // so with isComposing, Safari's committing Enter only with keyCode 229.
  for (const init of [
    { key: 'ArrowDown', isComposing: true },
    { key: 'Enter', isComposing: true },
    { key: 'Tab', isComposing: true },
    { key: 'Escape', isComposing: true },
    { key: 'Enter', keyCode: 229 },
    { key: 'Escape', keyCode: 229 },
  ])
    await box(page).evaluate((el, init) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true }))
    }, init)
  await expect(box(page)).toHaveValue('cat ha')
  await expect(option('has:')).toHaveAttribute('aria-selected', 'true')
  // Committed, the next Enter is the list's again.
  await page.keyboard.press('Enter')
  await expect(box(page)).toHaveValue('cat has:')
  await page.keyboard.press('Escape')
  await expect(options).toBeHidden()
  await box(page).evaluate((el) => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        bubbles: true,
      }),
    )
  })
  // Nor does it run the search: no step of the address, no list read.
  await page.waitForTimeout(300)
  await expect(page).not.toHaveURL(/q=/)
  expect(seen.lists.length).toBe(lists)
})

test('any query saves as a folder, which opens by its query', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await box(page).fill('domain:a.test')
  await box(page).press('Enter')
  await expect.poll(() => seen.lists.at(-1)?.get('q')).toBe('domain:a.test')
  await page.getByRole('button', { name: '存为收藏夹' }).click()
  await page.getByPlaceholder('收藏夹名称').fill('链接')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => seen.folders.length).toBe(1)
  expect(seen.folders[0]).toEqual({ name: '链接', filter: 'q=domain%3Aa.test' })
  await expect(page).toHaveURL(new RegExp(`/folder/${FOLDER}`))
  await expect(box(page)).toHaveValue('domain:a.test')
  await expect(page.getByText('筛选条件已修改')).toHaveCount(0)
})

test('refresh reads the list again with its filters, keeping it and the scroll', async ({
  page,
}) => {
  const seen = await mock(page, 40)
  await page.goto('/?media_type=image')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  await page.mouse.wheel(0, 600)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300)
  const scrolled = await page.evaluate(() => scrollY)
  const before = seen.lists.length
  // Slow, so the turning button and the list kept meanwhile can be seen.
  await page.route('**/v1/collections?*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    await route.fallback()
  })
  const refresh = page.getByRole('button', { name: '刷新' })
  // An icon alone, named by its label and tooltip, right of the layout
  // switcher.
  await expect(refresh).toHaveText('')
  await expect(refresh).toHaveAttribute('title', '刷新')
  await expect(refresh.locator('.i-lucide-rotate-cw')).toBeVisible()
  const switcher = await page
    .getByRole('group', { name: '列表样式' })
    .boundingBox()
  const icon = await refresh.boundingBox()
  expect(icon!.x).toBeGreaterThanOrEqual(switcher!.x + switcher!.width)
  expect(
    Math.abs(icon!.y + icon!.height / 2 - switcher!.y - switcher!.height / 2),
  ).toBeLessThan(2)
  await refresh.evaluate((el: HTMLElement) => el.click())
  await expect(refresh).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByText('第 1 只猫')).toBeAttached()
  await expect(refresh).toHaveAttribute('aria-busy', 'false')
  expect(seen.lists.length).toBeGreaterThan(before)
  expect(seen.lists.at(-1)?.get('media_type')).toBe('image')
  expect(seen.lists.at(-1)?.has('cursor')).toBe(false)
  expect(
    Math.abs((await page.evaluate(() => scrollY)) - scrolled),
  ).toBeLessThan(4)
})

test('behind a share the box takes the query in a share’s sight: a negation and several types, and refresh', async ({
  page,
}) => {
  const lists: URLSearchParams[] = []
  const suggested: string[] = []
  const base = '/v1/public/cats-share'
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith(base))
      return route.fulfill({ status: 401, json: { error: '需要登录' } })
    const rest = url.pathname.slice(base.length)
    if (rest === '/collections') lists.push(url.searchParams)
    if (rest === '/query/suggest') suggested.push(url.search)
    const answers: Record<string, unknown> = {
      '': {
        slug: 'cats-share',
        target: 'folder',
        name: '公开收藏夹',
        posts: 1,
        profiles: 0,
      },
      '/collections': { items: [post(1)] },
      '/collections/count': { count: 1, types: { 'x.post': 1 } },
      '/query/suggest': {
        items: [{ value: '@cat', label: '猫咪账号', count: 1 }],
      },
    }
    return route.fulfill({ json: answers[rest] ?? { items: [] } })
  })
  await page.goto('/s/cats-share')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  // The terms a share takes, and none of the owner's.
  await page.getByRole('button', { name: '查询语法' }).click()
  const help = page.getByRole('dialog', { name: '查询语法' })
  await expect(help).toContainText('from:@alice')
  for (const owner of ['tag:', 'folder:', 'saved:', 'rel:', 'reposted-by:'])
    await expect(help).not.toContainText(owner)
  await page.getByRole('button', { name: '查询语法' }).click()
  // Completed from within the share.
  await box(page).fill('from:@c')
  await expect(page.getByRole('option', { name: /@cat/ })).toBeVisible()
  expect(suggested.at(-1)).toContain('kind=handle')
  await box(page).fill('sav')
  await expect(page.getByRole('listbox', { name: '补全' })).toHaveCount(0)

  await box(page).fill('-has:video (is:original OR is:quote) cat')
  await box(page).press('Enter')
  await expect.poll(() => lists.at(-1)?.get('post_type')).toBe('post,quote')
  expect(lists.at(-1)?.get('q')).toBe('cat -has:video')
  await page.getByRole('button', { name: '筛选' }).click()
  const chip = (group: string, name: string) =>
    page
      .getByRole('group', { name: group, exact: true })
      .getByRole('button', { name: new RegExp(`^${name}：`) })
  const type = (name: string) =>
    page
      .getByRole('group', { name: '动态类型' })
      .getByRole('button', { name, exact: true })
  await expect(chip('内容', '视频')).toHaveAccessibleName('视频：排除')
  await expect(type('原创')).toHaveAttribute('aria-pressed', 'true')
  await expect(type('引用')).toHaveAttribute('aria-pressed', 'true')
  // A tap lets a type go, and the box and the list follow.
  await type('引用').click()
  await expect(box(page)).toHaveValue('cat -has:video is:original')
  await expect.poll(() => lists.at(-1)?.get('post_type')).toBe('post')
  // An excluded type is the others, there too.
  await box(page).fill('cat -is:repost')
  await box(page).press('Enter')
  await expect.poll(() => lists.at(-1)?.get('post_type')).toBe('post,quote')
  await expect(box(page)).toHaveValue('cat (is:original OR is:quote)')
  const count = lists.length
  await page.getByRole('button', { name: '刷新' }).click()
  await expect.poll(() => lists.length).toBeGreaterThan(count)
  expect(lists.at(-1)?.get('q')).toBe('cat')
  expect(lists.at(-1)?.get('post_type')).toBe('post,quote')
  expect([...lists.at(-1)!.keys()]).not.toContain('tag')
})

test('an author picked in the controls is @handle in the box, its key in the list', async ({
  page,
}) => {
  const seen = await mock(page)
  await page.goto('/')
  await expect(page.getByText('第 1 只猫')).toBeVisible()
  await page.getByRole('button', { name: '筛选' }).click()
  await page.locator('summary[aria-label="作者"]').click()
  const authors = page.getByRole('listbox', { name: '作者' })
  await authors.getByRole('option', { name: /猫咪账号/ }).click()
  await expect.poll(() => seen.lists.at(-1)?.getAll('author')).toEqual([CAT])
  await expect(box(page)).toHaveValue('from:@cat')
  // One with no handle of its own is written by its key.
  await authors.getByRole('option', { name: /双胞胎/ }).click()
  await expect(box(page)).toHaveValue(`(from:@cat OR from:${TWIN})`)
  await expect
    .poll(() => seen.lists.at(-1)?.getAll('author').toSorted())
    .toEqual([CAT, TWIN])
  // Typed back, the handle is the control's again, not the query's. The
  // handles offered meanwhile are put away first: Enter would take one.
  await box(page).fill('cat from:@cat')
  await expect(
    page.getByRole('listbox', { name: '补全' }).getByRole('option').first(),
  ).toBeVisible()
  await box(page).press('Escape')
  await expect(page.getByRole('listbox', { name: '补全' })).toBeHidden()
  await box(page).press('Enter')
  await expect.poll(() => seen.lists.at(-1)?.getAll('author')).toEqual([CAT])
  expect(seen.lists.at(-1)?.get('q')).toBe('cat')
  await expect(box(page)).toHaveValue('cat from:@cat')
})

/** Whether a box lies inside the window. */
function inWindow(
  page: Page,
  box: { x: number; y: number; width: number; height: number },
) {
  const { width, height } = page.viewportSize()!
  return (
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= width + 0.5 &&
    box.y + box.height <= height + 0.5
  )
}

/** A card's own surface: a background and a 1 px border. */
const card = (el: Element) => {
  const style = getComputedStyle(el)
  return {
    background: style.backgroundColor !== 'rgba(0, 0, 0, 0)',
    border: style.borderTopWidth,
    radius: style.borderTopLeftRadius,
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the terms open as a card under the box, and put one in (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await mock(page)
    await page.goto('/')
    await expect(page.getByText('第 1 只猫')).toBeVisible()
    await box(page).fill('cat')
    const toggle = page.getByRole('button', { name: '查询语法' })
    await toggle.click()
    const help = page.getByRole('dialog', { name: '查询语法' })
    await expect(help).toBeVisible()
    expect(inWindow(page, (await help.boundingBox())!)).toBe(true)
    expect(await help.evaluate(card)).toEqual({
      background: true,
      border: '1px',
      radius: '12px',
    })
    // Under the box, by group, each example on one line.
    const bar = (await page.locator('.query .bar').boundingBox())!
    expect((await help.boundingBox())!.y).toBeGreaterThanOrEqual(
      bar.y + bar.height,
    )
    await expect(help.getByRole('heading')).toHaveText([
      '组合',
      '人和关系',
      '内容',
      '时间',
      '整理和状态',
      '排序',
    ])
    const row = help.getByRole('button', { name: /^rel:following:@alice/ })
    const line = await row.evaluate((el) => el.getBoundingClientRect().height)
    expect(line).toBeLessThan(40)
    // Keys tinted, values grey as the descriptions, operators apart.
    const colours = await help.evaluate((el) => {
      const colour = (selector: string) =>
        getComputedStyle(el.querySelector(selector)!).color
      return {
        key: colour('.token-key'),
        value: colour('.token-value'),
        op: colour('.token-op'),
        meaning: colour('.meaning'),
      }
    })
    expect(colours.value).toBe(colours.meaning)
    expect(new Set(Object.values(colours)).size).toBe(3)
    // It scrolls inside, not the page.
    const scrolled = await help.evaluate((el) => {
      el.scrollTop = 10_000
      return { top: el.scrollTop, more: el.scrollHeight > el.clientHeight }
    })
    expect(scrolled.more).toBe(true)
    expect(scrolled.top).toBeGreaterThan(0)
    // Esc closes it, and so does its button.
    await page.keyboard.press('Escape')
    await expect(help).toBeHidden()
    await toggle.click()
    await expect(help).toBeVisible()
    await toggle.click()
    await expect(help).toBeHidden()

    // A row puts its key in at the caret, and its values are offered.
    await toggle.click()
    const offered = page.waitForResponse((r) =>
      r.url().includes('/v1/query/suggest'),
    )
    await help.getByRole('button', { name: /^from:@alice/ }).click()
    await expect(help).toBeHidden()
    await expect(box(page)).toHaveValue('cat from:')
    // The field has the caret (by the document's own record: the window
    // may not be the browser's focused one).
    await expect
      .poll(() => box(page).evaluate((el) => document.activeElement === el))
      .toBe(true)
    await offered
    await expect(
      page.getByRole('listbox', { name: '补全' }).getByRole('option', {
        name: /@alice/,
      }),
    ).toBeVisible()
  })

  test(`completions come as a card under the text, with what each means (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await mock(page)
    await page.goto('/')
    await expect(page.getByText('第 1 只猫')).toBeVisible()
    await box(page).click()
    await page.keyboard.type('ta')
    const options = page.getByRole('listbox', { name: '补全' })
    const tag = options.getByRole('option', { name: /^tag:/ })
    await expect(tag).toBeVisible()
    await expect(tag.locator('.option-detail')).toHaveText('标签')
    expect(await options.evaluate(card)).toEqual({
      background: true,
      border: '1px',
      radius: '12px',
    })
    expect(inWindow(page, (await options.boundingBox())!)).toBe(true)
    // Lined up with the text, not the whole row.
    const field = (await box(page).boundingBox())!
    expect(Math.abs((await options.boundingBox())!.x - field.x)).toBeLessThan(2)
    // The keyboard moves through them.
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('s')
    const first = options.getByRole('option').first()
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(first).toHaveAttribute('aria-selected', 'false')
    await expect(options.getByRole('option').nth(1)).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const chosen = await options
      .getByRole('option')
      .nth(1)
      .locator('.option-term')
      .textContent()
    await page.keyboard.press('Enter')
    await expect(box(page)).toHaveValue(chosen!)
  })

  test(`the focus ring is the whole box (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await mock(page)
    await page.goto('/')
    await box(page).fill('cat')
    await box(page).focus()
    const bar = page.locator('.query .bar')
    const ring = await bar.evaluate((el) => {
      const style = getComputedStyle(el)
      return [
        el.matches(':focus-within'),
        style.outlineStyle,
        style.outlineWidth,
      ]
    })
    expect(ring).toEqual([true, 'solid', '2px'])
    expect(
      await box(page).evaluate((el) => getComputedStyle(el).outlineStyle),
    ).toBe('none')
    // Its buttons are the same size, centred in it.
    const centre = (r: { y: number; height: number }) => r.y + r.height / 2
    const barBox = (await bar.boundingBox())!
    for (const name of ['清空搜索框', '查询语法']) {
      const button = (await bar.getByRole('button', { name }).boundingBox())!
      expect([button.width, button.height]).toEqual([32, 32])
      expect(Math.abs(centre(button) - centre(barBox))).toBeLessThan(1)
    }
    await bar.getByRole('button', { name: '清空搜索框' }).click()
    await expect(box(page)).toHaveValue('')
    await expect
      .poll(() => box(page).evaluate((el) => document.activeElement === el))
      .toBe(true)
  })
}
