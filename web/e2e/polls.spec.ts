import { expect, test, type Page } from './test'

// A post's poll in the list and on its page: each choice's bar, votes and
// share, the total, and whether it has ended and its votes are the result.

const openId = '66666666-6666-4666-8666-666666666661'
const endedId = '66666666-6666-4666-8666-666666666662'
const HOUR = 3_600_000

const author = {
  key: 'author',
  type: 'x.profile',
  external_id: '100',
  data: { name: '投票测试', username: 'poll_fixture' },
}
function pollPost(
  id: string,
  external: string,
  text: string,
  data: Record<string, unknown>,
  observedAt: string,
) {
  return {
    id,
    url: `https://x.com/poll_fixture/status/${external}`,
    observed_at: observedAt,
    saved_at: observedAt,
    published_at: '2026-11-20T08:00:00Z',
    revision_id: `r${external}`,
    author_name: '投票测试',
    text,
    assets: [],
    graph: {
      root: 'post',
      entities: [
        { key: 'post', type: 'x.post', external_id: external, data },
        author,
      ],
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    },
  }
}

async function mock(page: Page) {
  const now = Date.now()
  const open = pollPost(
    openId,
    '1',
    '周末去哪？',
    {
      text: '周末去哪？',
      poll: {
        choices: [{ label: '山里' }, { label: '海边' }],
        ends_at: new Date(now + 26 * HOUR + 60_000).toISOString(),
      },
      poll_votes_1: 30,
      poll_votes_2: 10,
      poll_final: false,
    },
    new Date(now - HOUR).toISOString(),
  )
  // Two choices of the same label, and numeric ones, in X's order.
  const ended = pollPost(
    endedId,
    '2',
    '几点出发？',
    {
      text: '几点出发？',
      poll: {
        choices: [{ label: '10' }, { label: '5' }, { label: '10' }],
        ends_at: '2026-11-21T08:00:00Z',
      },
      poll_votes_1: 5,
      poll_votes_2: 2,
      poll_votes_3: 1,
      poll_final: true,
    },
    '2026-11-22T08:00:00Z',
  )
  await page.context().route('**/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const fixed: Record<string, unknown> = {
      '/v1/session': {},
      '/v1/tags': [],
      '/v1/folders': [],
      '/v1/collections': { items: [open, ended] },
      '/v1/collections/count': { count: 2, types: { 'x.post': 2 } },
      '/v1/collections/perspectives': { items: [] },
      [`/v1/collections/${openId}`]: open,
      [`/v1/collections/${endedId}`]: ended,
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

const choiceTexts = (page: Page, scope: string) =>
  page.locator(`${scope} .poll .choice`).allInnerTexts()

test('a list row shows each choice’s votes and share, and the time left', async ({
  page,
}) => {
  await page.goto('/')
  const row = page.locator('.row').first()
  const poll = row.getByRole('region', { name: '投票' })
  await expect(poll).toBeVisible()
  expect(
    (await choiceTexts(page, '.row:first-child')).map((t) =>
      t.replaceAll(/\s+/g, ' '),
    ),
  ).toEqual(['山里 30 票 75%', '海边 10 票 25%'])
  await expect(row.locator('.poll .summary')).toHaveText('40 票 · 剩余1天2小时')
  // The bar is the choice's share.
  const [first, second] = await row.locator('.poll .choice').all()
  const bar = async (choice: typeof first) => {
    const own = (await choice!.boundingBox())!.width
    const fill = (await choice!.locator('[aria-hidden="true"]').boundingBox())!
      .width
    return fill / own
  }
  expect(await bar(first)).toBeCloseTo(0.75, 1)
  expect(await bar(second)).toBeCloseTo(0.25, 1)
  // The poll is part of the row: a click on it opens the post.
  await poll.locator('.choice').first().click()
  await expect(page).toHaveURL(`/collection/${openId}`)
})

test('the post page shows an ended poll’s result, choices kept as X ordered them', async ({
  page,
}) => {
  await page.goto(`/collection/${endedId}`)
  const poll = page.locator('.post .poll')
  await expect(poll).toBeVisible()
  expect(
    (await choiceTexts(page, '.post')).map((t) => t.replaceAll(/\s+/g, ' ')),
  ).toEqual(['10 5 票 62.5%', '5 2 票 25%', '10 1 票 12.5%'])
  await expect(poll.locator('.summary')).toHaveText('8 票 · 已结束 · 最终结果')
  // The most voted choice stands out once the poll has ended.
  const weight = (i: number) =>
    poll
      .locator('.choice')
      .nth(i)
      .locator('span')
      .nth(1)
      .evaluate((el) => getComputedStyle(el).fontWeight)
  expect(Number(await weight(0))).toBeGreaterThan(Number(await weight(1)))
})

for (const width of [390, 1280]) {
  test(`quote cards show their posts’ polls at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const quoting = pollPost(
      '66666666-6666-4666-8666-666666666663',
      '3',
      '大家投一下。',
      { text: '大家投一下。' },
      '2026-11-22T08:00:00Z',
    )
    // A saved post with a poll, quoting another with one.
    const saved = (id: number, label: string, next?: object): object => ({
      key: `q${id}`,
      type: 'x.post',
      external_id: String(id),
      saved_collection_id: `00000000-0000-4000-8000-000000000${id}`,
      saved_text: `第${id}条`,
      saved_poll: {
        data: {
          poll: {
            choices: [{ label }, { label: '都行' }],
            ends_at: '2026-11-21T08:00:00Z',
          },
          poll_votes_1: 3,
          poll_votes_2: 1,
          poll_final: true,
        },
        observed_at: '2026-11-22T08:00:00Z',
      },
      data: {},
      ...(next ? { saved_reference: { type: 'quoted', entity: next } } : {}),
    })
    quoting.graph.entities.push({
      ...(saved(901, '山里', saved(902, '海边')) as typeof author),
      key: 'quoted',
    })
    quoting.graph.relations.push({
      source: 'post',
      target: 'quoted',
      type: 'quoted',
    })
    await page.route('**/v1/collections', (r) =>
      r.fulfill({ json: { items: [quoting] } }),
    )
    await page.route(/\/v1\/collections\?/, (r) =>
      r.fulfill({ json: { items: [quoting] } }),
    )
    await page.route(`**/v1/collections/${quoting.id}`, (r) =>
      r.fulfill({ json: quoting }),
    )
    // The quoted post's own page, which its card opens.
    const quotedId = '00000000-0000-4000-8000-000000000901'
    await page.route(`**/v1/collections/${quotedId}`, (r) =>
      r.fulfill({
        json: pollPost(quotedId, '901', '第901条', {}, '2026-11-22T08:00:00Z'),
      }),
    )
    for (const [path, scope] of [
      ['/', '.row'],
      [`/collection/${quoting.id}`, 'article.post'],
    ]) {
      await page.goto(path!)
      const card = page.locator(`${scope} .quote`)
      const polls = card.locator('.poll')
      await expect(polls).toHaveCount(2)
      await expect(polls.nth(0).locator('.summary')).toHaveText(
        '4 票 · 已结束 · 最终结果',
      )
      await expect(card.locator('.nested-quote .poll')).toContainText('海边')
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true)
    }
    // The poll is part of the card: a click on it opens that post.
    // Forced: the card's link takes the pointer over the choice, as meant.
    await page
      .locator('article.post .quote .poll .choice')
      .first()
      .click({ force: true })
    await expect(page).toHaveURL(/\/collection\/0{8}-.*901$/)
  })
}
