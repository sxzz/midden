import { posts } from './desktop-mock'
import {
  BANDCAMP_ID,
  bandcampPost,
  EMBED_ID,
  embedPost,
  mockPosts,
} from './external-mock'
import { expect, test, type Page } from './test'

// A post's media hosted elsewhere (a YouTube or Bandcamp player card): a
// card of its saved thumbnail, a play icon and the source's name, which
// opens the source's page outside: a new tab, or in the Mini App,
// Telegram's openLink. No player is embedded.

const mockExternal = (page: Page) =>
  mockPosts(page, [embedPost, bandcampPost, ...posts.slice(1, 4)])

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('the post page shows a card that opens the video on its site', async ({
      page,
    }) => {
      await mockExternal(page)
      await page.goto(`/collection/${EMBED_ID}`)
      const card = page.locator('article.post .external-media')
      await expect(card).toHaveAttribute(
        'href',
        'https://www.youtube.com/watch?v=abcdefghijk',
      )
      await expect(card).toHaveAttribute('target', '_blank')
      await expect(card).toHaveAccessibleName('在YouTube打开')
      await expect(card.locator('.source')).toHaveText('YouTube')
      await expect(card.locator('.thumb img')).toHaveAttribute(
        'src',
        /\/v1\/assets\/yt/,
      )
      await expect(card.locator('.play')).toBeVisible()
      await expect(page.locator('iframe')).toHaveCount(0)
      // Under the body; the thumbnail is not one of the post's media.
      const body = (await page.locator('article.post .body').boundingBox())!
      const box = (await card.boundingBox())!
      expect(box.y).toBeGreaterThan(body.y + body.height - 1)
      await expect(page.locator('article.post [data-asset]')).toHaveCount(0)
    })

    test('a list row shows a small card, a placeholder without a thumbnail', async ({
      page,
    }) => {
      await mockExternal(page)
      await page.goto('/')
      const rows = page.locator('.row')
      const youtube = rows
        .filter({ hasText: '新曲的现场版。' })
        .locator('.external-media')
      await expect(youtube.locator('.source')).toHaveText('YouTube')
      await expect(youtube.locator('.thumb img')).toBeVisible()
      const bandcamp = rows
        .filter({ hasText: '整张专辑' })
        .locator('.external-media')
      await expect(bandcamp).toHaveAttribute(
        'href',
        'https://bandcamp.com/EmbeddedPlayer/v=2/album=1/size=large/',
      )
      await expect(bandcamp.locator('.source')).toHaveText('Bandcamp')
      await expect(bandcamp.locator('.thumb img')).toHaveCount(0)
      await expect(bandcamp.locator('.play')).toBeVisible()
      // Opening it leaves the row where it is. The new tab never reaches
      // YouTube: on CI it would answer with a bot check page.
      await page
        .context()
        .route('https://www.youtube.com/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: '' }),
        )
      const opened = page.waitForEvent('popup')
      await youtube.click()
      expect((await opened).url()).toContain('youtube.com/watch?v=abcdefghijk')
      await expect(page).toHaveURL(/\/(\?.*)?$/)
    })
  })
}

test('in the Mini App, Telegram opens it', async ({ page }) => {
  await page.addInitScript(() => {
    const noop = () => {}
    const opened: string[] = []
    Object.assign(globalThis, {
      opened,
      Telegram: {
        WebApp: {
          initData: 'signed',
          initDataUnsafe: {},
          themeParams: {},
          colorScheme: 'light',
          ready: noop,
          expand: noop,
          onEvent: noop,
          offEvent: noop,
          openLink: (url: string) => opened.push(url),
          BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
        },
      },
    })
  })
  await mockExternal(page)
  await page.goto(`/collection/${EMBED_ID}`)
  await page.locator('.external-media').click()
  await expect
    .poll(() => page.evaluate(() => (globalThis as any).opened))
    .toEqual(['https://www.youtube.com/watch?v=abcdefghijk'])
  await expect(page).toHaveURL(new RegExp(`/collection/${EMBED_ID}$`))
})

test('the card shades under the pointer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockExternal(page)
  await page.goto(`/collection/${BANDCAMP_ID}`)
  const card = page.locator('.external-media')
  const shade = () =>
    card.evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.mouse.move(0, 0)
  const before = await shade()
  await card.hover()
  await expect.poll(shade).not.toBe(before)
})
