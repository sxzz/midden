import { mockDesktop, POST_ID, posts, QUOTED_ID } from './desktop-mock'
import { expect, test, type Page } from './test'

// A post's quote relations as X shows them: the post it quotes embedded
// under its body, and the posts and accounts quoting or reposting it in a
// section of their own, headed by their counts alone. A Telegram post's
// reply is a card too, above its text.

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
        text: '被引用的一条动态：秋天的第一场雪。',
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
              data: { text: '另一条引用它的动态' },
            },
          },
        ],
      },
    }),
  )
}

const CHANNEL = '1500000001'
const REPLY_ID = '00000000-0000-4000-8000-00000000a207'
/** A Telegram post replying to one of its channel's that is saved. */
async function mockReply(page: Page) {
  await mockDesktop(page)
  const channel = {
    key: 'author',
    type: 'telegram.profile',
    external_id: CHANNEL,
    context_only: true,
    data: {
      username: 'harbor_notes',
      name: 'Harbor Notes',
      metadata: { protected: false },
    },
  }
  await page.route(`**/v1/collections/${REPLY_ID}`, (r) =>
    r.fulfill({
      json: {
        ...posts[0]!,
        id: REPLY_ID,
        platform: 'telegram',
        kind: 'post',
        external_id: `${CHANNEL}:7`,
        url: 'https://t.me/harbor_notes/7',
        text: '六点涨潮。',
        author_name: 'Harbor Notes',
        assets: [],
        graph: {
          root: 'post',
          entities: [
            {
              key: 'post',
              type: 'telegram.post',
              external_id: `${CHANNEL}:7`,
              data: {
                text: '六点涨潮。',
                reply_to: {
                  post_id: `${CHANNEL}:5`,
                  url: 'https://t.me/harbor_notes/5',
                },
              },
            },
            channel,
            {
              key: 'replied',
              type: 'telegram.post',
              external_id: `${CHANNEL}:5`,
              context_only: true,
              saved_collection_id: QUOTED_ID,
              saved_text: '今天几点涨潮？',
              data: { text: '' },
            },
          ],
          relations: [
            { source: 'post', target: 'author', type: 'authored_by' },
            { source: 'post', target: 'replied', type: 'replied' },
            { source: 'replied', target: 'author', type: 'authored_by' },
          ],
        },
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
      await expect(quote).toContainText('被引用的一条动态：秋天的第一场雪。')
      await expect(page.locator('.context')).toHaveCount(0)
      await expect(page.locator('main.page')).not.toContainText(
        /引用了这条动态|当前动态/,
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

    test('a Telegram reply shows the post it replies to above its text, opening it here', async ({
      page,
    }) => {
      await mockReply(page)
      await page.goto(`/collection/${REPLY_ID}`)
      const card = page.locator('article.post')
      const replied = card.locator('.relations[aria-label="回复的动态"]')
      await expect(replied).toContainText('今天几点涨潮？')
      await expect(replied).toContainText('Harbor Notes')
      await expect(replied.locator('.relation')).toHaveAttribute(
        'href',
        `/collection/${QUOTED_ID}`,
      )
      // The card stands for the old line, and comes before the text.
      await expect(card.locator('.origin')).toHaveCount(0)
      const body = (await card.locator('.body').boundingBox())!
      const box = (await replied.locator('.quote').boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(body.y + 1)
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
        'https://x.com/x/status/1001',
      )
      await expect(links.nth(2)).toHaveAttribute(
        'href',
        'https://x.com/i/user/8',
      )
      await expect(section).toContainText('另一条引用它的动态')
      // Not on the card, and no labels saying what they are.
      await expect(page.locator('article.post .relation')).toHaveCount(0)
      await expect(page.locator('.context')).toHaveCount(0)
      await expect(page.locator('main.page')).not.toContainText(
        /当前动态|转发这条动态的账号|在X/,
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
