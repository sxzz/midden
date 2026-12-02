import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { captures, jobs, revisions } from '#db/schema.ts'
import { RelatedTarget, type FetchRequest } from '#platforms/protocol.ts'
import { status } from '#platforms/rpc.ts'
import { upstream } from '#platforms/upstream.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  fakeProfile,
  postGraph,
} from '#testing/fake-platform.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** What cuts the timeline short on a fetch, if anything. */
type Cut = 'rate-limit' | 'timeout' | 'unavailable' | 'page-cap' | undefined

/**
 * A profile whose timeline lists one post, or is cut short after it was
 * read: a rate limit answered by the API (a 429 the gate records), a
 * timeout, or a source down for now, each given by `cuts` in turn.
 */
function setup(cuts: Cut[]) {
  let clock = Date.parse('2026-11-26T08:00:00Z')
  const fetches: FetchRequest[] = []
  const reset = Math.floor(clock / 1000) + 900
  const fetcher = (async () =>
    new Response('Too Many Requests', {
      status: 429,
      headers: { 'retry-after': String(reset - Math.floor(clock / 1000)) },
    })) as typeof fetch
  const answer = async (req: FetchRequest) => {
    if (req.kind === 'post')
      return {
        text: 'post',
        graph: postGraph(req.externalId, { text: 'post' }),
      }
    fetches.push(req)
    const profile = fakeProfile(req.externalId)
    const cut = cuts.shift()
    if (!cut) return { ...profile, relatedTargets: [post(1), post(2)] }
    let error: Error
    switch (cut) {
      case 'rate-limit':
        await upstream(
          fetcher,
          'https://api.fxtwitter.com/2/profile/1/statuses',
        )
        error = new FakeFailure(status.UNAVAILABLE, '来源平台限流', {
          'rate-limited': '1',
        })
        break
      case 'timeout':
        error = new DOMException('The operation timed out.', 'TimeoutError')
        break
      case 'unavailable':
        error = new FakeFailure(status.UNAVAILABLE, '来源平台暂时不可用')
        break
      case 'page-cap':
        error = new FakeFailure(status.RESOURCE_EXHAUSTED, '超出翻页上限')
    }
    return {
      ...profile,
      relatedTargets: [post(1)],
      incomplete: true,
      interrupted: true,
      interruption: error,
      warnings: ['动态获取中断。'],
    }
  }
  const c = testContext({
    platforms: [fakePlatform({ current: answer })],
    handlers: captureHandlers,
    now: () => clock,
  })
  ctx = c
  c.queue.start()
  return {
    ctx: c,
    fetches,
    reset: reset * 1000,
    advance: (ms: number) => (clock += ms),
  }
}

const post = (n: number) =>
  RelatedTarget.fromPartial({
    url: `https://fake.test/p/${n}`,
    refreshAfterSeconds: 60,
  })

const PROFILE = 'https://fake.test/u/1'
const captureOf = (c: CaptureContext, id: string) =>
  c.db.select().from(captures).where(eq(captures.id, id)).get()!
/** The versions of the profile captured by `id`. */
const versions = (c: CaptureContext, id: string) =>
  c.db
    .select()
    .from(revisions)
    .where(eq(revisions.collectionId, captureOf(c, id).collectionId))
    .all()
const jobOf = (c: CaptureContext, id: string) =>
  c.db.select().from(jobs).where(eq(jobs.ref, id)).get()

/** Run due jobs until nothing is left to run now, with time passing by. */
async function settle(c: CaptureContext, advance: (ms: number) => void) {
  for (let i = 0; i < 6; i++) {
    await c.queue.drain()
    advance(20_000)
  }
  await c.queue.drain()
}

test('a timeline cut short by a rate limit waits for its end and is read whole', async () => {
  const { ctx, fetches, reset, advance } = setup(['rate-limit'])
  const job = submit(ctx, { userId: adminId(ctx.db), url: PROFILE })
  await ctx.queue.drain()
  // Nothing kept: the job waits for the limit, using no attempt.
  expect(captureOf(ctx, job.id)).toMatchObject({ state: 'queued' })
  expect(jobOf(ctx, job.id)).toMatchObject({
    attempt: 0,
    rateScope: 'fxtwitter:public',
    runAt: new Date(reset),
  })
  expect(versions(ctx, job.id)).toEqual([])

  advance(reset - Date.parse('2026-11-26T08:00:00Z'))
  await settle(ctx, advance)
  expect(fetches).toHaveLength(2)
  expect(captureOf(ctx, job.id)).toMatchObject({
    state: 'complete',
    interrupted: false,
  })
  // One version, the whole one.
  expect(versions(ctx, job.id)).toHaveLength(1)
})

test('a timeline cut short by a timeout or an unavailable source is read again', async () => {
  const { ctx, fetches, advance } = setup(['timeout', 'unavailable'])
  const job = submit(ctx, { userId: adminId(ctx.db), url: PROFILE })
  await ctx.queue.drain()
  expect(captureOf(ctx, job.id).state).toBe('queued')
  expect(jobOf(ctx, job.id)).toMatchObject({ attempt: 1, state: 'available' })
  await settle(ctx, advance)
  expect(fetches).toHaveLength(3)
  expect(captureOf(ctx, job.id)).toMatchObject({
    state: 'complete',
    interrupted: false,
  })
  expect(versions(ctx, job.id)).toHaveLength(1)
})

test('the last attempt keeps what it read, as an interrupted capture', async () => {
  const { ctx, fetches, advance } = setup(['timeout', 'timeout', 'timeout'])
  const job = submit(ctx, { userId: adminId(ctx.db), url: PROFILE })
  await settle(ctx, advance)
  expect(fetches).toHaveLength(3)
  expect(captureOf(ctx, job.id)).toMatchObject({
    state: 'partial',
    interrupted: true,
  })
})

test('a listing stopped by what the source is is kept at once', async () => {
  const { ctx, fetches, advance } = setup(['page-cap'])
  const job = submit(ctx, { userId: adminId(ctx.db), url: PROFILE })
  await settle(ctx, advance)
  expect(fetches).toHaveLength(1)
  expect(captureOf(ctx, job.id)).toMatchObject({
    state: 'partial',
    interrupted: true,
  })
})
