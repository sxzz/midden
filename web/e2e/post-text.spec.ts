import { expect, test, type Page } from './test'

// How a post's text and what it quotes read in the list and on its page:
// its media above the quoted post, the quoted card as one link, links in
// the text, and a long text held to six lines until expanded.

const postId = '55555555-5555-4555-8555-555555555555'
const quotedId = '33333333-3333-4333-8333-333333333333'
const profileId = '77777777-7777-4777-8777-777777777777'

const author = {
  key: 'author',
  type: 'x.profile',
  external_id: '100',
  saved_collection_id: profileId,
  data: { name: '山野记录', username: 'mountain_log' },
}
const image = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><path fill="#4a7" d="M0 0h1200v800H0z"/></svg>`
const photo = {
  id: 'photo1',
  url: '/v1/assets/photo1?inline=1',
  download_url: '/v1/assets/photo1?download=1',
  file_name: 'photo1.svg',
  state: 'ready',
  kind: 'image',
  mime: 'image/svg+xml',
  sensitive: false,
  width: 1200,
  height: 800,
}
const lines = Array.from({ length: 12 }, (_, i) => `第${i + 1}行：山顶的云海。`)
const post = {
  id: postId,
  url: 'https://x.com/mountain_log/status/1',
  observed_at: '2026-11-25T08:00:00Z',
  saved_at: '2026-11-25T08:00:00Z',
  published_at: '2026-11-24T08:00:00Z',
  revision_id: 'r1',
  author_name: '山野记录',
  text: `看https://example.com/trip，和@friend一起 #云海\n${lines.join('\n')}`,
  assets: [photo],
  graph: {
    root: 'post',
    entities: [
      { key: 'post', type: 'x.post', external_id: '1', data: {} },
      author,
      {
        key: 'quoted',
        type: 'x.post',
        external_id: '900',
        saved_collection_id: quotedId,
        data: { text: '被引用的帖子 https://example.org/snow' },
      },
    ],
    relations: [
      { source: 'post', target: 'author', type: 'authored_by' },
      { source: 'post', target: 'quoted', type: 'quoted' },
    ],
  },
}
const quoted = {
  ...post,
  id: quotedId,
  url: 'https://x.com/mountain_log/status/900',
  text: '被引用的帖子 https://example.org/snow',
  assets: [],
  graph: {
    root: 'post',
    entities: [
      { key: 'post', type: 'x.post', external_id: '900', data: {} },
      author,
    ],
    relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
  },
}

async function mock(page: Page) {
  const context = page.context()
  await context.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await context.route(/^https:\/\/example\.(com|org)\//, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>外站</title>' }),
  )
  await context.route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/v1/assets/'))
      return route.fulfill({ contentType: 'image/svg+xml', body: image })
    const fixed: Record<string, unknown> = {
      '/v1/session': {},
      '/v1/tags': [],
      '/v1/folders': [],
      '/v1/collections': { items: [post] },
      '/v1/collections/count': { count: 1, types: { 'x.post': 1 } },
      '/v1/collections/perspectives': { items: [] },
      [`/v1/collections/${postId}`]: post,
      [`/v1/collections/${quotedId}`]: quoted,
    }
    let json = fixed[path]
    if (json === undefined) {
      if (path.endsWith('/availability')) json = { available: true }
      else if (path.endsWith('/annotation')) json = { note: '', tags: [] }
      else if (path === '/v1/shares') json = []
      else json = { items: [] }
    }
    return route.fulfill({ json })
  })
}

test.beforeEach(async ({ page }) => {
  await mock(page)
})

test('a post’s media sits above the post it quotes, in the list and on its page', async ({
  page,
}) => {
  await page.goto('/')
  const row = page.locator('.row').first()
  const media = row.locator('.thumbs-group').first()
  const quote = row.locator('.quote')
  await expect(media).toBeVisible()
  await expect(quote).toBeVisible()
  expect((await media.boundingBox())!.y).toBeLessThan(
    (await quote.boundingBox())!.y,
  )

  await page.goto(`/collection/${postId}`)
  const gallery = page.locator('.post .media-group').first()
  const card = page.locator('.post .quote')
  await expect(card).toBeVisible()
  await expect(gallery).toBeVisible()
  expect((await gallery.boundingBox())!.y).toBeLessThan(
    (await card.boundingBox())!.y,
  )
})

test('the whole quoted card in the list opens the quoted post', async ({
  page,
}) => {
  await page.goto('/')
  const quote = page.locator('.row .quote')
  const box = (await quote.boundingBox())!
  // The card's corner: no text, author or media there.
  await page.mouse.click(box.x + box.width - 6, box.y + box.height - 6)
  await expect(page).toHaveURL(`/collection/${quotedId}`)
})

test('a long text shows six lines in the list until expanded, in place', async ({
  page,
}) => {
  await page.goto('/')
  const preview = page.locator('.row .preview')
  await expect(preview).toBeVisible()
  const lineHeight = await preview.evaluate((el) =>
    Number(getComputedStyle(el).lineHeight.replace('px', '')),
  )
  const collapsed = (await preview.boundingBox())!.height
  expect(Math.round(collapsed / lineHeight)).toBe(6)
  const expand = page.getByRole('button', { name: '展开' })
  await expand.click()
  await expect(expand).toBeHidden()
  await expect(page).toHaveURL('/')
  expect((await preview.boundingBox())!.height).toBeGreaterThan(
    collapsed + lineHeight * 5,
  )
  await expect(preview).toContainText('第12行')

  // The post's own page has no limit.
  await page.goto(`/collection/${postId}`)
  await expect(page.locator('.post .body')).toContainText('第12行')
  await expect(page.getByRole('button', { name: '展开' })).toHaveCount(0)
})

test('links in a text, its mentions and hashtags; other sites open in a new tab', async ({
  page,
}) => {
  await page.goto('/')
  const preview = page.locator('.row .preview')
  const link = preview.getByRole('link', { name: 'example.com/trip' })
  await expect(link).toHaveAttribute('href', 'https://example.com/trip')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(preview.getByRole('link', { name: '@friend' })).toHaveAttribute(
    'href',
    'https://x.com/friend',
  )
  // The quoted text's links are links of their own, above the card's.
  const inQuote = page
    .locator('.row .quote .text')
    .getByRole('link', { name: 'example.org/snow' })
  const opened = page.context().waitForEvent('page')
  await inQuote.click()
  const tab = await opened
  await expect(tab).toHaveURL('https://example.org/snow')
  await tab.close()
  await expect(page).toHaveURL('/')

  // A hashtag searches the library, in this tab.
  await preview.getByRole('link', { name: '#云海' }).click()
  await expect(page).toHaveURL(`/?q=${encodeURIComponent('#云海')}`)

  await page.goto(`/collection/${postId}`)
  const body = page.locator('.post .body')
  await expect(
    body.getByRole('link', { name: 'example.com/trip' }),
  ).toHaveAttribute('target', '_blank')
})

test('a press on the quoted card presses the card alone', async ({ page }) => {
  await page.goto('/')
  const row = page.locator('.row').first()
  const quote = row.locator('.quote')
  const colour = (el: typeof row) =>
    el.evaluate((node) => getComputedStyle(node).backgroundColor)
  const box = (await quote.boundingBox())!
  await page.mouse.move(box.x + box.width - 6, box.y + box.height - 6)
  // Under the pointer the row has its hover shade, which a press keeps.
  const [rowIdle, quoteIdle] = [await colour(row), await colour(quote)]
  await page.mouse.down()
  expect(await colour(row)).toBe(rowIdle)
  expect(await colour(quote)).not.toBe(quoteIdle)
  await page.mouse.up()
  await expect(page).toHaveURL(`/collection/${quotedId}`)
})
