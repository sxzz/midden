import { expect, test, type Page } from './test'

const items = Array.from({ length: 40 }, (_, index) => ({
  id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
  text: `收藏 ${index}`,
  author_name: `作者 ${index}`,
  url: 'https://example.test/post',
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  revision_id: 'r1',
  assets: [],
}))
// The first post is long enough for its page to scroll.
items[0]!.text = Array.from(
  { length: 60 },
  (_, line) => `第 ${line + 1} 段：一段足够长的正文。`,
).join('\n\n')
const PROFILE_ID = '22222222-2222-4222-8222-222222222222'
const profile = {
  ...items[1]!,
  id: PROFILE_ID,
  text: '',
  author_name: '账号',
  url: 'https://x.com/someone',
  graph: {
    root: 'x/x.profile/7',
    entities: [
      {
        key: 'x/x.profile/7',
        type: 'x.profile',
        external_id: '7',
        data: { name: '某人', username: 'someone', metadata: {} },
      },
    ],
    relations: [],
  },
}
const OWN = 'x/x.profile/1'
const OTHER = 'x/x.profile/2'
const graphOf = (key: string) => ({
  nodes: [
    { entity_id: 'c', key, external_id: key.slice(-1), name: `中心 ${key}` },
    {
      entity_id: 'f',
      key: 'x/x.profile/9',
      external_id: '9',
      name: '朋友',
      kind: 'mutual',
    },
  ],
  edges: [],
  total: 1,
  kinds: { following: 0, followers: 0, mutual: 1 },
  lists: { following: {}, followers: {} },
})

async function mock(page: Page, perspectives = [OWN, OTHER]) {
  const graphs: string[] = []
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    const path = url.pathname
    if (path === '/v1/collections') return r.fulfill({ json: { items } })
    if (path === '/v1/collections/perspectives')
      return r.fulfill({
        json: {
          items: perspectives.map((id, i) => ({
            id,
            username: i ? 'friend' : 'me',
            following: {},
            followers: {},
            ...(i ? {} : { own: true }),
          })),
        },
      })
    if (path === '/v1/collections/graph') {
      const of = url.searchParams.get('of')!
      graphs.push(of)
      return r.fulfill({ json: graphOf(of) })
    }
    if (path === '/v1/instance')
      return r.fulfill({ json: { dev: false, litestream: { enabled: false } } })
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    const item = [...items, profile].find(
      (i) => path === `/v1/collections/${i.id}`,
    )
    if (item) return r.fulfill({ json: item })
    return r.fulfill({
      json: path.endsWith('/availability')
        ? { available: true }
        : path.endsWith('/origins') || path.endsWith('/tokens')
          ? []
          : { items: [] },
    })
  })
  return graphs
}
const bar = (page: Page) => page.getByRole('navigation', { name: '主导航' })
/** The bar whether or not it is hidden (and so out of the accessibility tree). */
const barBox = (page: Page) => page.locator('[data-tab-bar-nav]')
const tab = (page: Page, name: string) =>
  bar(page).getByRole('link', { name, exact: true })
const shown = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.body.dataset.tabBar))
    .toBe('shown')
const hidden = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.body.dataset.tabBar))
    .toBe('hidden')

test('moves between the three tabs, lighting the one shown', async ({
  page,
}) => {
  const graphs = await mock(page)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(tab(page, '探索')).toHaveAttribute('aria-current', 'page')
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')
  // The top bar no longer carries what the bottom one does.
  await expect(page.getByRole('link', { name: '采集账号' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Home' })).toHaveCount(0)
  // Capturing is a tab of its own, so the top bar no longer carries it.
  await expect(tab(page, '采集')).toHaveAttribute('href', '/captures')
  await expect(
    page.locator('.bar').getByRole('link', { name: '采集' }),
  ).toHaveCount(0)

  // Relations opens on the owner's own account.
  await tab(page, '关系').click()
  await expect(page.locator('h1')).toHaveText('关系')
  await expect(page).toHaveURL(/\/relations\?of=x\/x\.profile\/1$/)
  await expect(tab(page, '关系')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: /互关/ })).toBeVisible()
  await expect.poll(() => graphs).toEqual([OWN])
  // Another centre from the picker.
  await page.getByRole('group', { name: '显示方式' }).waitFor()
  await page.locator('summary', { hasText: '中心' }).click()
  await page.getByRole('option', { name: /friend/ }).click()
  await expect(page).toHaveURL(/\/relations\?of=x\/x\.profile\/2$/)
  await expect.poll(() => graphs.at(-1)).toBe(OTHER)

  await tab(page, '设置').click()
  await expect(page.locator('h1')).toHaveText('设置')
  await expect(tab(page, '设置')).toHaveAttribute('aria-current', 'page')
  // A section is a page below it, which keeps it lit; tapping it goes
  // back to its root.
  await page.getByRole('link', { name: '管理员面板' }).click()
  await expect(page).toHaveURL(/\/settings\/admin$/)
  await expect(page.locator('h1')).toHaveText('管理员面板')
  await expect(tab(page, '设置')).toHaveAttribute('aria-current', 'page')
  await tab(page, '设置').click()
  await expect(page.locator('h1')).toHaveText('设置')

  // Captures' tabs are its pages.
  await tab(page, '采集').click()
  await expect(page.locator('h1')).toHaveText('采集')
  await page
    .getByRole('navigation', { name: '采集', exact: true })
    .getByRole('link', { name: '定期更新' })
    .click()
  await expect(page).toHaveURL(/\/captures\/watches$/)
  await expect(tab(page, '采集')).toHaveAttribute('aria-current', 'page')

  // Relations returns to the account it was left on.
  await expect(tab(page, '关系')).toHaveAttribute(
    'href',
    '/relations?of=x/x.profile/2',
  )
  await tab(page, '探索').click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await page.locator('.row').first().locator('.head').click()
  await expect(page.locator('h1')).toHaveText('动态')
  await expect(tab(page, '探索')).toHaveAttribute('aria-current', 'page')
  await tab(page, '探索').click()
  await expect(page.locator('h1')).toHaveText('收藏库')
})

test('hides on scrolling down and returns on scrolling up', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(40)
  await shown(page)
  await page.mouse.move(195, 400)
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 200)
  await hidden(page)
  await expect(barBox(page)).toHaveCSS('opacity', '0')
  await page.mouse.wheel(0, -120)
  await shown(page)
  await expect(bar(page)).toHaveCSS('opacity', '1')
  // Tapping the open tab on its root goes back to the top.
  await page.mouse.wheel(0, 400)
  await page.mouse.wheel(0, -60)
  await shown(page)
  await tab(page, '探索').click()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page).toHaveURL(/:\d+\/$/)
  // The list ends above the bar, not behind it.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await shown(page)
  const last = await page.locator('.row').last().boundingBox()
  const top = await bar(page).boundingBox()
  expect(last!.y + last!.height).toBeLessThanOrEqual(top!.y)
})

test('gives way to the multi-select bar', async ({ page }) => {
  await mock(page)
  await page.goto('/')
  await page.getByRole('button', { name: '多选' }).click()
  await hidden(page)
  await expect(page.getByRole('region', { name: '多选' })).toBeVisible()
  await page
    .getByRole('region', { name: '多选' })
    .getByRole('button', { name: '取消' })
    .click()
  await shown(page)
})

test('each tab opens in a new tab with Cmd or Ctrl', async ({
  page,
  context,
}) => {
  await mock(page)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('收藏库')
  const opened = context.waitForEvent('page')
  await tab(page, '设置').click({ modifiers: ['ControlOrMeta'] })
  const other = await opened
  await expect(other).toHaveURL(/\/settings$/)
  await other.close()
  // This page stays where it was.
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('h1')).toHaveText('收藏库')
})

test('Relations shows only the picker without relation data', async ({
  page,
}) => {
  const graphs = await mock(page, [])
  await page.goto('/relations')
  await expect(page.locator('h1')).toHaveText('关系')
  await expect(page.locator('summary', { hasText: '中心' })).toBeVisible()
  await expect(page).toHaveURL(/\/relations$/)
  await expect(page.locator('.graph-page')).toHaveCount(0)
  await expect.poll(() => graphs).toEqual([])
})

test('a public link has no bottom bar', async ({ page }) => {
  await page.route('**/v1/public/**', (r) =>
    r.fulfill({
      json: r.request().url().includes('/collections')
        ? { items: [] }
        : {
            slug: 'AbCdEfGhIjKlMnOpQrStUv_-',
            target: 'folder',
            name: '公开收藏夹',
            posts: 0,
            profiles: 0,
          },
    }),
  )
  await page.goto('/s/AbCdEfGhIjKlMnOpQrStUv_-')
  await expect(page.getByText('公开收藏夹').first()).toBeVisible()
  await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0)
  expect(
    await page.evaluate(() => document.body.dataset.tabBar),
  ).toBeUndefined()
})

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY))

test('each tab returns to the page and scroll it was left on', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await page.locator('.row').first().locator('.head').click()
  await expect(page.locator('h1')).toHaveText('动态')
  const detail = page.url()
  await page.evaluate(() =>
    window.scrollTo(0, (document.body.scrollHeight - innerHeight) / 2),
  )
  const left = await scrollY(page)
  expect(left).toBeGreaterThan(300)
  // Switching away and back: the same post, at the same place.
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')
  await tab(page, '设置').click()
  await expect(page.locator('h1')).toHaveText('设置')
  await page.getByRole('link', { name: '管理员面板' }).click()
  await expect(page).toHaveURL(/\/settings\/admin$/)
  await expect(tab(page, '探索')).toHaveAttribute(
    'href',
    `/collection/${items[0]!.id}`,
  )
  await tab(page, '探索').click()
  await expect(page).toHaveURL(detail)
  await expect(page.locator('h1')).toHaveText('动态')
  await expect.poll(() => scrollY(page)).toBe(left)
  // Settings kept its section too.
  await expect(tab(page, '设置')).toHaveAttribute('href', '/settings/admin')
  // A reload keeps every tab where it was.
  await page.reload()
  await expect(page.locator('h1')).toHaveText('动态')
  await expect.poll(() => scrollY(page)).toBe(left)
  await expect(tab(page, '设置')).toHaveAttribute('href', '/settings/admin')
  // Back goes to Explore's list, never to Settings, which is behind this
  // entry in the browser's history (tab-history.spec.ts).
  await expect(
    page.getByRole('link', { name: '返回', exact: true }),
  ).toHaveAttribute('href', '/')
  await page.getByRole('link', { name: '返回', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(tab(page, '探索')).toHaveAttribute('aria-current', 'page')
  await page.goBack()
  await expect(page).toHaveURL(/\/settings\/admin$/)
  await expect(tab(page, '设置')).toHaveAttribute('aria-current', 'page')
})

test('the open tab, tapped, goes to its root, then to the top', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await page.locator('.row').nth(5).locator('.head').click()
  await expect(page.locator('h1')).toHaveText('动态')
  await tab(page, '探索').click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(page).toHaveURL(/\/$/)
  await page.mouse.move(195, 400)
  await page.mouse.wheel(0, 600)
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  await page.mouse.wheel(0, -60)
  await shown(page)
  await tab(page, '探索').click()
  await expect.poll(() => scrollY(page)).toBe(0)
})

test('the open tab, tapped again, resets it; the first tap still restores it', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/?q=%E6%94%B6%E8%97%8F&sort=saved&order=asc')
  const box = page.getByRole('combobox').first()
  await expect(box).toHaveValue('收藏 sort:saved-asc')
  await page.mouse.move(195, 400)
  await page.mouse.wheel(0, 800)
  await expect.poll(() => scrollY(page)).toBeGreaterThan(300)
  // Away and back: the first tap returns to the list as it was left.
  await page.mouse.wheel(0, -60)
  await shown(page)
  await tab(page, '采集').click()
  await expect(page.locator('h1')).toHaveText('采集')
  await tab(page, '探索').click()
  await expect(page).toHaveURL(/\/\?q=.*sort=saved/)
  await expect(box).toHaveValue('收藏 sort:saved-asc')
  // Tapped again: the plain list, its search box empty, at the top.
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')
  await tab(page, '探索').click()
  await expect(page).toHaveURL(/:\d+\/$/)
  await expect(box).toHaveValue('')
  await expect.poll(() => scrollY(page)).toBe(0)
  // That is what the tab now keeps.
  await tab(page, '采集').click()
  await expect(tab(page, '探索')).toHaveAttribute('href', '/')

  // Captures, on its other tab: back to Capture Records, at the top. (The accounts
  // dialog is modal, so the bar cannot be tapped while it is open.)
  await page.getByRole('link', { name: '定期更新' }).click()
  await expect(page).toHaveURL(/\/captures\/watches$/)
  await expect(tab(page, '采集')).toHaveAttribute('href', '/captures')
  await tab(page, '采集').click()
  await expect(page).toHaveURL(/\/captures$/)
  await expect(page.locator('h1')).toHaveText('采集')
  await expect.poll(() => scrollY(page)).toBe(0)
  // Another tab, and back: Captures kept its reset state.
  await tab(page, '设置').click()
  await expect(tab(page, '采集')).toHaveAttribute('href', '/captures')
})

test('titles a post and an account by what they are', async ({ page }) => {
  await mock(page)
  await page.goto(`/collection/${items[0]!.id}`)
  await expect(page.locator('h1')).toHaveText('动态')
  await expect(page).toHaveTitle('动态 · Midden')
  await page.goto(`/collection/${PROFILE_ID}`)
  await expect(page.locator('h1')).toHaveText('账号')
  await expect(page).toHaveTitle('账号 · Midden')
  await page.goto('/settings')
  await expect(page).toHaveTitle('设置 · Midden')
})

/**
 * What Safari 26 on iOS reads at an edge of the window to colour the room
 * under its toolbar and the status bar, as WebKit's
 * `LocalFrameView::fixedContainerEdges` finds it: the box hit 4px inside the
 * edge's midpoint, up to the first fixed or sticky ancestor at least 90% as
 * wide as the window. A backdrop-filter on any box on that way makes the
 * colour "multiple": Safari fills with the page's colour instead, and keeps
 * that fill when the theme changes. Otherwise the container's background,
 * opaque from 75% up, is the colour: given here as its `rgb` (0–255) and
 * `alpha`. `null` when nothing fixed is there.
 */
const safariEdge = (page: Page, side: 'top' | 'bottom') =>
  page.evaluate((side) => {
    const y = side === 'top' ? 4 : innerHeight - 5
    let box = document.elementFromPoint(innerWidth / 2, y)
    let filtered = false
    for (; box; box = box.parentElement) {
      const style = getComputedStyle(box)
      if (style.backdropFilter !== 'none') filtered = true
      const fixed = style.position === 'fixed' || style.position === 'sticky'
      if (fixed && box.getBoundingClientRect().width >= innerWidth * 0.9) {
        // `rgba(r, g, b, a)`, or `color(srgb r g b / a)` from color-mix.
        const srgb = style.backgroundColor.startsWith('color(')
        const [r, g, b, a = 1] = style.backgroundColor
          .match(/[\d.]+/g)!
          .map(Number)
        return {
          label: box.getAttribute('aria-label'),
          filtered,
          rgb: [r, g, b].map((v) => Math.round(srgb ? v! * 255 : v!)),
          alpha: a,
        }
      }
    }
    return null
  }, side)

test('gives Safari a solid colour under its toolbar and status bar', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(40)
  await shown(page)
  // The bar, still frosted, behind its content rather than on itself.
  await expect(bar(page)).toHaveCSS('backdrop-filter', 'none')
  expect(
    await bar(page).evaluate(
      (nav) => getComputedStyle(nav, '::before').backdropFilter,
    ),
  ).toContain('blur')
  // --card, in each theme: Safari's fill, as the bar over the page.
  for (const [scheme, rgb] of [
    ['light', [255, 255, 255]],
    ['dark', [30, 30, 30]],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect
      .poll(() => safariEdge(page, 'bottom'))
      .toEqual({ label: '主导航', filtered: false, rgb, alpha: 0.88 })
  }
  // The page's tabs, stuck at the top, are the status bar's colour.
  await page.evaluate(() => window.scrollTo(0, 600))
  await expect
    .poll(() => safariEdge(page, 'top'))
    .toEqual({ label: '类型', filtered: false, rgb: [18, 18, 18], alpha: 0.85 })
})

test('leaves no backdrop over the edges while nothing is open', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(40)
  // An element in the top layer has a ::backdrop over the whole window.
  // WebKit's tint hit-tests the edges ignoring pointer-events, takes such
  // a backdrop for a dimming layer and keeps the colour it had: the
  // toast's region, open all the time, would freeze Safari's bars.
  const backdrops = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(':popover-open, dialog[open]')].map(
        (el) => getComputedStyle(el, '::backdrop').display,
      ),
    )
  expect(await page.locator('[role="status"]:popover-open').count()).toBe(1)
  expect(await backdrops()).toEqual(['none'])
})

test('leaves the bottom edge to the page while hidden', async ({ page }) => {
  await mock(page)
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(40)
  await page.mouse.move(195, 400)
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 200)
  await hidden(page)
  // Safari keeps a fixed edge's colour while its box is out of sight but
  // visible; hidden, the bar lets the page show under the toolbar (and
  // leaves the accessibility tree).
  await expect(barBox(page)).toHaveCSS('visibility', 'hidden')
  await expect(bar(page)).toHaveCount(0)
  await page.mouse.wheel(0, -120)
  await shown(page)
  await expect(bar(page)).toHaveCSS('visibility', 'visible')
})
