import { expect, ICON, test, type Locator, type Page } from './test'

// A list row: its head (name @handle · time · size), its overflow menu with what the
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
  data: {
    name: '山野记录',
    username: 'mountain_log',
    metadata: { verification: { verified: true, type: 'organization' } },
  },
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
Object.assign(grid.graph.entities[0]!.data, {
  photo_tags: [
    { position: 1, users: [{ username: 'tag_fixture', id: '37' }] },
    {
      position: 3,
      users: [
        { username: 'tag_other', id: '38' },
        { username: 'tag_fixture', id: '37' },
      ],
    },
  ],
})
// The first tagged account is saved here (the server's `saved_photo_tags`).
Object.assign(grid.graph.entities[0]!, {
  saved_photo_tags: [
    {
      key: 'photo_tag_0',
      type: 'x.profile',
      external_id: '37',
      saved_collection_id: profileId,
      data: { username: 'tag_fixture' },
      assets: [
        {
          id: 'face',
          url: '/v1/assets/face?inline=1',
          state: 'ready',
          kind: 'image',
          mime: 'image/svg+xml',
          purpose: 'avatar',
          sensitive: false,
        },
      ],
    },
  ],
})
const single = post('2', '2', '一张照片', ['s'])
single.id = singleId

const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    tidy: true,
    share: true,
    delete: true,
    admin: true,
  },
}
const VIEWER = {
  user: { id: 'v1', name: '小明', role: 'user' },
  can: {
    capture: false,
    organize: false,
    tidy: false,
    share: false,
    delete: false,
    admin: false,
  },
}

async function mock(page: Page, session = ADMIN, shares: unknown[] = []) {
  const context = page.context()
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
      else if (path === '/v1/shares') json = shares
      else json = { items: [] }
    }
    return route.fulfill({ json })
  })
}

const row = (page: Page, text: string) =>
  page.locator('.row', { hasText: text })

test('shows the tagged account under the photos in the list and on the post', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  // Everyone tagged on any photo, once each, on one line behind an icon.
  const tags = row(page, '四张照片').locator('.photo-tags')
  await expect(tags).toHaveCount(1)
  await expect(tags).toHaveText('@tag_fixture、@tag_other')
  await expect(tags.getByRole('img', { name: '照片圈人' })).toBeVisible()
  // Saved here: its page in the app, with its avatar; otherwise the
  // platform's profile, with none.
  const saved = tags.getByRole('link', { name: '@tag_fixture' })
  await expect(saved).toHaveAttribute('href', `/collection/${profileId}`)
  await expect(saved.locator('img')).toHaveAttribute(
    'src',
    '/v1/assets/face?inline=1',
  )
  const other = tags.getByRole('link', { name: '@tag_other' })
  await expect(other).toHaveAttribute('href', 'https://x.com/tag_other')
  await expect(other.locator('img')).toHaveCount(0)
  await row(page, '四张照片').locator('.head').click()
  const onPost = page.locator('article.post .photo-tags')
  await expect(onPost).toHaveCount(1)
  await expect(onPost).toHaveText('@tag_fixture、@tag_other')
  // Icon, avatar and names share one line, the avatar no taller than it.
  const icon = (await onPost.locator(ICON).boundingBox())!
  const name = (await onPost.getByRole('link').last().boundingBox())!
  const avatar = (await onPost.locator('img').boundingBox())!
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2
  expect(Math.abs(middle(icon) - middle(name))).toBeLessThan(3)
  expect(Math.abs(middle(avatar) - middle(name))).toBeLessThan(3)
  const text = (await onPost.locator('.users').boundingBox())!
  expect(avatar.height).toBeLessThanOrEqual(text.height)
  expect(avatar.height).toBeGreaterThanOrEqual(text.height - 4)
  // Apart from the media above it.
  const media = (await page
    .locator('article.post .media-group')
    .first()
    .boundingBox())!
  const line = (await onPost.boundingBox())!
  expect(line.y - (media.y + media.height)).toBeGreaterThanOrEqual(8)
  // The saved account opens its page in the app.
  await onPost.getByRole('link', { name: '@tag_fixture' }).click()
  await expect(page).toHaveURL(new RegExp(`/collection/${profileId}$`))
})

test('the header wraps within the row and the body aligns with the name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await mock(page)
  await page.goto('/')
  const item = row(page, '四张照片')
  const head = item.locator('.head')
  await expect(head.locator('.identity')).toHaveText('山野记录')
  await expect(head.locator('.byline')).toHaveText(/^@mountain_log.+3\.2 MB$/)
  // The dots between are the CSS's own.
  for (const selector of ['.when', '.storage'])
    expect(
      await head
        .locator(selector)
        .evaluate((el) => getComputedStyle(el, '::before').content),
    ).toBe('"·"')
  const box = async (locator: ReturnType<Page['locator']>) =>
    (await locator.boundingBox())!
  const name = await box(head.locator('.identity'))
  const handle = await box(head.locator('.handle'))
  const when = await box(head.locator('.when'))
  const size = await box(head.locator('.storage'))
  // Two lines: the name, then the rest in a row.
  expect(handle.y).toBeGreaterThanOrEqual(name.y + name.height - 1)
  expect(when.x).toBeGreaterThanOrEqual(handle.x + handle.width)
  expect(size.x).toBeGreaterThanOrEqual(when.x + when.width)
  expect(Math.abs(size.y - handle.y)).toBeLessThan(4)
  // ⋯ is a circle at the right, centred on the two lines.
  const more = await box(item.getByRole('button', { name: '更多操作' }))
  expect(more.width).toBe(more.height)
  const lines = await box(head)
  expect(
    Math.abs(more.y + more.height / 2 - (lines.y + lines.height / 2)),
  ).toBeLessThan(2)
  expect(more.x).toBeGreaterThan(lines.x + lines.width)
  await expect(head.getByRole('img', { name: '已认证' })).toBeVisible()
  // No card's corners: the card's colour, a hairline at each end.
  await expect(item.locator('..')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  )
  await expect(item.locator('..')).toHaveCSS('border-top-width', '1px')
  await expect(item.locator('..')).toHaveCSS('border-bottom-width', '1px')
  await expect(item.locator('..')).toHaveCSS('border-top-style', 'solid')
  await expect(item.locator('..')).toHaveCSS('border-radius', '0px')
  await expect(item.locator('..')).toHaveCSS('margin-left', '0px')
  const avatar = await box(item.locator('.avatar-link'))
  const text = await box(item.locator('.preview'))
  expect(text.x).toBe(name.x)
  expect(text.y).toBeGreaterThan(avatar.y + avatar.height)
  await page.setViewportSize({ width: 1280, height: 860 })
  // Measured together and polled: the page around the row is still taking
  // its desktop layout for a few frames, and boxes read one call apart
  // could come from different frames (CI once saw the head 40px below the
  // avatar).
  await expect
    .poll(() =>
      item.evaluate((el) => {
        const rect = (selector: string) =>
          el.querySelector(selector)!.getBoundingClientRect()
        const [name, handle, head, avatar, text] = [
          '.identity',
          '.handle',
          '.head',
          '.avatar-link',
          '.preview',
        ].map(rect) as DOMRect[]
        return {
          // Name and handle on one line.
          oneLine: Math.abs(name!.y - handle!.y) < 6,
          headOnAvatar: Math.abs(Math.round(head!.y - avatar!.y)),
          gapUnderHead: Math.round(text!.y - head!.y - head!.height),
          textBesideAvatar: text!.y < avatar!.y + avatar!.height,
        }
      }),
    )
    .toEqual({
      oneLine: true,
      headOnAvatar: 0,
      gapUnderHead: 4,
      textBesideAvatar: true,
    })
})

test('a row’s ⋯ offers its page’s actions, and a viewer only what they may', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await row(page, '四张照片').getByRole('button', { name: '更多操作' }).click()
  const menu = page.getByRole('menu')
  // The original opens from an item of its own, ahead of the links' rows.
  await expect(menu.getByRole('menuitem').filter({ hasText: /\S/ })).toHaveText(
    [
      '更新',
      '打开X原帖',
      '复制X链接',
      '复制本站链接',
      '我的整理',
      '公开分享',
      '删除这条动态的所有媒体',
      '删除这条收藏',
    ],
  )
  const original = menu.getByRole('menuitem', { name: '打开X原帖' })
  await expect(original).toHaveAttribute(
    'href',
    'https://x.com/mountain_log/status/1',
  )
  await expect(original).toHaveAttribute('target', '_blank')
  await menu.getByRole('menuitem', { name: '我的整理' }).click()
  const sheet = page.getByRole('dialog', { name: '我的整理' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('textarea')).toBeVisible()
  await expect(page).toHaveURL('/')
  await sheet.getByRole('button', { name: '关闭' }).click()
  await expect(sheet).toBeHidden()

  await page.context().clearCookies()
  await page.unrouteAll()
  await page.context().unrouteAll()
  await mock(page, VIEWER)
  await page.goto('/')
  await row(page, '四张照片').getByRole('button', { name: '更多操作' }).click()
  await expect(
    page.getByRole('menu').getByRole('menuitem').filter({ hasText: /\S/ }),
  ).toHaveText(['打开X原帖', '复制X链接', '复制本站链接'])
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

test('copy link copies the original’s address, from a row and from the post’s page', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock(page)
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  const copied = page.getByRole('status').filter({ hasText: '已复制X链接' })
  await page.goto('/')
  await row(page, '一张照片').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '复制X链接' }).click()
  await expect(copied).toBeVisible()
  await expect.poll(clipboard).toBe('https://x.com/mountain_log/status/2')

  await page.goto(`/collection/${gridId}`)
  await page
    .locator('.card-actions')
    .getByRole('button', { name: '更多操作' })
    .click()
  // Up and down go from row to row; a browser's rows have no second button.
  const menu = page.getByRole('menu')
  const item = (name: string) => menu.getByRole('menuitem', { name })
  await expect(menu.getByRole('menuitem').first()).toHaveText('复制X链接')
  // The card links to the original already: its row only copies here.
  await expect(item('打开X原帖')).toHaveCount(0)
  await item('复制X链接').focus()
  await page.keyboard.press('ArrowDown')
  await expect(item('复制本站链接')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(item('公开分享')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(item('复制X链接')).toBeFocused()
  await page.getByRole('menuitem', { name: '复制X链接' }).click()
  await expect(copied).toBeVisible()
  await expect.poll(clipboard).toBe('https://x.com/mountain_log/status/1')
})

test('in a browser, someone with Telegram bound copies the Mini App’s link too', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock(page)
  await page.route('**/v1/login-methods', (route) =>
    route.fulfill({
      json: {
        passkeys: [],
        telegram: {
          bot: 'ExampleBot',
          owner: false,
          binding: {
            name: '山野',
            username: null,
            created_at: '2026-01-01T00:00:00Z',
          },
          pending: null,
        },
        can: { remove_passkey: false, unbind_telegram: true },
      },
    }),
  )
  await page.goto('/')
  await row(page, '一张照片').getByRole('button', { name: '更多操作' }).click()
  const item = page.getByRole('menuitem', { name: '复制Telegram链接' })
  await expect(
    page.getByRole('menu').getByRole('menuitem').filter({ hasText: '链接' }),
  ).toHaveText(['复制X链接', '复制本站链接', '复制Telegram链接'])
  await item.click()
  await expect(
    page.getByRole('status').filter({ hasText: '已复制Telegram链接' }),
  ).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`https://t.me/ExampleBot?startapp=c_${singleId}`)
})

test('the original opens from its own item; a link’s row shares the link alone through the system', async ({
  page,
}) => {
  // Linux Chromium has no share sheet: a stand-in records what it is given,
  // and is closed without sharing when asked.
  await page.addInitScript(() => {
    const shared: ShareData[] = []
    let cancel = false
    Object.assign(globalThis, {
      shared,
      cancelShare: () => (cancel = true),
    })
    navigator.share = (data?: ShareData) => {
      shared.push(data!)
      return cancel
        ? Promise.reject(new DOMException('Share canceled', 'AbortError'))
        : Promise.resolve()
    }
  })
  await mock(page)
  await page.goto('/')
  const more = row(page, '一张照片').getByRole('button', { name: '更多操作' })
  await more.click()
  const menu = page.getByRole('menu')
  const item = (name: string) => menu.getByRole('menuitem', { name })
  await expect(item('打开X原帖')).toHaveAttribute(
    'href',
    'https://x.com/mountain_log/status/2',
  )
  await expect(item('打开X原帖')).toHaveAttribute('target', '_blank')
  // This site's link is the page already: it shares, and does not open.
  await expect(item('分享本站链接')).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /^打开/ })).toHaveCount(1)
  // The copy rows keep only their share at the end.
  await expect(menu.locator('.action-row a')).toHaveCount(1)
  await item('打开X原帖').focus()
  await page.keyboard.press('ArrowDown')
  await expect(item('复制X链接')).toBeFocused()
  // Left and right go along a row: copy, share.
  await page.keyboard.press('ArrowRight')
  await expect(item('分享X链接')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(item('分享X链接')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(item('复制X链接')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  // The row's buttons pass as one going down.
  await page.keyboard.press('ArrowDown')
  await expect(item('复制本站链接')).toBeFocused()
  await item('分享本站链接').click()
  await expect(menu).toBeHidden()
  const shared = () =>
    page.evaluate(() => (globalThis as unknown as { shared: unknown[] }).shared)
  await expect
    .poll(shared)
    .toEqual([{ url: new URL(`/collection/${singleId}`, page.url()).href }])
  // Closing the share sheet is no failure.
  await page.evaluate(() =>
    (globalThis as unknown as { cancelShare: () => void }).cancelShare(),
  )
  await more.click()
  await item('分享X链接').click()
  await expect.poll(async () => (await shared()).length).toBe(2)
  await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(
    0,
  )
})

test.describe('with touch', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('the link rows’ share buttons fit a narrow phone’s sheet, rows as tall as before', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      navigator.share = async () => {}
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await mock(page)
    await page.goto('/')
    await row(page, '一张照片').getByRole('button', { name: '更多操作' }).tap()
    const rows = page.getByRole('dialog').locator('.action-row[data-ends="1"]')
    await expect(rows).toHaveCount(2)
    // Opening is an action of its own, as tall as any.
    const opener = page
      .getByRole('dialog')
      .getByRole('link', { name: '打开X原帖' })
    expect((await opener.boundingBox())!.height).toBe(52)
    for (const one of await rows.all()) {
      const box = (await one.boundingBox())!
      // An action's own height (3.25rem).
      expect(box.height).toBe(52)
      const [copy, ...ends] = await one
        .locator('button, a')
        .evaluateAll((els) =>
          els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect),
        )
      // The label on one line, clear of the icons.
      const label = await one
        .locator('.action > span:last-child')
        .evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return [
            range.getClientRects().length,
            el.getBoundingClientRect().right,
          ]
        })
      expect(label[0]).toBe(1)
      expect(ends.length).toBeGreaterThan(0)
      for (const end of ends) {
        expect(end.right).toBeLessThanOrEqual(copy!.right)
        expect(end.left).toBeGreaterThanOrEqual(label[1]!)
      }
    }
  })
})

test('without a clipboard, copy link says to copy by hand', async ({
  page,
}) => {
  // As on plain http and in some web views.
  await page.addInitScript(() => {
    delete (Navigator.prototype as { clipboard?: unknown }).clipboard
  })
  await mock(page)
  await page.goto('/')
  await row(page, '一张照片').getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '复制X链接' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '请手动复制链接' }),
  ).toBeVisible()
})

/** The row's own background, pressed or not. */
const background = (page: Page, text: string) =>
  row(page, text).evaluate((el) => getComputedStyle(el).backgroundColor)
/** Press `target` (its middle, or `x` from its left) and read the row's background. */
async function pressed(page: Page, text: string, target: Locator, x?: number) {
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + (x ?? box.width / 2), box.y + box.height / 2)
  await page.mouse.down()
  const color = await background(page, text)
  return color
}

test('only a press on the row’s own surface presses the row', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  const grid = row(page, '四张照片')
  // Under the pointer the row has its hover shade; a press darkens it.
  await grid.hover()
  const hovered = await background(page, '四张照片')

  // Its text (before the mention): the row is pressed, and opens the post.
  expect(await pressed(page, '四张照片', grid.locator('.preview'), 4)).not.toBe(
    hovered,
  )
  await page.mouse.up()
  await expect(page).toHaveURL(`/collection/${gridId}`)
  await page.goBack()

  // A mention is a link of its own: the row neither presses nor opens.
  const mention = grid.getByRole('link', { name: '@mountain_log', exact: true })
  expect(await pressed(page, '四张照片', mention)).toBe(hovered)
  await page.mouse.up()
  await expect(page).toHaveURL(`/collection/${profileId}`)
  await page.goBack()

  // ⋯ opens its menu; a choice in it leaves the row alone.
  const more = grid.getByRole('button', { name: '更多操作' })
  expect(await pressed(page, '四张照片', more)).toBe(hovered)
  await page.mouse.up()
  const choice = page.getByRole('menuitem', { name: '我的整理' })
  await expect(choice).toBeVisible()
  await choice.click()
  await expect(page.getByRole('dialog', { name: '我的整理' })).toBeVisible()
  await expect(page).toHaveURL('/')
  await page.keyboard.press('Escape')

  // An image opens the viewer, not the post.
  expect(await pressed(page, '四张照片', grid.locator('.tile').first())).toBe(
    hovered,
  )
  await page.mouse.up()
  const viewer = page.locator('dialog.viewer')
  await expect(viewer).toBeVisible()
  await expect(page).toHaveURL('/')
})

test('a click on the viewer’s image zooms it and stays on the list', async ({
  page,
}) => {
  await mock(page)
  await page.goto('/')
  await row(page, '一张照片').locator('.tile').first().click()
  const viewer = page.locator('dialog.viewer')
  await expect(viewer).toBeVisible()
  const image = viewer.locator('.pswp__item[aria-hidden="false"] img').last()
  await expect(image).toBeVisible()
  await expect(viewer.locator('.pswp')).not.toHaveClass(/pswp--zoomed-in/)
  await image.click()
  await expect(viewer.locator('.pswp')).toHaveClass(/pswp--zoomed-in/)
  await expect(page).toHaveURL('/')
  await expect(viewer).toBeVisible()
})

test('public share in the sidebar is one row, like scheduled updates, that opens the share sheet with its link', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 900 })
  await mock(page, ADMIN, [
    {
      id: 's1',
      slug: 'OwnShareOwnShareOwnShar1',
      target: 'collection',
      target_id: gridId,
      name: '',
      created_at: '2026-11-25T08:00:00Z',
    },
  ])
  await page.goto(`/collection/${gridId}`)
  const aside = page.getByRole('complementary', { name: '侧栏' })
  const status = aside.getByRole('button', { name: '编辑公开分享' })
  await expect(status).toHaveText(/已公开/)
  // No link or copy button of its own beside it.
  await expect(aside.getByRole('link', { name: '已公开' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '复制公开链接' })).toHaveCount(
    0,
  )
  // The whole row is its target, its label too.
  const label = aside.locator('dt', { hasText: /^公开$/ })
  // A press on it lands on the row's button, which covers the row.
  const spot = (await label.boundingBox())!
  await page.mouse.click(spot.x + 4, spot.y + spot.height / 2)
  const sheet = page.getByRole('dialog', { name: '公开分享这条收藏' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('textbox', { name: '公开链接' })).toHaveValue(
    /^http:\/\/127\.0\.0\.1:\d+\/s\/OwnShareOwnShareOwnShar1$/,
  )
  await sheet.getByRole('button', { name: '复制链接' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '已复制链接' }),
  ).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\/OwnShareOwnShareOwnShar1$/)
})
