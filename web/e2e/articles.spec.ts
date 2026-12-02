import { article, ARTICLE_ID, mockArticles } from './article-mock'
import { FOLDER_SLUG } from './desktop-mock'
import { expect, test } from './test'
import type { Article } from '@midden/shared'

// An X Article, kept in the post that publishes it: read in full in place
// of the post's body, as a card of its cover, title and first lines in
// lists and search results, across the history's points and on public
// pages.

const older: Article = {
  ...article,
  title: '在山里住了几天',
  edited_at: undefined,
  blocks: [{ type: 'paragraph', text: '初稿。' }],
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('the post page reads the article in place of its body', async ({
      page,
    }) => {
      await mockArticles(page)
      await page.goto(`/collection/${ARTICLE_ID}`)
      const card = page.locator('article.post')
      const body = card.locator('.article')
      await expect(
        body.getByRole('heading', { name: '在山里住了一周', level: 2 }),
      ).toBeVisible()
      // The post's text was only the article's link.
      await expect(card.locator('.body')).toHaveCount(0)
      await expect(card).not.toContainText('x.com/i/article')
      await expect(body.locator('.article-edited')).toContainText(
        '编辑于2026年11月28日',
      )
      await expect(body.locator('.article-paragraph .font-bold')).toHaveText(
        '没有信号的时候',
      )
      await expect(
        body.getByRole('link', { name: '路线指南' }),
      ).toHaveAttribute('href', 'https://example.com/guide')
      await expect(
        body.getByRole('link', { name: '@mountain_log' }),
      ).toHaveAttribute('href', 'https://x.com/mountain_log')
      await expect(
        body.getByRole('heading', { name: '出发前', level: 3 }),
      ).toBeVisible()
      // Adjacent items make one list; ordered ones are numbered.
      await expect(body.locator('ul > li')).toHaveText(['帐篷', '无人机'])
      await expect(body.locator('ul .line-through')).toHaveText('无人机')
      await expect(body.locator('ol > li')).toHaveCount(3)
      await expect(body.locator('ol')).toHaveCSS('list-style-type', 'decimal')
      await expect(body.locator('blockquote')).toHaveText(
        '山不会因为你来过而改变。',
      )
      await expect(body.locator('pre')).toHaveText(
        'gpxmerge day1.gpx > trip.gpx',
      )
      await expect(body.locator('hr')).toHaveCount(1)
      await expect(body.locator('.article-post .quote')).toContainText(
        '出发前看到的一条帖子：带够水。',
      )
      await expect(body.locator('figcaption')).toHaveText('第二天早上的山谷')
      // The cover and the body image show in the article; the grid under
      // it keeps only the post's own photo.
      await expect(body.locator('[data-asset]')).toHaveCount(2)
      await expect(card.locator('[data-asset="own"]')).toHaveCount(1)
      await expect(card.locator('[data-asset]')).toHaveCount(3)
      const last = (await body
        .locator('.article-paragraph')
        .last()
        .boundingBox())!
      const own = (await card.locator('[data-asset="own"]').boundingBox())!
      expect(own.y).toBeGreaterThan(last.y)
    })

    test('an article image opens the media viewer', async ({ page }) => {
      await mockArticles(page)
      await page.goto(`/collection/${ARTICLE_ID}`)
      await page
        .locator('.article-image')
        .getByRole('button', { name: '放大图片' })
        .click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('a list row shows the article as a card leading to it', async ({
      page,
    }) => {
      await mockArticles(page)
      await page.goto('/')
      const row = page
        .locator('.row')
        .filter({ has: page.locator('.article-card') })
      const articleCard = row.locator('.article-card')
      await expect(articleCard.locator('.article-title')).toHaveText(
        '在山里住了一周',
      )
      await expect(articleCard.locator('.article-preview')).toContainText(
        '没有信号的时候反而写了不少东西。',
      )
      await expect(articleCard.locator('.article-cover img')).toBeVisible()
      // No bare link, and the cover and body image stay out of the thumbnails.
      await expect(row.locator('.preview')).toHaveCount(0)
      await expect(row).not.toContainText('x.com/i/article')
      await expect(row.locator('.thumbs-group [data-asset]')).toHaveCount(1)
      await articleCard.click()
      await expect(page).toHaveURL(new RegExp(`/collection/${ARTICLE_ID}$`))
      await expect(page.locator('.article-title')).toBeVisible()
    })

    test('a search found inside the article previews the text around it', async ({
      page,
    }) => {
      await mockArticles(page)
      await page.goto(`/?q=${encodeURIComponent('雪线')}`)
      const preview = page.locator('.article-card .article-preview')
      await expect(preview.locator('mark')).toHaveText('雪线')
      await expect(preview).toContainText(/^…/)
    })

    test('the history shows the article as each point had it', async ({
      page,
    }) => {
      await mockArticles(page, older)
      await page.goto(`/collection/${ARTICLE_ID}`)
      await expect(page.locator('.article-title')).toHaveText('在山里住了一周')
      const slider = page.getByRole('slider', { name: '内容版本' })
      await slider.focus()
      await page.keyboard.press('Home')
      await expect(page.locator('.article-title')).toHaveText('在山里住了几天')
      await expect(page.locator('.article-edited')).toHaveCount(0)
      await expect(page.locator('.article-paragraph')).toHaveText(['初稿。'])
    })

    test('a public page shows the article too', async ({ page }) => {
      await mockArticles(page)
      await page.goto(`/s/${FOLDER_SLUG}/collection/${ARTICLE_ID}`)
      await expect(page.locator('.article-title')).toHaveText('在山里住了一周')
      await expect(page.locator('.article blockquote')).toBeVisible()
      await page.goto(`/s/${FOLDER_SLUG}`)
      await expect(page.locator('.article-card .article-title')).toHaveText(
        '在山里住了一周',
      )
    })
  })
}

test('the article card shades under the pointer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockArticles(page)
  await page.goto('/')
  const card = page.locator('.article-card')
  const shade = () =>
    card.evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.mouse.move(0, 0)
  const before = await shade()
  await card.hover()
  await expect.poll(shade).not.toBe(before)
})
