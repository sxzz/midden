import { mockDesktop, POST_ID, posts, QUOTED_ID } from './desktop-mock'
import { expect, test, type Page } from './test'

// Quotes nest as on X: the quoted post's card holds the post it quotes,
// which holds the one that one quotes. Three cards under a post at most;
// the deepest links to its own post for the rest, and a quote that comes
// round again ends the chain.

/** Saved post `id`, by `作者<id>`, quoting `next` in turn. */
function saved(id: number, next?: object): object {
  return {
    key: `q${id}`,
    type: 'x.post',
    external_id: String(id),
    saved_collection_id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    saved_text: `第${id}层引用的正文。`,
    saved_author: {
      key: `a${id}`,
      type: 'x.profile',
      external_id: String(100 + id),
      data: { name: `作者${id}`, username: `author_${id}` },
    },
    data: { text: '' },
    ...(next ? { saved_reference: { type: 'quoted', entity: next } } : {}),
  }
}

/** A chain of `depth` saved posts below the quote, 901 first. */
const chain = (depth: number) =>
  Array.from({ length: depth }, (_, i) => 901 + depth - 1 - i).reduce<
    object | undefined
  >((next, id) => saved(id, next), undefined)

/** The first post, quoting 900, which quotes down `below`. */
function quoting(below: object | undefined) {
  const post = posts[0]!
  return {
    ...post,
    graph: {
      ...post.graph,
      entities: post.graph.entities.map((e) =>
        e.key === 'quoted'
          ? {
              ...e,
              saved_text: '被引用的一条动态：秋天的第一场雪。',
              ...(below
                ? { saved_reference: { type: 'quoted', entity: below } }
                : {}),
            }
          : e,
      ),
    },
  }
}

async function mock(page: Page, below: object | undefined) {
  await mockDesktop(page)
  const post = quoting(below)
  await page.route(`**/v1/collections/${POST_ID}`, (r) =>
    r.fulfill({ json: post }),
  )
  await page.route(/\/v1\/collections(\?|$)/, (r) =>
    r.fulfill({ json: { items: [post, ...posts.slice(1)] } }),
  )
  // The first nested card's own page, which it opens.
  const first = '00000000-0000-4000-8000-000000000901'
  await page.route(`**/v1/collections/${first}`, (r) =>
    r.fulfill({
      json: {
        ...posts[1]!,
        id: first,
        text: '第901层引用的正文。',
        graph: {
          root: 'post',
          entities: [
            { key: 'post', type: 'x.post', external_id: '901', data: {} },
            { ...saved(902), key: 'quoted' },
          ],
          relations: [{ source: 'post', target: 'quoted', type: 'quoted' }],
        },
      },
    }),
  )
}

/** Each box lies inside the one before it. */
async function nestedBoxes(page: Page, selector: string) {
  const boxes = await page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return [r.left, r.top, r.right, r.bottom]
    }),
  )
  for (const [i, box] of boxes.entries()) {
    if (!i) continue
    const outer = boxes[i - 1]!
    expect(box[0]).toBeGreaterThan(outer[0])
    expect(box[1]).toBeGreaterThan(outer[1])
    expect(box[2]).toBeLessThan(outer[2])
    expect(box[3]).toBeLessThanOrEqual(outer[3])
  }
  return boxes
}

const fits = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  )

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('a post shows three nested cards, the deepest linking on', async ({
      page,
    }) => {
      // Four below the quote: two nest, the third says there is more.
      await mock(page, chain(4))
      await page.goto(`/collection/${POST_ID}`)
      const quote = page.locator('article.post .quote')
      await expect(quote).toContainText('被引用的一条动态')
      const nested = quote.locator('.nested-quote')
      await expect(nested).toHaveCount(2)
      await expect(nested.nth(0)).toContainText('作者901')
      await expect(nested.nth(0)).toContainText('第901层引用的正文。')
      await expect(nested.nth(1)).toContainText('第902层引用的正文。')
      await expect(quote).not.toContainText('第903层')
      await nestedBoxes(page, 'article.post .quote, article.post .nested-quote')
      const more = nested.nth(1).getByRole('link', { name: '查看引用的动态' })
      await expect(more).toHaveAttribute(
        'href',
        '/collection/00000000-0000-4000-8000-000000000902',
      )
      expect(await fits(page)).toBe(true)
      // A nested card opens its own post here: anywhere on it, its top
      // edge say (its middle holds the next card).
      await nested
        .nth(0)
        .getByRole('link', { name: '第901层引用的正文。' })
        .click({ position: { x: 40, y: 4 } })
      await expect(page).toHaveURL(
        /\/collection\/00000000-0000-4000-8000-000000000901$/,
      )
      await expect(page.locator('article.post .quote')).toContainText(
        '第902层引用的正文。',
      )
    })

    test('a list row nests the same cards, smaller', async ({ page }) => {
      await mock(page, chain(4))
      await page.goto('/')
      const row = page.locator('.row').first()
      await expect(row.locator('.nested-quote')).toHaveCount(2)
      await expect(
        row.getByRole('link', { name: '查看引用的动态' }),
      ).toBeVisible()
      await nestedBoxes(
        page,
        '.row >> nth=0 >> .quote, .row >> nth=0 >> .nested-quote',
      )
      expect(await fits(page)).toBe(true)
    })

    test('a quote coming back round ends the chain', async ({ page }) => {
      // 900 quotes 901, which quotes the post itself.
      const back = {
        key: 'back',
        type: 'x.post',
        external_id: '1000',
        saved_collection_id: POST_ID,
        saved_text: '根帖',
        data: { text: '' },
      }
      await mock(page, saved(901, back))
      await page.goto(`/collection/${POST_ID}`)
      const quote = page.locator('article.post .quote')
      await expect(quote.locator('.nested-quote')).toHaveCount(1)
      await expect(quote.locator('.quote-more')).toHaveCount(0)
      await expect(quote).toContainText('第901层引用的正文。')
    })

    test('nested cards have the same shapes in light and dark', async ({
      page,
    }) => {
      await mock(page, chain(4))
      const measure = async (scheme: 'light' | 'dark') => {
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto(`/collection/${POST_ID}`)
        await expect(page.locator('html')).toHaveClass(
          scheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/,
        )
        await expect(page.locator('.nested-quote')).toHaveCount(2)
        return page
          .locator('article.post .quote, .nested-quote, .quote-more')
          .evaluateAll((els) =>
            els.map((el) => {
              const r = el.getBoundingClientRect()
              const s = getComputedStyle(el)
              return [r.x, r.y, r.width, r.height, s.borderRadius, s.padding]
            }),
          )
      }
      const light = await measure('light')
      expect(await measure('dark')).toEqual(light)
    })
  })
}

test('the quoted post’s own page nests from there', async ({ page }) => {
  // The quote's page shows its own quote chain the same way.
  await mockDesktop(page)
  await page.route(`**/v1/collections/${QUOTED_ID}`, (r) =>
    r.fulfill({
      json: {
        ...posts[1]!,
        id: QUOTED_ID,
        graph: {
          root: 'post',
          entities: [
            { key: 'post', type: 'x.post', external_id: '900', data: {} },
            { ...(saved(901, saved(902)) as object), key: 'quoted' },
          ],
          relations: [{ source: 'post', target: 'quoted', type: 'quoted' }],
        },
      },
    }),
  )
  await page.goto(`/collection/${QUOTED_ID}`)
  const quote = page.locator('article.post .quote')
  await expect(quote).toContainText('第901层引用的正文。')
  await expect(quote.locator('.nested-quote')).toHaveCount(1)
  await expect(quote.locator('.nested-quote')).toContainText('第902层')
})
