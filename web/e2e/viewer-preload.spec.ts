// The viewer readies the items two either side of the one shown: their
// images, and the beginning of their videos (platform media in
// docs/architecture.md). Videos come from a server of our own here, which records
// each request's range and whether it was given up.
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from './test'
import { thumb } from './viewer'

const id = '11111111-1111-4111-8111-111111111111'
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><path fill="#405861" d="M0 0h900v600H0z"/></svg>'
const head = readFileSync(
  fileURLToPath(new URL('fixtures/preview.webm', import.meta.url)),
)
const HEAD_RANGE = `bytes=0-${1.5 * 1024 * 1024 - 1}`

/**
 * Videos that never finish: the start of a clip, then nothing, so a
 * request stays open until the browser gives it up.
 */
async function serve() {
  const hits: Record<string, { ranges: string[]; aborted: number }> = {}
  const server: Server = createServer((req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'range',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const name = req.url!.split('?', 1)[0]!.slice(1).replace('.webm', '')
    const hit = (hits[name] ??= { ranges: [], aborted: 0 })
    hit.ranges.push(req.headers.range ?? '')
    res.writeHead(206, {
      ...cors,
      'content-type': 'video/webm',
      'content-range': `bytes 0-${50_000_000 - 1}/50000000`,
      'content-length': '50000000',
    })
    res.write(head)
    res.on('close', () => {
      if (!res.writableEnded) hit.aborted++
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => server.closeAllConnections() ?? server.close(),
  }
}

/** Images i1, i3, i4, i6 and videos v0, v2, v5, v7, in order. */
async function mock(page: Page, origin: string) {
  const image = (name: string) => ({
    id: name,
    url: `/v1/assets/${name}?inline=1`,
    state: 'ready',
    kind: 'image',
    mime: 'image/png',
    sensitive: false,
    size: 1,
    thumbnail: true,
    thumbnail_url: `/v1/assets/${name}-thumb?inline=1`,
  })
  const video = (name: string) => ({
    id: name,
    url: `${origin}/${name}.webm`,
    state: 'ready',
    kind: 'video',
    mime: 'video/webm',
    sensitive: false,
    size: 1,
    thumbnail: true,
    thumbnail_url: `/v1/assets/${name}-poster?inline=1`,
  })
  const collection = {
    id,
    url: 'https://x.com/a/status/1',
    text: '预加载',
    author_name: '作者',
    observed_at: '2026-11-28T10:00:00Z',
    revision_id: 'r1',
    assets: [
      video('v0'),
      image('i1'),
      video('v2'),
      image('i3'),
      image('i4'),
      video('v5'),
      image('i6'),
      video('v7'),
    ],
  }
  const originals: string[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      const name = path.split('/', 4)[3]!
      if (!name.includes('-')) originals.push(name)
      return r.fulfill({ contentType: 'image/svg+xml', body: SVG })
    }
    if (path === '/v1/tags') return r.fulfill({ json: [] })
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
  return { originals }
}

/** Opens the fourth item, i3, from the list. */
async function openFourth(page: Page) {
  await page.goto('/')
  await page
    .locator('.row .thumbs')
    .getByRole('button', { name: '放大图片' })
    .nth(1)
    .click()
  await expect(page.locator('dialog.viewer .counter')).toHaveText('4 / 8')
  // Open: it moves only once the opening is over.
  await expect(thumb(page, 1)).toBeEnabled()
}

test('opening an item readies the images and the start of the videos two either side', async ({
  page,
}) => {
  const media = await serve()
  try {
    const { originals } = await mock(page, media.origin)
    await openFourth(page)
    await expect
      .poll(() => [...new Set(originals)].toSorted())
      .toEqual(['i1', 'i3', 'i4'])
    await expect
      .poll(() => Object.keys(media.hits).toSorted())
      .toEqual(['v2', 'v5'])
    // Only their beginning.
    expect(media.hits.v2!.ranges).toEqual([HEAD_RANGE])
    expect(media.hits.v5!.ranges).toEqual([HEAD_RANGE])
    await page.waitForTimeout(500)
    expect(originals).not.toContain('i6')
    expect(media.hits.v0).toBeUndefined()
    expect(media.hits.v7).toBeUndefined()
  } finally {
    await media.close()
  }
})

test('a video leaving the window is given up, and the one coming in readied', async ({
  page,
}) => {
  const media = await serve()
  try {
    await mock(page, media.origin)
    await openFourth(page)
    await expect.poll(() => media.hits.v2?.ranges).toEqual([HEAD_RANGE])
    // To the sixth item: v2 is three away now, v7 two.
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('dialog.viewer .counter')).toHaveText('5 / 8')
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('dialog.viewer .counter')).toHaveText('6 / 8')
    await expect.poll(() => media.hits.v2?.aborted).toBe(1)
    await expect.poll(() => media.hits.v7?.ranges).toEqual([HEAD_RANGE])
  } finally {
    await media.close()
  }
})

test('saving data, nothing around the item shown is loaded', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: true },
    }),
  )
  const media = await serve()
  try {
    const { originals } = await mock(page, media.origin)
    await openFourth(page)
    await expect.poll(() => originals).toContain('i3')
    await page.waitForTimeout(1000)
    expect([...new Set(originals)]).toEqual(['i3'])
    expect(media.hits).toEqual({})
    // What is shown next loads then.
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => originals).toContain('i4')
  } finally {
    await media.close()
  }
})
