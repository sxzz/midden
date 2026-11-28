import { fileURLToPath } from 'node:url'
import { controlBands, TOUCH_MARGIN } from '../src/video-controls'
import { expect, test } from './test'
import { touchDrag } from './touch'
import { thumb } from './viewer'
import type { Locator, Page } from '@playwright/test'

const collection = {
  id: '11111111-1111-4111-8111-111111111111',
  text: '混合媒体',
  author_name: '视频作者',
  url: 'https://example.test/video',
  revision_id: 'r1',
  assets: [
    {
      id: 'clip',
      url: '/v1/assets/clip?inline=1',
      mime: 'video/webm',
      state: 'ready',
      alt_text: '测试视频',
    },
    {
      id: 'photo',
      url: '/v1/assets/photo?inline=1',
      mime: 'image/png',
      state: 'ready',
      alt_text: '测试图片',
    },
  ],
}

test.beforeEach(async ({ page }) => {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/assets/clip')
      return r.fulfill({
        path: fileURLToPath(new URL('fixtures/preview.webm', import.meta.url)),
        contentType: 'video/webm',
      })
    if (path === '/v1/assets/photo')
      return r.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><path fill="red" d="M0 0h100v100H0z"/></svg>',
      })
    return r.fulfill({
      json: path.endsWith('/availability')
        ? { available: true }
        : path.endsWith('/history')
          ? { items: [] }
          : path === `/v1/collections/${collection.id}`
            ? collection
            : path === '/v1/collections'
              ? { items: [collection] }
              : {},
    })
  })
  await page.goto('/')
  // The app starts once the Telegram script has loaded; wait for the router
  // to settle the address before a test records it.
  await expect(page.locator('.row .head')).toBeVisible()
})

for (const entry of ['list', 'detail']) {
  test(`${entry} video opens in shared preview and pauses on navigation and close`, async ({
    page,
  }) => {
    if (entry === 'detail') await page.locator('.row .head').click()
    const url = page.url()
    const opener = page.getByRole('button', { name: '播放视频' })
    await opener.click()
    const dialog = page.getByRole('dialog', { name: '视频预览' })
    const video = dialog.locator('.stage video')
    await expect(video).toBeVisible()
    await expect(video).toHaveAttribute('controls', '')
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
      .toBe(false)
    const element = await video.elementHandle()
    expect(await element!.evaluate((v: HTMLVideoElement) => v.paused)).toBe(
      false,
    )
    await thumb(page, 2).click()
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText(
      '2 / 2',
    )
    expect(await element!.evaluate((v: HTMLVideoElement) => v.paused)).toBe(
      true,
    )
    await thumb(page, 1).click()
    await expect(video).toBeVisible()
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
      .toBe(false)
    await dialog.getByRole('button', { name: '关闭视频' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await element!.evaluate((v: HTMLVideoElement) => v.paused)).toBe(
      true,
    )
    await expect(opener).toBeFocused()
    expect(page.url()).toBe(url)
  })
}

test('video errors remain closable and can navigate to images', async ({
  page,
}) => {
  await page.route('**/v1/assets/clip?*', (r) => r.fulfill({ status: 404 }))
  await page.getByRole('button', { name: '播放视频' }).click()
  await expect(page.getByRole('alert')).toContainText('视频无法播放')
  await thumb(page, 2).click()
  await expect(page.getByRole('dialog').getByAltText('测试图片')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

/** The key that makes an arrow switch items on a video: ⌘ on a Mac. */
const chord = async (page: Page) =>
  (await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)))
    ? 'Meta'
    : 'Control'

/**
 * Counts the arrow keys that reach a video element, which is what its native
 * controls seek on, and those and the seeks it made. (`currentTime` is no
 * witness: a video that is left starts over.)
 */
async function watchKeys(video: Locator) {
  await video.evaluate((v: HTMLVideoElement) => {
    const w = globalThis as unknown as { reached: number; seeks: number }
    w.reached = 0
    w.seeks = 0
    v.addEventListener('keydown', (e) => {
      if (e.key.startsWith('Arrow')) w.reached++
    })
    v.addEventListener('seeking', () => w.seeks++)
  })
  return () =>
    video.evaluate(() => {
      const w = globalThis as unknown as { reached: number; seeks: number }
      return [w.reached, w.seeks]
    })
}

test('plain arrows switch items unless the video has focus, the chord always does', async ({
  page,
}) => {
  await page.getByRole('button', { name: '播放视频' }).click()
  const dialog = page.locator('dialog.viewer')
  const counter = dialog.locator('.counter')
  const video = dialog.locator('.stage video')
  await expect(counter).toHaveText('1 / 2')
  await expect(thumb(page, 2)).toBeEnabled()
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false)
  const reached = await watchKeys(video)
  const focusedVideo = () =>
    page.evaluate(() => document.activeElement instanceof HTMLVideoElement)
  // Opening does not give the video focus, so a plain arrow switches.
  expect(await focusedVideo()).toBe(false)
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('2 / 2')
  await page.keyboard.press('ArrowLeft')
  await expect(counter).toHaveText('1 / 2')
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false)
  // (Both keys went by the video's own handlers without being its.)
  expect((await reached())[1]).toBe(0)
  // With focus on the video, a plain arrow is the player's: it reaches it,
  // and the viewer stays.
  await video.focus()
  const before = (await reached())[0]!
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await reached())[0]).toBe(before + 1)
  await expect(counter).toHaveText('1 / 2')
  // The chord switches all the same, and never reaches the video.
  await page.keyboard.press(`${await chord(page)}+ArrowRight`)
  await expect(counter).toHaveText('2 / 2')
  expect((await reached())[0]).toBe(before + 1)
  expect((await reached())[1]).toBe(0)
  // The video does not keep focus for the slide that follows.
  expect(await focusedVideo()).toBe(false)
  await page.keyboard.press(`${await chord(page)}+ArrowLeft`)
  await expect(counter).toHaveText('1 / 2')
  // Over a video that has not been focused, the chord switches too.
  await page.keyboard.press(`${await chord(page)}+ArrowRight`)
  await expect(counter).toHaveText('2 / 2')
  expect((await reached())[0]).toBe(before + 1)
})

test('Escape takes focus back from the video before it closes the viewer', async ({
  page,
}) => {
  await page.getByRole('button', { name: '播放视频' }).click()
  const dialog = page.locator('dialog.viewer')
  const video = dialog.locator('.stage video')
  await expect(thumb(page, 2)).toBeEnabled()
  await video.focus()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  expect(
    await page.evaluate(
      () => document.activeElement instanceof HTMLVideoElement,
    ),
  ).toBe(false)
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('.counter')).toHaveText('2 / 2')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a clip taller than the viewer is contained and follows the viewport', async ({
  page,
}) => {
  await page.route('**/v1/assets/clip?*', (r) =>
    r.fulfill({
      path: fileURLToPath(new URL('fixtures/tall.webm', import.meta.url)),
      contentType: 'video/webm',
    }),
  )
  await page.getByRole('button', { name: '播放视频' }).click()
  const video = page.getByRole('dialog').locator('.stage video')
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoHeight))
    .toBe(240)
  const box = async () => {
    const { x, y, width, height } = (await video.boundingBox())!
    return [x, y, width, height].map(Math.round)
  }
  // The slide fills what the bars leave free and the frame is fitted
  // inside it, whatever the clip's own proportions.
  await expect.poll(box).toEqual([14, 74, 362, 596])
  await expect(video).toHaveCSS('object-fit', 'contain')
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(box).toEqual([14, 74, 816, 165])
})

test('detail image and video thumbnails have equal rows with uncropped media', async ({
  page,
}) => {
  await page.locator('.row .head').click()
  for (const width of [320, 390, 560]) {
    await page.setViewportSize({ width, height: 844 })
    const frames = page.locator('.media .frame')
    await expect(frames).toHaveCount(2)
    const boxes = await frames.evaluateAll((elements) =>
      elements.map((el) => ({
        height: el.getBoundingClientRect().height,
        top: el.getBoundingClientRect().top,
      })),
    )
    expect(Math.abs(boxes[0]!.height - boxes[1]!.height)).toBeLessThan(1)
    expect(Math.abs(boxes[0]!.top - boxes[1]!.top)).toBeLessThan(1)
    await expect(page.locator('.media img')).toHaveCSS('object-fit', 'contain')
    // A video shows as a box until played in the viewer, never as an element.
    await expect(page.locator('.media video')).toHaveCount(0)
  }
})

test('a finger swipes a video as it does an image, but not from its controls', async ({
  page,
}) => {
  await page.getByRole('button', { name: '播放视频' }).click()
  // (Named for the item shown, so found by its class across items.)
  const dialog = page.locator('dialog.viewer')
  const counter = dialog.locator('.counter')
  const video = dialog.locator('.stage video')
  await expect(thumb(page, 2)).toBeEnabled()
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false)
  const element = (await video.boundingBox())!
  const middle = {
    x: element.x + element.width / 2,
    y: element.y + element.height / 2,
  }
  // The bands left to the controls are this browser's own bars, as drawn.
  const bars = await controlBars(page)
  const [[from, to]] = controlBands(element, 'chromium') as [[number, number]]
  expect(from).toBeCloseTo(bars.buttons.y - TOUCH_MARGIN, 0)
  expect(to).toBeCloseTo(bars.timeline.y + bars.timeline.height, 0)
  expect(bars.buttons.y + bars.buttons.height).toBeCloseTo(bars.timeline.y, 0)
  // A tap is the player's: the viewer stays.
  await touchDrag(page, middle)
  await expect(counter).toHaveText('1 / 2')
  // A drag up from the timeline, or from just by the buttons, is the
  // player's, not a swipe.
  for (const y of [
    bars.timeline.y + bars.timeline.height / 2,
    bars.buttons.y - TOUCH_MARGIN + 2,
  ]) {
    await touchDrag(page, { x: middle.x, y }, { x: middle.x, y: y - 260 })
    await expect(dialog).toBeVisible()
    await expect(counter).toHaveText('1 / 2')
  }
  // Across the picture pages, as on an image.
  await touchDrag(page, middle, { x: middle.x - 260, y: middle.y })
  await expect(counter).toHaveText('2 / 2')
  await touchDrag(page, middle, { x: middle.x + 260, y: middle.y })
  await expect(counter).toHaveText('1 / 2')
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.paused))
    .toBe(false)
  // Up from just past the margin above the buttons closes the viewer.
  const above = { x: middle.x, y: bars.buttons.y - TOUCH_MARGIN - 4 }
  await touchDrag(page, above, { x: above.x, y: above.y - 260 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('turned sideways, the controls keep their bands, and down the middle closes', async ({
  page,
}) => {
  await page.getByRole('button', { name: '播放视频' }).click()
  const dialog = page.locator('dialog.viewer')
  const video = dialog.locator('.stage video')
  await expect(thumb(page, 2)).toBeEnabled()
  const before = (await video.boundingBox())!
  await page.setViewportSize({ width: 844, height: 390 })
  await expect
    .poll(async () => (await video.boundingBox())!.height)
    .not.toBe(before.height)
  const element = (await video.boundingBox())!
  const bars = await controlBars(page)
  const [[from, to]] = controlBands(element, 'chromium') as [[number, number]]
  expect(from).toBeCloseTo(bars.buttons.y - TOUCH_MARGIN, 0)
  expect(to).toBeCloseTo(bars.timeline.y + bars.timeline.height, 0)
  const x = element.x + element.width / 2
  const scrub = bars.timeline.y + bars.timeline.height / 2
  await touchDrag(page, { x, y: scrub }, { x, y: scrub - 150 })
  await expect(dialog).toBeVisible()
  const middle = { x, y: element.y + element.height / 2 - 30 }
  await touchDrag(page, middle, { x, y: middle.y + 200 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

type Rect = { y: number; height: number }

/**
 * The boxes Chromium lays out for the viewer's video controls: the row of
 * buttons and the timeline below it, read from the player's shadow DOM.
 */
async function controlBars(page: Page) {
  const client = await page.context().newCDPSession(page)
  try {
    const { root } = await client.send('DOM.getDocument', {
      depth: -1,
      pierce: true,
    })
    type Node = {
      backendNodeId: number
      nodeName: string
      attributes?: string[]
      children?: Node[]
      shadowRoots?: Node[]
    }
    const found = new Map<string, number>()
    const walk = (node: Node, inVideo: boolean) => {
      const here = inVideo || node.nodeName === 'VIDEO'
      const attributes = node.attributes ?? []
      const at = attributes.indexOf('pseudo')
      if (here && at !== -1 && !found.has(attributes[at + 1]!))
        found.set(attributes[at + 1]!, node.backendNodeId)
      for (const child of [
        ...(node.children ?? []),
        ...(node.shadowRoots ?? []),
      ])
        walk(child, here)
    }
    walk(root as Node, false)
    const box = async (pseudo: string): Promise<Rect> => {
      const { model } = await client.send('DOM.getBoxModel', {
        backendNodeId: found.get(pseudo)!,
      })
      return { y: model.border[1]!, height: model.height }
    }
    return {
      buttons: await box('-internal-media-controls-button-panel'),
      timeline: await box('-webkit-media-controls-timeline'),
    }
  } finally {
    await client.detach()
  }
}
