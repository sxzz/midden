import { mockDesktop, posts } from './desktop-mock'
import { expect, test, type Page } from './test'

// A Threads post's page: its author's own thread around it, drawn as posts
// joined by a line, the page opening at the post; its topic and link card.
// A Threads profile and the Instagram account it shows link to each other.

const POST = '44444444-4444-4444-8444-000000000020'
const FIRST = '44444444-4444-4444-8444-000000000005'
const BEFORE = '44444444-4444-4444-8444-000000000010'
const THREADS = '44444444-4444-4444-8444-0000000000a1'
const INSTAGRAM = '44444444-4444-4444-8444-0000000000b1'

const at = (minute: number) =>
  `2026-11-24T08:${String(minute).padStart(2, '0')}:00.000Z`
const author = {
  key: 'author',
  type: 'threads.profile',
  external_id: '9001',
  context_only: true,
  data: { username: 'orla.fixture', name: 'Orla', metadata: {} },
}
// The thread: posts 5, 10 and 20 saved here, 30 not. Post 20 says a lot,
// so the page is tall enough to open at it.
const THREAD = [
  { n: '5', id: FIRST, text: '同一串的第5条：开头。' },
  { n: '10', id: BEFORE, text: '同一串的第10条：接着说。' },
  {
    n: '20',
    id: POST,
    text: Array.from(
      { length: 30 },
      (_, i) => `串的中间一条，第${i + 1}段。`,
    ).join('\n\n'),
  },
  { n: '30' },
]
const savedText = (n: string) => THREAD.find((p) => p.n === n)!.text
/** A saved post of the thread as its page reads it, the rest around it. */
function threadPost(n: string) {
  const own = THREAD.find((p) => p.n === n)!
  const others = THREAD.filter((p) => p.n !== n)
  const extra =
    n === '20'
      ? {
          topic: { name: '园艺' },
          link_preview: {
            url: 'https://example.test/garden',
            site_name: 'example.test',
            title: '种子的故事',
          },
        }
      : {}
  return {
    ...posts[0]!,
    id: own.id!,
    url: `https://www.threads.com/@orla.fixture/post/C${n}`,
    text: own.text!,
    author_name: 'Orla',
    published_at: at(Number(n)),
    assets: [],
    graph: {
      root: 'post',
      entities: [
        {
          key: 'post',
          type: 'threads.post',
          external_id: n,
          data: {
            text: own.text,
            published_at: at(Number(n)),
            replies: Number(n),
            reposts: 1,
            quotes: 0,
            likes: 100 + Number(n),
            ...extra,
          },
        },
        author,
        // Listed out of order; the page orders them by time.
        ...others.toReversed().map((p) => ({
          key: `thread_${p.n}`,
          type: 'threads.post',
          external_id: p.n,
          context_only: true,
          data: {
            text: '',
            shortcode: `C${p.n}`,
            published_at: at(Number(p.n)),
          },
          ...(p.id ? { saved_collection_id: p.id, saved_text: p.text } : {}),
        })),
      ],
      relations: [
        { source: 'post', target: 'author', type: 'authored_by' },
        ...others.flatMap((p) => [
          { source: 'post', target: `thread_${p.n}`, type: 'thread' },
          { source: `thread_${p.n}`, target: 'author', type: 'authored_by' },
        ]),
      ],
    },
  }
}

function profileOf(
  id: string,
  type: 'threads.profile' | 'instagram.profile',
  linked: Record<string, unknown>,
) {
  const threads = type === 'threads.profile'
  return {
    ...posts[0]!,
    id,
    url: threads
      ? 'https://www.threads.com/@orla.fixture'
      : 'https://www.instagram.com/orla.fixture/',
    text: '',
    author_name: 'Orla',
    published_at: undefined,
    assets: [],
    graph: {
      root: 'author',
      entities: [
        {
          key: 'author',
          type,
          external_id: threads ? '9001' : '8001',
          data: {
            username: 'orla.fixture',
            name: 'Orla',
            metadata: threads
              ? { instagram_linked: true }
              : { threads_username: 'orla.fixture' },
          },
        },
      ],
      relations: [],
    },
    linked_account: { key: 'linked_account', ...linked },
  }
}

async function mockThreads(page: Page) {
  await mockDesktop(page)
  for (const p of THREAD)
    if (p.id)
      await page.route(`**/v1/collections/${p.id}`, (r) =>
        r.fulfill({ json: threadPost(p.n) }),
      )
  await page.route(`**/v1/collections/${THREADS}`, (r) =>
    r.fulfill({
      json: profileOf(THREADS, 'threads.profile', {
        type: 'instagram.profile',
        external_id: '8001',
        saved_collection_id: INSTAGRAM,
        data: { username: 'orla.fixture' },
      }),
    }),
  )
  await page.route(`**/v1/collections/${INSTAGRAM}`, (r) =>
    r.fulfill({
      json: profileOf(INSTAGRAM, 'instagram.profile', {
        type: 'threads.profile',
        external_id: '9001',
        saved_collection_id: THREADS,
        data: { username: 'orla.fixture' },
      }),
    }),
  )
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('a Threads post shows its author’s thread around it, opening at the post', async ({
      page,
    }) => {
      await mockThreads(page)
      await page.goto(`/collection/${POST}`)
      const main = page.locator('article.post[aria-current="true"]')
      await expect(main.locator('.body')).toContainText('第30段')
      // The posts before it, whole, with their counts, then it, then the
      // one after it, which is not saved here and links to Threads.
      const before = page.locator('.post-thread.before .thread-post')
      await expect(before.locator('.preview')).toHaveText([
        savedText('5'),
        savedText('10'),
      ])
      await expect(before.nth(1).locator('.stats .stat')).toHaveText([
        '10 回复',
        '1 转发',
        '0 引用',
        '110 点赞',
      ])
      await expect(before.nth(0).locator('a.head')).toHaveAttribute(
        'href',
        `/collection/${FIRST}`,
      )
      const after = page.locator('.post-thread.after .thread-post')
      await expect(after).toHaveCount(1)
      await expect(after).toHaveAttribute(
        'href',
        'https://www.threads.com/t/C30',
      )
      await expect(after.locator('.text')).toContainText('动态30')
      // Opened at the post, its thread's earlier posts above it, the
      // page's bar (sticky beside the sidebar) clear of it.
      await expect
        .poll(async () => (await main.boundingBox())!.y)
        .toBeLessThan(width < 1000 ? 30 : 90)
      expect((await main.boundingBox())!.y).toBeGreaterThanOrEqual(0)
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
      // The line comes down from the post before into its avatar.
      const line = await page.evaluate(() => {
        const row = document.querySelectorAll(
          '.post-thread.before .thread-post',
        )[1]!
        const box = row.getBoundingClientRect()
        const style = getComputedStyle(row, '::after')
        const left = Number(style.left.replace('px', ''))
        const avatar = document
          .querySelector('article.post[aria-current] .avatar')!
          .getBoundingClientRect()
        return {
          line: box.x + left + 1,
          avatar: avatar.x + avatar.width / 2,
          bottom: box.bottom,
          into: avatar.top,
        }
      })
      expect(Math.abs(line.line - line.avatar)).toBeLessThan(1.5)
      expect(line.into - line.bottom).toBeLessThan(20)
      // Its topic and link card, and none of the thread under its body.
      await expect(main.locator('a.topic')).toHaveText('园艺')
      await expect(main.locator('a.link-preview')).toContainText('种子的故事')
      await expect(main.locator('.relation')).toHaveCount(0)
      const body = (await page.locator('.section-body').first().boundingBox())!
      expect(body.x + body.width).toBeLessThanOrEqual(width)
      await page.mouse.move(0, 0)
      await page.screenshot({ path: `test-results/threads-post-${width}.png` })
    })

    test('a thread has the same shapes in light and dark', async ({ page }) => {
      await mockThreads(page)
      const shapes = async (scheme: 'light' | 'dark') => {
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto(`/collection/${POST}`)
        await expect(page.locator('.post-thread.before .preview')).toHaveCount(
          2,
        )
        await page.mouse.move(0, 0)
        return page
          .locator('.thread-post, article.post, .post-thread')
          .evaluateAll((els) =>
            els.map((el) => {
              const box = el.getBoundingClientRect()
              const line = getComputedStyle(el, '::after')
              return [
                box.x,
                box.y + window.scrollY,
                box.width,
                box.height,
                line.left,
                line.top,
                line.width,
              ].map((v) => (typeof v === 'number' ? Math.round(v) : v))
            }),
          )
      }
      const light = await shapes('light')
      expect(light.length).toBeGreaterThan(3)
      expect(await shapes('dark')).toEqual(light)
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({
        path: `test-results/threads-post-${width}-dark.png`,
      })
    })

    test('a post of the thread opens as the post, and history comes back to where the reader was', async ({
      page,
    }) => {
      await mockThreads(page)
      await page.goto(`/collection/${POST}`)
      const main = page.locator('article.post[aria-current="true"]')
      await expect(main.locator('.body')).toContainText('第30段')
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(100)
      // The reader scrolls up to the start of the thread.
      await page.mouse.move(width / 2, 300)
      await page.mouse.wheel(0, -5000)
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      // Post 10 opens as the post, the whole thread around it.
      await page
        .locator('.post-thread.before .thread-post')
        .nth(1)
        .locator('a.head')
        .click()
      await expect(page).toHaveURL(new RegExp(`/collection/${BEFORE}$`))
      await expect(main.locator('.body')).toHaveText(savedText('10'))
      await expect(
        page.locator('.post-thread.before .thread-post .preview'),
      ).toHaveText([savedText('5')])
      await expect(page.locator('.post-thread.after .thread-post')).toHaveCount(
        2,
      )
      await expect
        .poll(async () => (await main.boundingBox())!.y)
        .toBeLessThan(width < 1000 ? 30 : 90)
      // Somewhere else on it, then back and forward.
      await page.mouse.wheel(0, 150)
      await page.waitForTimeout(200)
      const there = await page.evaluate(() => window.scrollY)
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`/collection/${POST}$`))
      await expect(main.locator('.body')).toContainText('第30段')
      // Where the reader left it, not opened at the post again.
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
      await page.waitForTimeout(300)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      await page.goForward()
      await expect(page).toHaveURL(new RegExp(`/collection/${BEFORE}$`))
      await expect
        .poll(() => page.evaluate(() => Math.round(window.scrollY)))
        .toBe(Math.round(there))
      // A reload keeps it too.
      await page.reload()
      await expect(main.locator('.body')).toHaveText(savedText('10'))
      await expect
        .poll(() => page.evaluate(() => Math.round(window.scrollY)))
        .toBe(Math.round(there))
    })

    test('a Threads profile and its Instagram account link to each other', async ({
      page,
    }) => {
      await mockThreads(page)
      await page.goto(`/collection/${THREADS}`)
      const instagram = page.locator('article.post a.linked-account')
      await expect(instagram).toHaveText('Instagram账号 @orla.fixture')
      await instagram.click()
      await expect(page).toHaveURL(new RegExp(`/collection/${INSTAGRAM}$`))
      await page.mouse.move(0, 0)
      await page.screenshot({
        path: `test-results/threads-profile-${width}.png`,
      })
      const threads = page.locator('article.post a.linked-account')
      await expect(threads).toHaveText('Threads账号 @orla.fixture')
      await expect(threads).toHaveAttribute('href', `/collection/${THREADS}`)
    })
  })
}
