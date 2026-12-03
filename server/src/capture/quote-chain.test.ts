import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { submissions } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { resolveOptions } from './options.ts'
import { submit } from './submit.ts'
import type { FetchRequest, RelatedTarget } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const target = (url: string, extra: Partial<RelatedTarget> = {}) => ({
  url,
  refreshAfterSeconds: 60,
  updatedAt: '',
  publishedAt: '2026-01-01T00:00:00Z',
  mediaTypes: [] as string[],
  postType: '',
  prefetch: Buffer.alloc(0),
  listedAt: '',
  pinned: false,
  ...extra,
})

/**
 * A fake platform where post `n` quotes `quotes[n]`, written by account
 * `a<n>` and mentioning `m<n>`; both accounts are references of the post
 * too, so only the quote may continue a chain. A profile at `u/list` lists
 * `listed` as its timeline.
 */
function setup(
  quotes: Record<string, string>,
  {
    listed = [] as string[],
    now,
  }: { listed?: string[]; now?: () => number } = {},
) {
  const fetched: string[] = []
  ctx = testContext({
    ...(now ? { now } : {}),
    platforms: [
      fakePlatform({
        current: (req: FetchRequest) => {
          fetched.push(req.url.replace('https://fake.test/', ''))
          if (req.kind === 'profile') {
            if (req.externalId !== 'handle:list') return { text: 'account' }
            return {
              text: 'timeline',
              relatedTargets: listed.map((id) =>
                target(`https://fake.test/p/${id}`, {
                  refreshAfterSeconds: 0,
                  postType: 'post',
                }),
              ),
            }
          }
          const id = req.externalId
          const graph = postGraph(id, { text: `post ${id}` })
          const relatedTargets = [
            target(`https://fake.test/u/a${id}`),
            target(`https://fake.test/u/m${id}`),
          ]
          const quoted = quotes[id]
          if (quoted) {
            graph.entities.push({
              key: 'quoted',
              type: 'fake.post',
              externalId: quoted,
              dataJson: Buffer.from('{"text":""}'),
              resourceIndices: [],
              contextOnly: true,
            })
            graph.relations.push({
              source: 'post',
              target: 'quoted',
              type: 'quoted',
            })
            relatedTargets.unshift(target(`https://fake.test/p/${quoted}`))
          }
          return { text: `post ${id}`, graph, relatedTargets }
        },
      }),
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  return { c: ctx, fetched }
}

const levels = (c: CaptureContext) =>
  Object.fromEntries(
    c.db
      .select({ input: submissions.input, level: submissions.quoteLevel })
      .from(submissions)
      .all()
      .filter((row) => row.level > 0)
      .map((row) => [row.input.replace('https://fake.test/', ''), row.level]),
  )

// 1 quotes 2, which quotes 3, … down to 6.
const CHAIN = { 1: '2', 2: '3', 3: '4', 4: '5', 5: '6' }

describe('quote chains', () => {
  test('a post follows its quotes three levels down, and only its quotes', async () => {
    const { c, fetched } = setup(CHAIN)
    submit(c, { userId: adminId(c.db), url: 'https://fake.test/p/1' })
    await c.queue.drain()
    // The post and its own quote hydrate their references as before; the
    // quote's quote follows its own quote alone; the third stops.
    expect(fetched.toSorted()).toEqual(
      ['p/1', 'u/a1', 'u/m1', 'p/2', 'u/a2', 'u/m2', 'p/3', 'p/4'].toSorted(),
    )
    expect(levels(c)).toEqual({ 'p/2': 1, 'p/3': 2, 'p/4': 3 })
  })

  test('a timeline member follows its quotes as a single post does', async () => {
    const { c, fetched } = setup(CHAIN, { listed: ['1'] })
    submit(c, {
      userId: adminId(c.db),
      url: 'https://fake.test/u/list',
      options: resolveOptions({ count: 1 }),
    })
    await c.queue.drain()
    // The member hydrates its references; the quotes below it follow
    // their quotes alone, as deep as the cards go.
    expect(fetched.toSorted()).toEqual(
      ['u/list', 'p/1', 'u/a1', 'u/m1', 'p/2', 'p/3', 'p/4'].toSorted(),
    )
  })

  test('posts already saved are not fetched again for nesting', async () => {
    let clock = Date.parse('2026-01-01T00:00:00Z')
    const { c, fetched } = setup(CHAIN, { listed: ['1'], now: () => clock })
    submit(c, { userId: adminId(c.db), url: 'https://fake.test/p/3' })
    await c.queue.drain()
    fetched.length = 0
    // Long after: a quote's own refresh window (60 s) has passed.
    clock += 86_400_000
    submit(c, {
      userId: adminId(c.db),
      url: 'https://fake.test/u/list',
      options: resolveOptions({ count: 1 }),
    })
    await c.queue.drain()
    // 2 is the member's own quote and is read again, as before; 3 and 4
    // were saved by the first request and only nest.
    expect(fetched.toSorted()).toEqual(
      ['u/list', 'p/1', 'u/a1', 'u/m1', 'p/2'].toSorted(),
    )
    expect(levels(c)).toMatchObject({ 'p/3': 2, 'p/4': 3 })
  })

  test('a cycle of quotes stops without fetching a post twice', async () => {
    const { c, fetched } = setup({ 1: '2', 2: '1' })
    submit(c, { userId: adminId(c.db), url: 'https://fake.test/p/1' })
    await c.queue.drain()
    expect(fetched.filter((url) => url.startsWith('p/')).toSorted()).toEqual([
      'p/1',
      'p/2',
    ])
    // The chain ends at its depth even round a cycle.
    expect(
      c.db
        .select({ level: submissions.quoteLevel })
        .from(submissions)
        .all()
        .every((row) => row.level <= 3),
    ).toBe(true)
  })

  test('without 「采集引用、转发的原帖」 no quote is followed', async () => {
    const { c, fetched } = setup(CHAIN)
    submit(c, {
      userId: adminId(c.db),
      url: 'https://fake.test/p/1',
      options: resolveOptions({ capture_references: false }),
    })
    await c.queue.drain()
    expect(fetched.filter((url) => url.startsWith('p/'))).toEqual(['p/1'])
    expect(
      c.db
        .select()
        .from(submissions)
        .where(eq(submissions.quoteLevel, 1))
        .all(),
    ).toEqual([])
  })
})
