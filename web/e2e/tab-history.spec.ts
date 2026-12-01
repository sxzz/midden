import { expect, test, type Page } from './test'

// The bottom bar's tabs as browser tabs of their own in one history
// (tab-state.ts): the browser's Back follows the visits across tabs, the
// app's own Back stays in the tab, a tap on the open tab returns to its root
// page as it was, and each page of history keeps its own state
// (entry-state.ts).

const id = (n: number) =>
  `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
/** Long enough for its page to scroll, and for its row to fold. */
const long = Array.from(
  { length: 40 },
  (_, line) => `第 ${line + 1} 段：一段足够长的正文。`,
).join('\n\n')
const items = Array.from({ length: 60 }, (_, index) => ({
  id: id(index),
  text: index < 2 ? long : `收藏 ${index}`,
  author_name: `作者 ${index}`,
  url: 'https://example.test/post',
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  revision_id: 'r1',
  assets: [],
}))
const RECORD = '01a20000-0000-7000-8000-000000000009'
/** A finished capture of the first post, which its page links to. */
const record = {
  id: RECORD,
  job_id: 'job-1',
  collection_id: id(0),
  saved: true,
  url: 'https://x.com/fixture/status/1',
  input: 'https://x.com/fixture/status/1',
  platform: 'x',
  kind: 'post',
  state: 'complete',
  media: { total: 0, ready: 0, failed: 0 },
  created_at: '2026-10-14T08:00:00Z',
  done: true,
  warnings: [],
  media_items: [],
  reasons: [],
}

/**
 * The library in two pages of thirty, one capture record, and Settings.
 * Posts put in `gone` are no longer listed.
 */
async function mock(page: Page, gone = new Set<string>()) {
  const lists: URL[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    const path = url.pathname
    if (path === '/v1/collections') {
      lists.push(url)
      const listed = (from: number, to: number) =>
        items.slice(from, to).filter((item) => !gone.has(item.id))
      return r.fulfill({
        json: url.searchParams.has('cursor')
          ? { items: listed(30, 60) }
          : { items: listed(0, 30), next_cursor: 'second' },
      })
    }
    if (path === '/v1/captures') return r.fulfill({ json: { items: [record] } })
    if (path === `/v1/captures/${RECORD}`) return r.fulfill({ json: record })
    if (path === '/v1/instance')
      return r.fulfill({ json: { dev: false, litestream: { enabled: false } } })
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    if (path === '/v1/tags') return r.fulfill({ json: [] })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    const item = items.find((i) => path === `/v1/collections/${i.id}`)
    if (item) return r.fulfill({ json: item })
    return r.fulfill({
      json:
        path.endsWith('/origins') ||
        path.endsWith('/passkeys') ||
        path.endsWith('/tokens')
          ? []
          : { items: [] },
    })
  })
  return lists
}

/** Telegram's Mini App, its back button pressed with `telegramBack()`. */
async function telegram(page: Page) {
  await page.addInitScript(() => {
    const noop = () => {}
    const shown = (value: string) => {
      document.documentElement.dataset.telegramBack = value
    }
    Object.assign(globalThis, {
      Telegram: {
        WebApp: {
          initData: 'test',
          platform: 'android',
          themeParams: {},
          colorScheme: 'light',
          isVersionAtLeast: () => true,
          HapticFeedback: {
            impactOccurred: noop,
            notificationOccurred: noop,
            // Each tick is counted on the page, for `ticks`.
            selectionChanged: () => {
              const root = document.documentElement
              root.dataset.ticks = String(Number(root.dataset.ticks ?? 0) + 1)
            },
          },
          ready: noop,
          expand: noop,
          onEvent: noop,
          offEvent: noop,
          BackButton: {
            show: () => shown('shown'),
            hide: () => shown('hidden'),
            offClick: noop,
            onClick: (back: () => void) => {
              Object.assign(globalThis, { telegramBack: back })
            },
          },
        },
      },
    })
  })
  // The Mini App signs in with its launch data.
  await page.route('**/v1/auth/telegram', (r) => r.fulfill({ json: {} }))
}
const telegramBack = (page: Page) =>
  page.evaluate(() =>
    (globalThis as unknown as { telegramBack: () => void }).telegramBack(),
  )
const telegramButton = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.telegramBack)
/** How many times this document ticked for a selection. */
const ticks = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset.ticks ?? 0))

const bar = (page: Page) => page.getByRole('navigation', { name: '主导航' })
const tab = (page: Page, name: string) =>
  bar(page).getByRole('link', { name, exact: true })
const lit = (page: Page, name: string) =>
  expect(tab(page, name)).toHaveAttribute('aria-current', 'page')
const backLink = (page: Page) =>
  page.getByRole('link', { name: '返回', exact: true })
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
/** Scroll the page as a reader does, ending on a move up so the bar shows. */
async function scrollDown(page: Page, by: number) {
  await page.mouse.move(195, 400)
  await page.mouse.wheel(0, by + 60)
  await page.mouse.wheel(0, -60)
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.tabBar))
    .toBe('shown')
  // Once it rests: rows above still finding their height move the page.
  let y = -1
  await expect
    .poll(async () => {
      const last = y
      y = await scrollY(page)
      return y === last
    })
    .toBe(true)
  expect(y).toBeGreaterThan(0)
  return y
}
/** Open a row without scrolling it into view first, as a tap does. */
const open = (page: Page, row: number) =>
  page.locator('.row').nth(row).locator('.head').dispatchEvent('click')
const postURL = (n: number) => new RegExp(`/collection/${id(n)}$`)

/** Explore's list, a post, Captures' records, a record: four entries. */
async function visit(page: Page) {
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(30)
  await open(page, 2)
  await expect(page).toHaveURL(postURL(2))
  await expect(page.locator('h1')).toHaveText('帖子')
  await tab(page, '采集').click()
  await expect(page).toHaveURL(/\/captures$/)
  await page.locator('a.record').click()
  await expect(page).toHaveURL(new RegExp(`/captures/${RECORD}$`))
  await expect(page.locator('h1')).toHaveText('采集记录')
  await lit(page, '采集')
}

test('the browser’s Back follows the visits in order, across tabs', async ({
  page,
}) => {
  await mock(page)
  await visit(page)
  // Captures' records, then Explore's post, then Explore's list.
  await page.goBack()
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
  await page.goBack()
  await expect(page).toHaveURL(postURL(2))
  await expect(page.locator('h1')).toHaveText('帖子')
  await lit(page, '探索')
  await page.goBack()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(page.locator('h1')).toHaveText('收藏库')
  await lit(page, '探索')
  // Forward is the same way again, each entry in the tab it was shown in.
  await page.goForward()
  await expect(page).toHaveURL(postURL(2))
  await lit(page, '探索')
  await page.goForward()
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`/captures/${RECORD}$`))
  await lit(page, '采集')
  // A reload stays in the tab the entry was shown in.
  await page.reload()
  await expect(page.locator('h1')).toHaveText('采集记录')
  await lit(page, '采集')
  await expect(tab(page, '探索')).toHaveAttribute(
    'href',
    `/collection/${id(2)}`,
  )
})

test('the app’s own Back never leaves the tab', async ({ page }) => {
  await mock(page)
  await visit(page)
  // From the record to Captures' records, where Back has nowhere to go:
  // Explore's post is behind it in the browser's history, not in the tab's.
  await expect(backLink(page)).toHaveAttribute('href', '/captures')
  await backLink(page).click()
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
  await expect(backLink(page)).toHaveCount(0)
  // Explore again, on the post it was left on, Captures behind it in the
  // browser's history: Back is Explore's list all the same.
  await tab(page, '探索').click()
  await expect(page).toHaveURL(postURL(2))
  await expect(backLink(page)).toHaveAttribute('href', '/')
  await backLink(page).click()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(page.locator('h1')).toHaveText('收藏库')
  await lit(page, '探索')
  await expect(backLink(page)).toHaveCount(0)
  // The browser's Back still returns to where the visit came from.
  await page.goBack()
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
})

test('a link inside a tab never switches tabs, whatever it leads to', async ({
  page,
}) => {
  await mock(page)
  await page.goto(`/captures/${RECORD}`)
  await lit(page, '采集')
  // The record's post: a page of Explore by its address, opened in Captures.
  await page.getByRole('link', { name: '查看收藏' }).click()
  await expect(page).toHaveURL(postURL(0))
  await expect(page.locator('h1')).toHaveText('帖子')
  await lit(page, '采集')
  await expect(backLink(page)).toHaveAttribute('href', `/captures/${RECORD}`)
  // Another tab's root too: it is a page of this tab, with a way back.
  await page.evaluate(() => {
    const link = document.createElement('a')
    link.href = '/settings'
    link.textContent = '设置（链接）'
    document.querySelector('main')!.prepend(link)
  })
  await page.getByRole('link', { name: '设置（链接）' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await lit(page, '采集')
  await expect(backLink(page)).toHaveAttribute('href', `/collection/${id(0)}`)
  // Explore itself was never entered: it opens at its own root.
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')
  await expect(tab(page, '设置')).toHaveAttribute('href', '/settings')
  await backLink(page).click()
  await expect(page).toHaveURL(postURL(0))
  await backLink(page).click()
  await expect(page).toHaveURL(new RegExp(`/captures/${RECORD}$`))
  await lit(page, '采集')
})

test('Telegram’s back button stays in the tab, and hides on its first page', async ({
  page,
}) => {
  await telegram(page)
  await mock(page)
  await visit(page)
  expect(await telegramButton(page)).toBe('shown')
  await telegramBack(page)
  await expect(page).toHaveURL(/\/captures$/)
  await expect.poll(() => telegramButton(page)).toBe('hidden')
  // Pressed all the same (Android's back gesture): it stays.
  await telegramBack(page)
  await page.waitForTimeout(200)
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
  await tab(page, '探索').click()
  await expect(page).toHaveURL(postURL(2))
  await expect.poll(() => telegramButton(page)).toBe('shown')
  await telegramBack(page)
  await expect(page).toHaveURL(/:\d+\/$/)
  await lit(page, '探索')
  await expect.poll(() => telegramButton(page)).toBe('hidden')
})

test('Back pressed again before the first step has arrived stays in the tab', async ({
  page,
}) => {
  await telegram(page)
  await mock(page)
  await visit(page)
  // Twice in one go, the second while the first is still on its way to
  // Captures' records: there Back has nowhere to go, Explore's post is the
  // entry behind.
  await page.evaluate(() => {
    const { telegramBack } = globalThis as unknown as {
      telegramBack: () => void
    }
    telegramBack()
    telegramBack()
  })
  await expect(page).toHaveURL(/\/captures$/)
  await page.waitForTimeout(200)
  await expect(page).toHaveURL(/\/captures$/)
  await lit(page, '采集')
})

test('the open tab, tapped: back to its root page as it was, then reset, then to the top', async ({
  page,
}) => {
  const lists = await mock(page)
  await page.goto('/?q=%E6%94%B6%E8%97%8F&sort=saved&order=asc')
  const box = page.getByRole('combobox').first()
  await expect(box).toHaveValue('收藏')
  await expect(page.locator('.row')).toHaveCount(30)
  // Both pages of the list, and some way down it.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(page.locator('.row')).toHaveCount(60)
  await page.evaluate(() => window.scrollTo(0, 0))
  const left = await scrollDown(page, 900)
  await open(page, 20)
  await expect(page).toHaveURL(postURL(20))
  // Further into the tab, in a page of another tab's address.
  await expect(tab(page, '探索')).toHaveAttribute(
    'href',
    '/?q=%E6%94%B6%E8%97%8F&sort=saved&order=asc',
  )
  const read = lists.length
  // First tap: the list as it was left, filters, pages and scroll.
  await tab(page, '探索').click()
  await expect(page).toHaveURL(/\/\?q=.*sort=saved&order=asc$/)
  await expect(box).toHaveValue('收藏')
  await expect(page.locator('.row')).toHaveCount(60)
  await expect.poll(() => scrollY(page)).toBe(left)
  expect(lists.length).toBe(read)
  await expect(backLink(page)).toHaveCount(0)
  // Second tap, on the root page with filters: the plain root, at the top.
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')
  await tab(page, '探索').click()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(box).toHaveValue('')
  await expect.poll(() => scrollY(page)).toBe(0)
  // Third tap, on the plain root: only back to the top.
  await scrollDown(page, 500)
  await tab(page, '探索').click()
  await expect.poll(() => scrollY(page)).toBe(0)
  await expect(page).toHaveURL(/:\d+\/$/)
  // Nothing was rewritten: the browser's Back is the filtered list again,
  // where it was, then the post the first tap left.
  await page.goBack()
  await expect(page).toHaveURL(/\/\?q=.*sort=saved&order=asc$/)
  await expect(box).toHaveValue('收藏')
  await expect(page.locator('.row')).toHaveCount(60)
  await expect.poll(() => scrollY(page)).toBe(left)
  await page.goBack()
  await expect(page).toHaveURL(postURL(20))
})

test('the same post opened in two tabs is two pages, each with its own state', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await open(page, 0)
  await expect(page).toHaveURL(postURL(0))
  await expect(page.locator('h1')).toHaveText('帖子')
  const inExplore = await scrollDown(page, 700)
  // The same post from Captures' record: a page of its own, at the top.
  await tab(page, '采集').click()
  await page.locator('a.record').click()
  await page.getByRole('link', { name: '查看收藏' }).click()
  await expect(page).toHaveURL(postURL(0))
  await lit(page, '采集')
  await expect.poll(() => scrollY(page)).toBe(0)
  const inCaptures = await scrollDown(page, 250)
  expect(inCaptures).not.toBe(inExplore)
  // Each tab comes back to its own.
  await tab(page, '探索').click()
  await expect(page).toHaveURL(postURL(0))
  await lit(page, '探索')
  await expect.poll(() => scrollY(page)).toBe(inExplore)
  await tab(page, '采集').click()
  await lit(page, '采集')
  await expect.poll(() => scrollY(page)).toBe(inCaptures)
  // And so does every entry of the browser's history, after a reload too.
  await page.reload()
  await expect(page.locator('h1')).toHaveText('帖子')
  await lit(page, '采集')
  await expect.poll(() => scrollY(page)).toBe(inCaptures)
  await page.goBack()
  await lit(page, '探索')
  await expect.poll(() => scrollY(page)).toBe(inExplore)
  await page.goBack()
  await lit(page, '采集')
  await expect.poll(() => scrollY(page)).toBe(inCaptures)
})

test('an earlier entry of a page comes back as that entry was left', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await open(page, 0)
  await expect(page).toHaveURL(postURL(0))
  const first = await scrollDown(page, 300)
  // Away and back by the bar: the same page in a new entry, as it was left;
  // read further there.
  await tab(page, '设置').click()
  await expect(page).toHaveURL(/\/settings$/)
  await tab(page, '探索').click()
  await expect(page).toHaveURL(postURL(0))
  await expect.poll(() => scrollY(page)).toBe(first)
  const second = await scrollDown(page, 600)
  expect(second).toBeGreaterThan(first)
  await tab(page, '设置').click()
  await expect(page).toHaveURL(/\/settings$/)
  // Back through the visits: the later entry where it was left, then the
  // earlier one where that was left, as the browser's own picture of each.
  await page.goBack()
  await expect(page).toHaveURL(postURL(0))
  await expect.poll(() => scrollY(page)).toBe(second)
  await page.goBack()
  await expect(page).toHaveURL(/\/settings$/)
  await page.goBack()
  await expect(page).toHaveURL(postURL(0))
  await expect.poll(() => scrollY(page)).toBe(first)
  // The tab now shows the page as this entry has it.
  await tab(page, '设置').click()
  await tab(page, '探索').click()
  await expect.poll(() => scrollY(page)).toBe(first)
})

test('a page rebuilt after a reload is as it was left: scroll, pages read, what was unfolded', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(30)
  // The first row unfolded, the second left folded.
  const rows = page.locator('.row')
  await rows.nth(0).getByRole('button', { name: '展开' }).click()
  await expect(rows.nth(0).getByRole('button', { name: '展开' })).toHaveCount(0)
  await expect(rows.nth(1).getByRole('button', { name: '展开' })).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(rows).toHaveCount(60)
  await page.evaluate(() => window.scrollTo(0, 0))
  const left = await scrollDown(page, 1500)
  await open(page, 5)
  await expect(page).toHaveURL(postURL(5))
  // Nothing of the list is left in memory after this.
  await page.reload()
  await expect(page.locator('h1')).toHaveText('帖子')
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(rows).toHaveCount(60)
  await expect(rows.nth(0).getByRole('button', { name: '展开' })).toHaveCount(0)
  await expect(rows.nth(1).getByRole('button', { name: '展开' })).toBeVisible()
  await expect.poll(() => scrollY(page)).toBe(left)
  // Opened anew from here, the same list is another page: nothing unfolded,
  // at the top.
  await tab(page, '设置').click()
  await page.evaluate(() => {
    const link = document.createElement('a')
    link.href = '/'
    link.textContent = '收藏库（链接）'
    document.querySelector('main')!.prepend(link)
  })
  await page.getByRole('link', { name: '收藏库（链接）' }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await lit(page, '设置')
  // In another tab the library has a header, for its way back.
  await expect(backLink(page)).toHaveAttribute('href', '/settings')
  await expect.poll(() => scrollY(page)).toBe(0)
  await expect(rows.nth(0).getByRole('button', { name: '展开' })).toBeVisible()
  // Explore's own list is still as it was.
  await tab(page, '探索').click()
  await lit(page, '探索')
  await expect(rows.nth(0).getByRole('button', { name: '展开' })).toHaveCount(0)
  await expect.poll(() => scrollY(page)).toBe(left)
})

test('multi-select comes back with its entry: the mode and what is selected, without a tick', async ({
  page,
}) => {
  const gone = new Set<string>()
  await telegram(page)
  await mock(page, gone)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(30)
  // A post ahead in history, to leave the list for and come back from.
  await open(page, 5)
  await expect(page).toHaveURL(postURL(5))
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('收藏库')
  const bar = page.getByRole('region', { name: '多选' })
  const checked = page.getByRole('checkbox', { checked: true })
  await page.getByRole('button', { name: '多选' }).click()
  await page.getByRole('checkbox').nth(2).click()
  await page.getByRole('checkbox').nth(3).click()
  await expect(bar.getByText('已选2项')).toBeVisible()
  // Starting it ticked once; choosing did not.
  expect(await ticks(page)).toBe(1)
  // Forward and back: the list still in multi-select, the same two chosen.
  await page.goForward()
  await expect(page).toHaveURL(postURL(5))
  await expect(bar).toHaveCount(0)
  await page.goBack()
  await expect(bar.getByText('已选2项')).toBeVisible()
  await expect(checked).toHaveCount(2)
  await expect(page.getByRole('checkbox').nth(2)).toBeChecked()
  await expect(page.getByRole('checkbox').nth(3)).toBeChecked()
  expect(await ticks(page)).toBe(1)
  // A reload rebuilds it from what the entry kept, without a tick; the
  // bottom bar gives way to its bar as when it was started.
  await page.reload()
  await expect(bar.getByText('已选2项')).toBeVisible()
  await expect(checked).toHaveCount(2)
  expect(await ticks(page)).toBe(0)
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.tabBar))
    .toBe('hidden')
  // Left again, and one of the two deleted meanwhile: what is still listed
  // stays selected.
  await page.goForward()
  await expect(page).toHaveURL(postURL(5))
  gone.add(id(3))
  await page.reload()
  await expect(page.locator('h1')).toHaveText('帖子')
  await page.goBack()
  await expect(bar.getByText('已选1项')).toBeVisible()
  await expect(checked).toHaveCount(1)
  await expect(page.getByRole('checkbox').nth(2)).toBeChecked()
  expect(await ticks(page)).toBe(0)
  // Cancelled, it stays off: the next visit finds a plain list.
  await bar.getByRole('button', { name: '取消', exact: true }).click()
  await expect(bar).toHaveCount(0)
  await page.goForward()
  await expect(page).toHaveURL(postURL(5))
  await page.goBack()
  await expect(page.getByRole('button', { name: '多选' })).toBeVisible()
  await expect(bar).toHaveCount(0)
})
