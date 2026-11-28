import { expect, test, type Page } from './test'

// A list row: its head (名字 @handle · 时间 · 大小), its ⋯ with what the
// post's page offers, mentions as links, several images filling their
// cells, and text that selects instead of opening the post.

const gridId = '55555555-5555-4555-8555-555555555555'
const singleId = '66666666-6666-4666-8666-666666666666'
const profileId = '77777777-7777-4777-8777-777777777777'

const author = {
  key: 'author',
  type: 'x.profile',
  external_id: '100',
  saved_collection_id: profileId,
  data: { name: '山野记录', username: 'mountain_log' },
}
const svg = (w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><path fill="#4a7" d="M0 0h${w}v${h}H0z"/></svg>`
const sizes: Record<string, [number, number]> = {
  a: [600, 1200],
  b: [1600, 900],
  c: [900, 1600],
  d: [1200, 800],
  s: [1200, 800],
}
const photo = (id: string) => ({
  id,
  url: `/v1/assets/${id}?inline=1`,
  download_url: `/v1/assets/${id}?download=1`,
  file_name: `${id}.svg`,
  state: 'ready',
  kind: 'image',
  mime: 'image/svg+xml',
  sensitive: false,
  width: sizes[id]![0],
  height: sizes[id]![1],
})
const post = (
  id: string,
  external: string,
  text: string,
  assets: string[],
) => ({
  id,
  url: `https://x.com/mountain_log/status/${external}`,
  observed_at: '2026-11-25T08:00:00Z',
  saved_at: '2026-11-25T08:00:00Z',
  published_at: '2026-11-24T08:00:00Z',
  revision_id: `r${external}`,
  author_name: '山野记录',
  storage_bytes: 3_355_443,
  text,
  assets: assets.map(photo),
  graph: {
    root: 'post',
    entities: [
      { key: 'post', type: 'x.post', external_id: external, data: {} },
      author,
    ],
    relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
  },
})
const grid = post('1', '1', '四张照片，和@mountain_log一起拍的', [
  'a',
  'b',
  'c',
  'd',
])
grid.id = gridId
const single = post('2', '2', '一张照片', ['s'])
single.id = singleId

const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    share: true,
    delete: true,
    admin: true,
  },
}
const VIEWER = {
  user: { id: 'v1', name: '小明', role: 'viewer' },
  can: {
    capture: false,
    organize: false,
    share: false,
    delete: false,
    admin: false,
  },
}

async function mock(page: Page, session = ADMIN) {
  const context = page.context()
  await context.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await context.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      const [w, h] = sizes[path.split('/', 4)[3]!] ?? [100, 100]
      return route.fulfill({ contentType: 'image/svg+xml', body: svg(w, h) })
    }
    const fixed: Record<string, unknown> = {
      '/v1/session': session,
      '/v1/tags': [],
      '/v1/folders': [],
      '/v1/collections': { items: [grid, single] },
      '/v1/collections/count': { count: 2, types: { 'x.post': 2 } },
      '/v1/collections/perspectives': { items: [] },
      [`/v1/collections/${gridId}`]: grid,
      [`/v1/collections/${singleId}`]: single,
      [`/v1/collections/${profileId}`]: {
        ...single,
        id: profileId,
        url: 'https://x.com/mountain_log',
        text: '',
        assets: [],
        graph: { root: 'author', entities: [author], relations: [] },
      },
      [`/v1/collections/${gridId}/annotation`]: { note: '', tags: [] },
    }
    let json = fixed[path]
    if (json === undefined) {
      if (path.endsWith('/availability')) json = { available: true }
      else if (path === '/v1/shares') json = []
      else json = { items: [] }
    }
    return route.fulfill({ json })
  })
}

const row = (page: Page, text: string) =>
  page.locator('.row', { hasText: text })

test('the head reads 名字 @handle · 时间 · 大小 on one line', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  const head = row(page, '四张照片').locator('.head')
  await expect(head).toHaveText(/^山野记录@mountain_log.+3\.2 MB$/)
  // The dots between are the CSS's own.
  for (const selector of ['.when', '.storage'])
    expect(
      await head
        .locator(selector)
        .evaluate((el) => getComputedStyle(el, '::before').content),
    ).toBe('"·"')
  const box = async (selector: string) =>
    (await head.locator(selector).boundingBox())!
  const handle = await box('.handle')
  const when = await box('.when')
  const size = await box('.storage')
  expect(when.x).toBeGreaterThanOrEqual(handle.x + handle.width)
  expect(size.x).toBeGreaterThanOrEqual(when.x + when.width)
  // Right after the handle, not pushed to the far edge.
  expect(when.x - (handle.x + handle.width)).toBeLessThan(24)
  expect(Math.abs(size.y - when.y)).toBeLessThan(4)
})

test('a row’s ⋯ offers its page’s actions, and a viewer only what they may', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await row(page, '四张照片').getByRole('button', { name: '更多操作' }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText([
    '更新',
    '打开原文',
    '复制链接',
    '我的整理',
    '公开分享',
    '删除此帖所有媒体',
    '删除这条收藏',
  ])
  await expect(
    menu.getByRole('menuitem', { name: '打开原文' }),
  ).toHaveAttribute('href', 'https://x.com/mountain_log/status/1')
  await menu.getByRole('menuitem', { name: '我的整理' }).click()
  const sheet = page.getByRole('dialog', { name: '我的整理' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('textarea')).toBeVisible()
  await expect(page).toHaveURL('/')
  await sheet.getByRole('button', { name: '完成' }).click()
  await expect(sheet).toBeHidden()

  await page.context().clearCookies()
  await page.unrouteAll()
  await page.context().unrouteAll()
  await mock(page, VIEWER)
  await page.goto('/')
  await row(page, '四张照片').getByRole('button', { name: '更多操作' }).click()
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    '打开原文',
    '复制链接',
  ])
})

test('a mention in a row links to the saved account', async ({ page }) => {
  await mock(page)
  await page.goto('/')
  const mention = row(page, '四张照片').getByRole('link', {
    name: '@mountain_log',
    exact: true,
  })
  await expect(mention).toHaveAttribute('href', `/collection/${profileId}`)
  await mention.click()
  await expect(page).toHaveURL(`/collection/${profileId}`)
})

test('several images fill their cells; a single one keeps its shape', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  const tiles = row(page, '四张照片').locator('.tile')
  await expect(tiles).toHaveCount(4)
  for (const tile of await tiles.all()) {
    const img = tile.locator('img')
    await expect(img).toHaveCSS('object-fit', 'cover')
    const [a, b] = [(await tile.boundingBox())!, (await img.boundingBox())!]
    expect(Math.abs(a.width - b.width)).toBeLessThan(2)
    expect(Math.abs(a.height - b.height)).toBeLessThan(2)
  }
  await expect(row(page, '一张照片').locator('.tile img')).toHaveCSS(
    'object-fit',
    'contain',
  )
})

test('dragging over a row’s text selects it; a click opens the post', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  const text = row(page, '一张照片').locator('.preview')
  const box = (await text.boundingBox())!
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, {
    steps: 8,
  })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('一张照片')
  await expect(page).toHaveURL('/')

  // A click in a selection only clears it; with none, a click opens the post.
  await page.mouse.click(box.x + 4, box.y + box.height / 2)
  await expect(page).toHaveURL('/')
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('')
  await page.mouse.click(box.x + 4, box.y + box.height / 2)
  await expect(page).toHaveURL(`/collection/${singleId}`)

  // ⌘/Ctrl-click opens it in a new tab and leaves the list.
  await page.goto('/')
  const opened = page.context().waitForEvent('page')
  await text.click({ modifiers: ['ControlOrMeta'] })
  const tab = await opened
  await expect(tab).toHaveURL(`/collection/${singleId}`)
  await tab.close()
  await expect(page).toHaveURL('/')

  // The head is the row's link for the keyboard.
  await row(page, '一张照片').locator('.head').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`/collection/${singleId}`)
})

test('复制链接 copies the original’s address, from a row and from the post’s page', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock(page)
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  const copied = page.getByRole('status').filter({ hasText: '已复制链接' })
  await page.goto('/')
  await row(page, '一张照片').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '复制链接' }).click()
  await expect(copied).toBeVisible()
  await expect.poll(clipboard).toBe('https://x.com/mountain_log/status/2')

  await page.goto(`/collection/${gridId}`)
  await page
    .locator('.card-actions')
    .getByRole('button', { name: '更多操作' })
    .click()
  await expect(page.getByRole('menu').getByRole('menuitem').first()).toHaveText(
    '复制链接',
  )
  await page.getByRole('menuitem', { name: '复制链接' }).click()
  await expect(copied).toBeVisible()
  await expect.poll(clipboard).toBe('https://x.com/mountain_log/status/1')
})

test('without a clipboard, 复制链接 says to copy by hand', async ({ page }) => {
  // As on plain http and in some web views.
  await page.addInitScript(() => {
    delete (Navigator.prototype as { clipboard?: unknown }).clipboard
  })
  await mock(page)
  await page.goto('/')
  await row(page, '一张照片').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '复制链接' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '请手动复制链接' }),
  ).toBeVisible()
})
