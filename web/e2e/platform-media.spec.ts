// X media shows from our copy, and from X's CDN where ours fails or is
// missing, or for a video's smaller sizes (platform media in docs/architecture.md).
// Our files and both CDNs are mocked here.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, ICON, test, type Page } from './test'
import type { Route } from '@playwright/test'

const id = '11111111-1111-4111-8111-111111111111'
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><path fill="#405861" d="M0 0h900v600H0z"/></svg>'
const WEBM = readFileSync(
  fileURLToPath(new URL('fixtures/preview.webm', import.meta.url)),
)
const PBS = 'https://pbs.twimg.com/media'
const VID = 'https://video.twimg.com/amplify_video/1/vid/avc1'

const photo = (name: string) => ({
  id: name,
  url: `/v1/assets/${name}?inline=1`,
  download_url: `/v1/assets/${name}?download=1`,
  state: 'ready',
  kind: 'image',
  mime: 'image/png',
  sensitive: false,
  size: 1,
  platform: { url: `${PBS}/${name}.jpg?name=orig` },
})
const clip = {
  id: 'clip',
  url: '/v1/assets/clip?inline=1',
  state: 'ready',
  kind: 'video',
  mime: 'video/webm',
  sensitive: false,
  size: 1,
  platform: {
    url: `${VID}/1080x1920/big.mp4`,
    variants: [
      { url: `${VID}/1080x1920/big.mp4`, width: 1080, height: 1920 },
      { url: `${VID}/720x1280/mid.mp4`, width: 720, height: 1280 },
      { url: `${VID}/360x640/low.mp4`, width: 360, height: 640 },
    ],
  },
}

/** The clip, by byte ranges as a CDN serves it, so it can be sought. */
async function clipFile(route: Route) {
  const range = /bytes=(\d+)-(\d*)/.exec(
    (await route.request().headerValue('range')) ?? '',
  )
  const headers = { 'accept-ranges': 'bytes', 'content-type': 'video/webm' }
  if (!range) return route.fulfill({ headers, body: WEBM })
  const start = Number(range[1])
  const end = range[2] ? Number(range[2]) : WEBM.length - 1
  return route.fulfill({
    status: 206,
    headers: {
      ...headers,
      'content-range': `bytes ${start}-${end}/${WEBM.length}`,
    },
    body: WEBM.subarray(start, end + 1),
  })
}

/**
 * The API with one post of `assets`, our files, and both CDNs: names in
 * `gone` answer 404 from the CDNs, `ours:<name>` from our files. Each CDN
 * request is kept with its referrer.
 */
async function mock(page: Page, assets: object[], gone: Set<string>) {
  const collection = {
    id,
    url: 'https://x.com/a/status/1',
    text: '平台媒体',
    author_name: '作者',
    observed_at: '2026-11-28T10:00:00Z',
    revision_id: 'r1',
    assets,
  }
  const cdn: { url: string; referer?: string }[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route(/^https:\/\/(pbs|video)\.twimg\.com\//, async (r) => {
    const url = r.request().url()
    cdn.push({
      url,
      referer: (await r.request().headerValue('referer')) ?? undefined,
    })
    const name = new URL(url).pathname.split('/').at(-1)!.split('.', 1)[0]!
    if (gone.has(name)) return r.fulfill({ status: 404, body: '' })
    return url.includes('video.twimg.com')
      ? clipFile(r)
      : r.fulfill({ contentType: 'image/svg+xml', body: SVG })
  })
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (
      path.startsWith('/v1/assets/') &&
      gone.has(`ours:${path.split('/', 4)[3]}`)
    )
      return r.fulfill({ status: 404, body: '' })
    if (path === '/v1/assets/clip') return clipFile(r)
    if (path.startsWith('/v1/assets/'))
      return r.fulfill({ contentType: 'image/svg+xml', body: SVG })
    if (path === '/v1/tags') return r.fulfill({ json: [] })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    return r.fulfill({
      json: path.endsWith('/availability')
        ? { available: true }
        : path.endsWith('/history')
          ? { items: [] }
          : path === `/v1/collections/${id}`
            ? collection
            : path === '/v1/collections'
              ? { items: [collection] }
              : {},
    })
  })
  return cdn
}

test('images show from our copy, and from X where ours fails or is missing', async ({
  page,
}) => {
  const later = { ...photo('later'), state: 'pending', url: undefined }
  delete (later as { mime?: string }).mime
  const cdn = await mock(
    page,
    [photo('ok'), photo('broken'), later],
    new Set(['ours:broken']),
  )
  // The list: ours, else X's small size.
  await page.goto('/')
  const tiles = page.locator('.row .thumbs img')
  await expect(tiles).toHaveCount(3)
  await expect(tiles.nth(0)).toHaveAttribute('src', '/v1/assets/ok?inline=1')
  await expect(tiles.nth(1)).toHaveAttribute(
    'src',
    `${PBS}/broken?format=webp&name=small`,
  )
  await expect(tiles.nth(2)).toHaveAttribute(
    'src',
    `${PBS}/later?format=webp&name=small`,
  )
  // The post: ours, else X's medium size.
  await page.goto(`/collection/${id}`)
  const media = page.locator('.media img')
  await expect(media.nth(0)).toHaveAttribute('src', '/v1/assets/ok?inline=1')
  await expect(media.nth(1)).toHaveAttribute(
    'src',
    `${PBS}/broken?format=webp&name=medium`,
  )
  await expect(media.nth(2)).toHaveAttribute(
    'src',
    `${PBS}/later?format=webp&name=medium`,
  )
  // The viewer: our original, else X's.
  await page.getByRole('button', { name: '放大图片' }).nth(1).click()
  await expect(
    page.locator('dialog.viewer img.pswp__img[src*="broken"]'),
  ).toHaveAttribute('src', `${PBS}/broken.jpg?name=orig`)
  await expect(page.locator('dialog.viewer .pswp__error-msg')).toHaveCount(0)
  // X is asked only for what ours could not show.
  expect(cdn.some((request) => request.url.includes('/ok'))).toBe(false)
  expect(cdn.every((request) => !request.referer)).toBe(true)
})

const video = (page: Page) => page.locator('dialog.viewer .stage video')
const playable = (page: Page) =>
  expect
    .poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(2)
const time = (page: Page) =>
  video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
/** Paused halfway through: where a switch must go on from. */
const halfway = (page: Page) =>
  video(page).evaluate(async (v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = v.duration / 2
    await new Promise((done) =>
      v.addEventListener('seeked', done, { once: true }),
    )
    return v.currentTime
  })

test('a video plays our file; a smaller size comes from X, in place, with no referrer', async ({
  page,
}) => {
  const gone = new Set<string>()
  const cdn = await mock(page, [clip], gone)
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', '/v1/assets/clip?inline=1')
  await playable(page)
  expect(cdn).toEqual([])
  const quality = page.getByRole('button', { name: '画质' })
  await expect(quality).toHaveAttribute('title', '画质 · 本站资源')
  await expect(quality).toHaveText('')
  await expect(quality.locator(ICON)).toBeVisible()
  const half = await halfway(page)
  expect(half).toBeGreaterThan(0)
  await quality.click()
  const menu = page.getByRole('menu', { name: '画质' })
  await expect(menu.getByRole('menuitemradio')).toHaveText([
    /本站资源/,
    /自动/,
    /1080p/,
    /720p/,
    /360p/,
  ])
  await expect(
    menu.getByRole('menuitemradio', { name: '本站资源' }),
  ).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('menuitemradio', { name: '360p' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/360x640/low.mp4`)
  await expect(quality).toHaveAttribute('title', '画质 · 360p')
  await playable(page)
  await expect.poll(() => time(page)).toBeCloseTo(half, 1)
  // X's 720p is gone: ours takes over where it was.
  gone.add('mid')
  await quality.click()
  await menu.getByRole('menuitemradio', { name: '720p' }).click()
  await expect(video(page)).toHaveAttribute('src', '/v1/assets/clip?inline=1')
  await expect(quality).toHaveAttribute('title', '画质 · 本站资源')
  await playable(page)
  await expect.poll(() => time(page)).toBeCloseTo(half, 1)
  await expect(page.locator('dialog.viewer [role="alert"]')).toHaveCount(0)
  expect(cdn.length).toBeGreaterThan(0)
  expect(cdn.every((request) => !request.referer)).toBe(true)
})

test('our file failing gives way to X’s largest, where it was', async ({
  page,
}) => {
  const gone = new Set<string>()
  await mock(page, [clip], gone)
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await playable(page)
  const quality = page.getByRole('button', { name: '画质' })
  const menu = page.getByRole('menu', { name: '画质' })
  // On X's 360p halfway, then back to ours, which is gone now.
  await quality.click()
  await menu.getByRole('menuitemradio', { name: '360p' }).click()
  await playable(page)
  const half = await halfway(page)
  gone.add('ours:clip')
  await quality.click()
  await menu.getByRole('menuitemradio', { name: '本站资源' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/1080x1920/big.mp4`)
  await expect(quality).toHaveAttribute('title', '画质 · 1080p')
  await playable(page)
  await expect.poll(() => time(page)).toBeCloseTo(half, 1)
  await expect(page.locator('dialog.viewer [role="alert"]')).toHaveCount(0)
})

test('a video not saved yet plays X’s largest', async ({ page }) => {
  await mock(
    page,
    [{ ...clip, state: 'pending', url: undefined, mime: undefined }],
    new Set(),
  )
  await page.goto(`/collection/${id}`)
  await expect(page.getByText('媒体保存中')).toHaveCount(0)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/1080x1920/big.mp4`)
  await playable(page)
  // Nothing of ours to download.
  await expect(page.getByRole('button', { name: '下载' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '画质' })).toHaveAttribute(
    'title',
    '画质 · 1080p',
  )
})

test('saving data, a video plays X’s size for the screen (auto)', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: true, effectiveType: '4g' },
    }),
  )
  await mock(page, [clip], new Set())
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', /^https:\/\/video\.twimg/)
  await playable(page)
  const quality = page.getByRole('button', { name: '画质' })
  await expect(quality).toHaveAttribute('title', /^画质 · \d+p$/)
  await quality.click()
  await expect(
    page
      .getByRole('menu', { name: '画质' })
      .getByRole('menuitemradio', { name: '自动' }),
  ).toHaveAttribute('aria-checked', 'true')
})

/** Removed media: no file here, the thumbnail its removal kept. */
const removed = (name: string) => ({
  id: name,
  state: 'removed',
  kind: 'image',
  sensitive: false,
  size: 0,
  thumbnail: true,
  thumbnail_url: `/v1/assets/${name}-kept?inline=1`,
  recoverable: true,
  platform: { url: `${PBS}/${name}.jpg?name=orig` },
})

test('removed media shows unobstructed with a small badge, and opens from X with restore in the viewer’s menu', async ({
  page,
}) => {
  const cdn = await mock(
    page,
    [removed('away'), removed('lost')],
    new Set(['lost']),
  )
  const restores: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/v1/media-removals/restore'))
      restores.push(request.postData() ?? '')
  })
  // A list's tile keeps the kept thumbnail and opens the viewer.
  await page.goto('/')
  // The list's first load can take a while on a busy machine.
  await expect(page.locator('.row .thumbs img').first()).toHaveAttribute(
    'src',
    '/v1/assets/away-kept?inline=1',
    { timeout: 15_000 },
  )
  await page
    .locator('.row .thumbs')
    .getByRole('button', { name: '图片已移除，放大图片' })
    .first()
    .click()
  await expect(
    page.locator('dialog.viewer img.pswp__img[src*="away"]'),
  ).toHaveAttribute('src', `${PBS}/away.jpg?name=orig`)
  await page.keyboard.press('Escape')
  // The post: the picture is not covered, only a small badge in a corner.
  await page.goto(`/collection/${id}`)
  const tile = page.getByRole('button', {
    name: '图片已移除，放大图片',
    exact: true,
  })
  await expect(tile.first().locator('img')).toHaveAttribute(
    'src',
    '/v1/assets/away-kept?inline=1',
  )
  await expect(tile.first().getByText('已移除', { exact: true })).toBeVisible()
  const covered = await tile.first().evaluate((button) => {
    const image = button.querySelector('img')!.getBoundingClientRect()
    const badge = button.querySelector('.not-saved')!.getBoundingClientRect()
    const at = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.tagName
    return {
      // What a tap at the picture's centre and quarter points reaches.
      hits: [
        at(image.x + image.width / 2, image.y + image.height / 2),
        at(image.x + image.width / 4, image.y + image.height / 4),
      ],
      // The badge is a small corner of the picture.
      share: (badge.width * badge.height) / (image.width * image.height),
      // One short line: less than two lines of its own text tall.
      oneLine:
        badge.height <
        2 *
          Number(
            getComputedStyle(
              button.querySelector('.not-saved')!,
            ).fontSize.slice(0, -2),
          ) *
          1.5,
    }
  })
  expect(covered.hits).toEqual(['IMG', 'IMG'])
  expect(covered.share).toBeLessThan(0.05)
  expect(covered.oneLine).toBe(true)
  await tile.first().click()
  const dialog = page.locator('dialog.viewer')
  await expect(dialog.locator('img.pswp__img[src*="away"]')).toHaveAttribute(
    'src',
    `${PBS}/away.jpg?name=orig`,
  )
  // A label beside the counter: not among the toolbar's buttons, and
  // nothing to focus.
  const status = dialog.locator('.middle .not-saved')
  await expect(status).toHaveText('已移除')
  await expect(dialog.getByRole('toolbar').getByText('已移除')).toHaveCount(0)
  expect(
    await status.evaluate((label) => !!label.closest('button, a, [tabindex]')),
  ).toBe(false)
  // Restore and View on Original Site are in the viewer's overflow menu.
  await dialog.getByRole('button', { name: '更多' }).click()
  await expect(
    dialog.getByRole('menuitem', { name: '在原站查看' }),
  ).toHaveAttribute('href', 'https://x.com/a/status/1')
  await dialog.getByRole('menuitem', { name: '恢复' }).click()
  await expect
    .poll(() => restores)
    .toEqual([JSON.stringify({ collection: id, asset: 'away' })])
  // X no longer has the next one: its kept thumbnail, and a load failure notice.
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('img.pswp__img[src*="lost"]')).toHaveAttribute(
    'src',
    '/v1/assets/lost-kept?inline=1',
  )
  await expect(status.locator('span')).toHaveText(['已移除', '无法加载'])
  await expect(dialog.getByRole('toolbar').getByText('无法加载')).toHaveCount(0)
  await expect(dialog.locator('.pswp__error-msg')).toHaveCount(0)
  // Nothing of ours to download or remove again.
  await expect(dialog.getByRole('button', { name: '下载' })).toHaveCount(0)
  await expect(
    dialog.getByRole('menuitem', { name: '删除此媒体' }),
  ).toHaveCount(0)
  expect(cdn.every((request) => !request.referer)).toBe(true)
})

test('delete this media keeps the viewer on the item, now from X with the badge', async ({
  page,
}) => {
  await mock(page, [photo('first'), photo('second')], new Set())
  await page.route('**/v1/media-removals**', (r) =>
    r.fulfill({ json: { media: 1, freed_bytes: 1000, shared: 0 } }),
  )
  await page.goto(`/collection/${id}`)
  await page
    .getByRole('button', { name: '放大图片', exact: true })
    .first()
    .click()
  const dialog = page.locator('dialog.viewer')
  await expect(dialog.locator('.counter')).toHaveText('1 / 2')
  await expect(dialog.locator('img.pswp__img[src*="first"]')).toHaveAttribute(
    'src',
    '/v1/assets/first?inline=1',
  )
  await dialog.getByRole('button', { name: '更多' }).click()
  await dialog.getByRole('menuitem', { name: '删除此媒体' }).click()
  await page
    .getByRole('dialog', { name: '删除此媒体？' })
    .getByRole('button', { name: '删除', exact: true })
    .click()
  // The same item, shown from X now.
  await expect(dialog.locator('.counter')).toHaveText('1 / 2')
  await expect(
    dialog.locator(`img.pswp__img[src="${PBS}/first.jpg?name=orig"]`),
  ).toBeVisible()
  await expect(dialog.locator('.middle .not-saved')).toHaveText('已移除')
})

test('delete this media never moves or closes the viewer: a video goes on from X, media X has not by what was kept', async ({
  page,
}) => {
  // Instagram's: no platform copy, a thumbnail of ours.
  const kept = {
    ...photo('gram'),
    platform: undefined,
    thumbnail: true,
    thumbnail_url: '/v1/assets/gram-thumb?inline=1',
  }
  await mock(page, [clip, kept], new Set())
  await page.route('**/v1/media-removals**', (r) =>
    r.fulfill({ json: { media: 1, freed_bytes: 1000, shared: 0 } }),
  )
  const remove = async () => {
    await dialog.getByRole('button', { name: '更多' }).click()
    await dialog.getByRole('menuitem', { name: '删除此媒体' }).click()
    await page
      .getByRole('dialog', { name: '删除此媒体？' })
      .getByRole('button', { name: '删除', exact: true })
      .click()
  }
  const dialog = page.locator('dialog.viewer')
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(dialog.locator('.counter')).toHaveText('1 / 2')
  await expect(video(page)).toHaveAttribute('src', '/v1/assets/clip?inline=1')
  await remove()
  // The video, from X now, with X's sizes.
  await expect(dialog.locator('.counter')).toHaveText('1 / 2')
  await expect(dialog.locator('.middle .not-saved')).toHaveText('已移除')
  await expect(video(page)).toHaveAttribute('src', `${VID}/1080x1920/big.mp4`)
  await expect(dialog.getByRole('button', { name: '画质' })).toHaveAttribute(
    'title',
    '画质 · 1080p',
  )
  // The next one, which X has not: its kept thumbnail, no load failure notice.
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('.counter')).toHaveText('2 / 2')
  await remove()
  await expect(dialog.locator('.counter')).toHaveText('2 / 2')
  // (The slide it replaced may linger a moment as the viewer is rebuilt.)
  await expect(
    dialog.locator('img.pswp__img[src="/v1/assets/gram-thumb?inline=1"]'),
  ).toBeVisible()
  await expect(dialog.locator('.middle .not-saved')).toHaveText('已移除')
  await dialog.getByRole('button', { name: '更多' }).click()
  await expect(
    dialog.getByRole('menuitem', { name: '恢复', exact: true }),
  ).toBeVisible()
})

test('delete this media on a post’s only media, which X has not, keeps the viewer on it', async ({
  page,
}) => {
  await mock(page, [{ ...photo('only'), platform: undefined }], new Set())
  await page.route('**/v1/media-removals**', (r) =>
    r.fulfill({ json: { media: 1, freed_bytes: 1000, shared: 0 } }),
  )
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '放大图片', exact: true }).click()
  const dialog = page.locator('dialog.viewer')
  await dialog.getByRole('button', { name: '更多' }).click()
  await dialog.getByRole('menuitem', { name: '删除此媒体' }).click()
  await page
    .getByRole('dialog', { name: '删除此媒体？' })
    .getByRole('button', { name: '删除', exact: true })
    .click()
  await expect(page.getByText('已删除1个媒体')).toBeVisible()
  // Nothing kept to show: an empty box, the badge, restore.
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.stage .kept-box')).toBeVisible()
  await expect(dialog.locator('.middle .not-saved')).toHaveText('已移除')
  await expect(dialog.locator('.pswp__error-msg')).toHaveCount(0)
  await dialog.getByRole('button', { name: '更多' }).click()
  await expect(
    dialog.getByRole('menuitem', { name: '恢复', exact: true }),
  ).toBeVisible()
})

test('a removed video plays X’s largest, with X’s sizes to pick', async ({
  page,
}) => {
  await mock(
    page,
    [
      {
        ...clip,
        state: 'removed',
        url: undefined,
        mime: undefined,
        thumbnail: true,
        thumbnail_url: '/v1/assets/clip-kept?inline=1',
      },
    ],
    new Set(),
  )
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/1080x1920/big.mp4`)
  await playable(page)
  await expect(page.locator('dialog.viewer .middle .not-saved')).toHaveText(
    '已移除',
  )
  const quality = page.getByRole('button', { name: '画质' })
  await expect(quality).toHaveAttribute('title', '画质 · 1080p')
  await quality.click()
  await expect(
    page.getByRole('menu', { name: '画质' }).getByRole('menuitemradio'),
  ).toHaveText([/自动/, /1080p/, /720p/, /360p/])
  // No local copy here: the one playing is checked.
  await expect(
    page
      .getByRole('menu', { name: '画质' })
      .getByRole('menuitemradio', { name: '1080p' }),
  ).toHaveAttribute('aria-checked', 'true')
})

test('a removed video whose largest size X no longer serves plays the next, its menu there', async ({
  page,
}) => {
  await mock(
    page,
    [
      {
        ...clip,
        state: 'removed',
        url: undefined,
        mime: undefined,
        thumbnail: true,
        thumbnail_url: '/v1/assets/clip-kept?inline=1',
      },
    ],
    new Set(['big']),
  )
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '视频已移除，播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/720x1280/mid.mp4`)
  await playable(page)
  const dialog = page.locator('dialog.viewer')
  await expect(dialog.locator('.middle .not-saved')).toHaveText('已移除')
  const quality = dialog.getByRole('button', { name: '画质' })
  await expect(quality).toHaveAttribute('title', '画质 · 720p')
  await quality.click()
  await expect(
    page.getByRole('menu', { name: '画质' }).getByRole('menuitemradio'),
  ).toHaveText([/自动/, /1080p/, /720p/, /360p/])
  await page
    .getByRole('menu', { name: '画质' })
    .getByRole('menuitemradio', { name: '360p' })
    .click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/360x640/low.mp4`)
  // The menu and restore's overflow button sit apart in the toolbar, the badge in the middle.
  const boxes = await Promise.all(
    [
      quality,
      dialog.getByRole('button', { name: '更多' }),
      dialog.locator('.middle .not-saved'),
    ].map((locator) => locator.boundingBox()),
  )
  const [menu, more, badge] = boxes.map((box) => box!)
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(more!.x)
  expect(badge!.x + badge!.width).toBeLessThanOrEqual(menu!.x)
})

/**
 * The contrast ratio (WCAG) of an element's text, or of its icon's colour,
 * against the surface behind it: the nearest ancestor with a background.
 */
const contrast = (locator: import('@playwright/test').Locator) =>
  locator.evaluate((element) => {
    // Any CSS colour (rgb(), color(srgb …), oklab() as UnoCSS's color-mix()
    // computes) as 0–255 channels and a 0–1 alpha, by painting it.
    const paint = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    })!
    const rgb = (value: string) => {
      paint.clearRect(0, 0, 1, 1)
      paint.fillStyle = value
      paint.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data
      return [r!, g!, b!, a! / 255]
    }
    const channel = (c: number) => {
      const v = c / 255
      return v <= 0.039_28 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    const luminance = ([r, g, b]: number[]) =>
      0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!)
    let surface: Element | null = element
    let background = 'rgba(0, 0, 0, 0)'
    while (surface) {
      background = getComputedStyle(surface).backgroundColor
      const alpha = rgb(background)[3]
      if (alpha === undefined || alpha > 0.5) break
      surface = surface.parentElement
    }
    const [fore, back] = [
      luminance(rgb(getComputedStyle(element).color)),
      luminance(rgb(background)),
    ].toSorted((a, b) => b - a)
    return (fore! + 0.05) / (back! + 0.05)
  })

for (const scheme of ['light', 'dark'] as const)
  test(`what the viewer opens is readable on a ${scheme} page`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    // On a wide screen, where the confirmation is a panel with its ✕.
    await page.setViewportSize({ width: 1280, height: 800 })
    await mock(page, [photo('first'), clip], new Set())
    await page.route('**/v1/media-removals**', (r) =>
      r.fulfill({ json: { media: 1, freed_bytes: 24_883, shared: 0 } }),
    )
    await page.goto(`/collection/${id}`)
    await page
      .getByRole('button', { name: '放大图片', exact: true })
      .first()
      .click()
    const dialog = page.locator('dialog.viewer')
    // Its ⋯ menu.
    await dialog.getByRole('button', { name: '更多' }).click()
    const remove = dialog.getByRole('menuitem', { name: '删除此媒体' })
    expect(await contrast(remove)).toBeGreaterThan(4.5)
    // The confirmation it opens: title, what it frees, and its ✕.
    await remove.click()
    const sheet = page.getByRole('dialog', { name: '删除此媒体？' })
    const freed = sheet.getByText(/^可释放/)
    await expect(freed).toBeVisible()
    expect(await contrast(sheet.locator('.sheet-title'))).toBeGreaterThan(4.5)
    expect(await contrast(freed)).toBeGreaterThan(4.5)
    expect(
      await contrast(sheet.getByRole('button', { name: '关闭' })),
    ).toBeGreaterThan(3)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    // The quality menu of a video.
    await dialog.getByRole('button', { name: /^第2项/ }).click()
    const quality = dialog.getByRole('button', { name: '画质' })
    await quality.click()
    expect(
      await contrast(
        page
          .getByRole('menu', { name: '画质' })
          .getByRole('menuitemradio')
          .first(),
      ),
    ).toBeGreaterThan(4.5)
  })
