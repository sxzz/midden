// X media shows from X's CDN first, with our copy as the fallback
// (docs/architecture.md「平台媒体」). Both CDNs are mocked here.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from './test'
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
 * `gone` answer 404 there. Each CDN request is kept with its referrer.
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

test('an image shows from X, and from our copy when X’s is gone', async ({
  page,
}) => {
  const cdn = await mock(page, [photo('ok'), photo('gone')], new Set(['gone']))
  // The list: X's small size, ours for the one that failed.
  await page.goto('/')
  const tiles = page.locator('.row .thumbs img')
  await expect(tiles).toHaveCount(2)
  await expect(tiles.nth(0)).toHaveAttribute(
    'src',
    `${PBS}/ok?format=webp&name=small`,
  )
  await expect(tiles.nth(1)).toHaveAttribute('src', '/v1/assets/gone?inline=1')
  // The post: X's medium size; the viewer: X's original.
  await page.goto(`/collection/${id}`)
  const media = page.locator('.media img')
  await expect(media.nth(0)).toHaveAttribute(
    'src',
    `${PBS}/ok?format=webp&name=medium`,
  )
  await expect(media.nth(1)).toHaveAttribute('src', '/v1/assets/gone?inline=1')
  await page.getByRole('button', { name: '放大图片' }).nth(1).click()
  const shown = page.locator('dialog.viewer .pswp__item img.pswp__img')
  await expect(
    shown.filter({
      has: page.locator('xpath=self::*[contains(@src, "gone")]'),
    }),
  ).toHaveAttribute('src', '/v1/assets/gone?inline=1')
  await expect(page.locator('dialog.viewer .pswp__error-msg')).toHaveCount(0)
  expect(cdn.every((request) => !request.referer)).toBe(true)
  expect(cdn.map((request) => request.url)).toContain(
    `${PBS}/gone.jpg?name=orig`,
  )
})

const video = (page: Page) => page.locator('dialog.viewer .stage video')
const playable = (page: Page) =>
  expect
    .poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(2)
const time = (page: Page) =>
  video(page).evaluate((v: HTMLVideoElement) => v.currentTime)

test('a video plays from X with no referrer, and its quality switches in place', async ({
  page,
}) => {
  const gone = new Set<string>()
  const cdn = await mock(page, [clip], gone)
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', /^https:\/\/video\.twimg/)
  await playable(page)
  expect(cdn.length).toBeGreaterThan(0)
  expect(cdn.every((request) => !request.referer)).toBe(true)
  const quality = page.getByRole('button', { name: '画质' })
  await expect(quality).toHaveText(/^\d+p$/)
  // Halfway through, paused: 360p plays from there.
  const half = await video(page).evaluate(async (v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = v.duration / 2
    await new Promise((done) =>
      v.addEventListener('seeked', done, { once: true }),
    )
    return v.currentTime
  })
  expect(half).toBeGreaterThan(0)
  await quality.click()
  const menu = page.getByRole('menu', { name: '画质' })
  await expect(menu.getByRole('menuitemradio')).toHaveText([
    /自动/,
    /1080p/,
    /720p/,
    /360p/,
    /已保存/,
  ])
  await expect(
    menu.getByRole('menuitemradio', { name: '自动' }),
  ).toHaveAttribute('aria-checked', 'true')
  await menu.getByRole('menuitemradio', { name: '360p' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/360x640/low.mp4`)
  await expect(quality).toHaveText('360p')
  await playable(page)
  await expect.poll(() => time(page)).toBeCloseTo(half, 1)
  // X's 720p is gone: ours takes over where it was, and the menu says so.
  gone.add('mid')
  await quality.click()
  await menu.getByRole('menuitemradio', { name: '720p' }).click()
  await expect(video(page)).toHaveAttribute('src', '/v1/assets/clip?inline=1')
  await expect(quality).toHaveText('已保存')
  await playable(page)
  await expect.poll(() => time(page)).toBeCloseTo(half, 1)
  await expect(page.locator('dialog.viewer [role="alert"]')).toHaveCount(0)
  expect(cdn.every((request) => !request.referer)).toBe(true)
})

test('a video not saved yet plays from X alone', async ({ page }) => {
  await mock(
    page,
    [
      {
        ...clip,
        state: 'pending',
        url: undefined,
        mime: undefined,
        platform: { url: `${VID}/720x1280/mid.mp4` },
      },
    ],
    new Set(),
  )
  await page.goto(`/collection/${id}`)
  await expect(page.getByText('媒体保存中')).toHaveCount(0)
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(video(page)).toHaveAttribute('src', `${VID}/720x1280/mid.mp4`)
  await playable(page)
  // Nothing of ours to download, and no other source to pick.
  await expect(page.getByRole('button', { name: '下载' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '画质' })).toHaveCount(0)
})
