import { mockDesktop, POST_ID, posts, QUOTED_ID } from './desktop-mock'
import { expect, test, type Page } from './test'

// A post's quote relations as X shows them: the post it quotes embedded
// under its body, and the posts and accounts quoting or reposting it in a
// section of their own, headed by their counts alone.

const sidebar = (page: Page) =>
  page.getByRole('complementary', { name: '侧栏' })
/** The quoted post, quoted by two posts and reposted by an account. */
async function mockQuoted(page: Page) {
  await mockDesktop(page)
  await page.route(`**/v1/collections/${QUOTED_ID}`, (r) =>
    r.fulfill({
      json: {
        ...posts[1]!,
        id: QUOTED_ID,
        text: '被引用的一条帖子：秋天的第一场雪。',
        incoming_relations: [
          {
            type: 'quoted',
            entity: {
              key: 'q1',
              type: 'x.post',
              external_id: '1000',
              saved_collection_id: POST_ID,
              data: { text: '今天在山顶看到了云海' },
            },
          },
          {
            type: 'reposted',
            entity: {
              key: 'reposter',
              type: 'x.profile',
              external_id: '8',
              data: { username: 'lake_side', name: '湖边' },
            },
          },
          {
            type: 'quoted',
            entity: {
              key: 'q2',
              type: 'x.post',
              external_id: '1001',
              data: { text: '另一条引用它的帖子' },
            },
          },
        ],
      },
    }),
  )
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('a quoted post is a card under the body, with nothing saying so', async ({
      page,
    }) => {
      await mockDesktop(page)
      await page.goto(`/collection/${POST_ID}`)
      const card = page.locator('article.post')
      const quote = card.locator('.quote')
      await expect(quote).toContainText('被引用的一条帖子：秋天的第一场雪。')
      await expect(page.locator('.context')).toHaveCount(0)
      await expect(page.locator('main.page')).not.toContainText(
        /引用了这条帖子|当前帖子/,
      )
      await expect(page.locator('.quoted-by')).toHaveCount(0)
      // Under the body, inside the card's width.
      const body = (await card.locator('.body').boundingBox())!
      const box = (await quote.boundingBox())!
      const outer = (await card.boundingBox())!
      expect(box.y).toBeGreaterThan(body.y + body.height - 1)
      expect(box.x).toBeGreaterThanOrEqual(outer.x)
      expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width)
    })

    test('those quoting or reposting a post are a section headed by their counts', async ({
      page,
    }) => {
      await mockQuoted(page)
      await page.goto(`/collection/${QUOTED_ID}`)
      const section = page.locator('.section.quoted-by')
      await expect(section.locator('.section-title')).toHaveText(
        '2条引用 · 1次转发',
      )
      // Quotes first, then the repost; links to the saved post here, to X
      // (by id) for the others.
      const links = section.locator('.relation')
      await expect(links).toHaveCount(3)
      await expect(links.nth(0)).toHaveAttribute(
        'href',
        `/collection/${POST_ID}`,
      )
      await expect(links.nth(1)).toHaveAttribute(
        'href',
        'https://x.com/i/web/status/1001',
      )
      await expect(links.nth(2)).toHaveAttribute(
        'href',
        'https://x.com/i/user/8',
      )
      await expect(section).toContainText('另一条引用它的帖子')
      // Not on the card, and no labels saying what they are.
      await expect(page.locator('article.post .relation')).toHaveCount(0)
      await expect(page.locator('.context')).toHaveCount(0)
      await expect(page.locator('main.page')).not.toContainText(
        /当前帖子|转发此帖的账号|在X/,
      )
      // Right after the card, as wide as it, never wider than the window.
      const card = (await page.locator('article.post').boundingBox())!
      const box = (await section.locator('.section-body').boundingBox())!
      expect(box.y).toBeGreaterThan(card.y + card.height)
      expect(Math.abs(box.x - card.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.width - card.width)).toBeLessThanOrEqual(1)
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true)
      if (width < 1000) return
      // The sidebar does not list them again.
      const related = sidebar(page).getByRole('region', { name: '相关' })
      await expect(related).toContainText('作者')
      await expect(related).not.toContainText(/引用了它|转发了它/)
    })
  })
}
