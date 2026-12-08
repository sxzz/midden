import { asc, eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { captures, collections, collectionStates } from '#db/schema.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  type FakeFetch,
} from '#testing/fake-platform.ts'
import { entity, graph } from '#testing/library.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { submit, type SubmitInput } from './submit.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const HOUR = 60 * 60_000

/**
 * What the platform answers for one id: the content, or why it is gone.
 * Every answer that it is gone is explicit, as X's are.
 */
type Answer = 'ok' | 'deleted' | 'suspended'

/** Posts 1 and 2 are by account 7, post 3 by account 8. */
const AUTHOR: Record<string, string> = { '1': '7', '2': '7', '3': '8' }

function setup() {
  let clock = Date.parse('2026-11-01T00:00:00Z')
  const answers = new Map<string, Answer>()
  const fetch: FakeFetch = (req) => {
    const id = req.externalId
    const answer = answers.get(id) ?? 'ok'
    if (answer === 'ok')
      return AUTHOR[id]
        ? {
            text: `post ${id}`,
            graph: graph(
              [
                entity('root', 'fake.post', id, { text: `post ${id}` }),
                entity('author', 'fake.profile', AUTHOR[id], { name: 'A' }),
              ],
              ['root', 'authored_by', 'author'],
            ),
          }
        : { text: 'bio', graph: graph([entity('root', 'fake.profile', id)]) }
    throw new FakeFailure(status.FAILED_PRECONDITION, answer, {
      'source-state': answer,
      'source-state-explicit': '1',
    })
  }
  const c = testContext({
    platforms: [fakePlatform({ current: fetch })],
    handlers: captureHandlers,
    now: () => clock,
  })
  ctx = c
  c.queue.start()
  return {
    ctx: c,
    answers,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  }
}

async function capture(c: CaptureContext, input: SubmitInput) {
  const job = submit(c, { userId: adminId(c.db), ...input })
  await c.queue.drain()
  return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
}

/** Saves the profile of account 7, its posts 1 and 2, and post 3 by 8. */
async function library(c: CaptureContext) {
  const id = async (url: string) => (await capture(c, { url })).collectionId
  return {
    profile: await id('https://fake.test/u/7'),
    post1: await id('https://fake.test/p/1'),
    post2: await id('https://fake.test/p/2'),
    other: await id('https://fake.test/p/3'),
  }
}

const marked = (c: CaptureContext, id: string) =>
  c.db
    .select({ state: collections.sourceState, at: collections.sourceStateAt })
    .from(collections)
    .where(eq(collections.id, id))
    .get()!

const history = (c: CaptureContext, id: string) =>
  c.db
    .select({
      state: collectionStates.state,
      since: collectionStates.since,
      endedAt: collectionStates.endedAt,
    })
    .from(collectionStates)
    .where(eq(collectionStates.collectionId, id))
    .orderBy(asc(collectionStates.since))
    .all()

test("a post finding its author suspended marks the author's profile and other posts, not another author's", async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  advance(HOUR)
  answers.set('1', 'suspended')
  await capture(ctx, { refreshId: saved.post1 })
  const since = new Date(now())
  for (const id of [saved.post1, saved.post2, saved.profile])
    expect(marked(ctx, id)).toEqual({ state: 'suspended', at: since })
  expect(history(ctx, saved.profile)).toEqual([
    { state: 'suspended', since, endedAt: null },
  ])
  expect(marked(ctx, saved.other)).toEqual({ state: null, at: null })
})

test("a profile found suspended marks the account's posts; a post deleted on its own stays deleted", async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  answers.set('2', 'deleted')
  await capture(ctx, { refreshId: saved.post2 })
  const deleted = new Date(now())
  advance(HOUR)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  const since = new Date(now())
  expect(marked(ctx, saved.profile)).toEqual({ state: 'suspended', at: since })
  expect(marked(ctx, saved.post1)).toEqual({ state: 'suspended', at: since })
  expect(marked(ctx, saved.post2)).toEqual({ state: 'deleted', at: deleted })
  expect(marked(ctx, saved.other).state).toBeNull()
})

test('the account read again anywhere ends what its suspension marked, but not a post deleted on its own', async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  answers.set('2', 'deleted')
  await capture(ctx, { refreshId: saved.post2 })
  advance(HOUR)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  const since = new Date(now())
  advance(HOUR)
  // A post of the account reads normally: it is back.
  answers.delete('7')
  await capture(ctx, { refreshId: saved.post1 })
  const ended = new Date(now())
  for (const id of [saved.post1, saved.profile]) {
    expect(marked(ctx, id)).toEqual({ state: null, at: null })
    expect(history(ctx, id)).toEqual([
      { state: 'suspended', since, endedAt: ended },
    ])
  }
  expect(marked(ctx, saved.post2).state).toBe('deleted')
})

test("the account's profile read again ends its posts' suspension", async () => {
  const { ctx, answers, advance } = setup()
  const saved = await library(ctx)
  advance(HOUR)
  answers.set('1', 'suspended')
  answers.set('2', 'suspended')
  await capture(ctx, { refreshId: saved.post1 })
  expect(marked(ctx, saved.post2).state).toBe('suspended')
  advance(HOUR)
  await capture(ctx, { refreshId: saved.profile })
  for (const id of [saved.post1, saved.post2, saved.profile])
    expect(marked(ctx, id).state).toBeNull()
})

test('a post read normally shows its account exists: an account found gone is over too', async () => {
  const { ctx, answers, advance } = setup()
  const saved = await library(ctx)
  answers.set('7', 'deleted')
  await capture(ctx, { refreshId: saved.profile })
  expect(marked(ctx, saved.profile).state).toBe('deleted')
  // Posts have no state for an account gone: they keep their own.
  expect(marked(ctx, saved.post1).state).toBeNull()
  advance(HOUR)
  await capture(ctx, { refreshId: saved.post1 })
  expect(marked(ctx, saved.profile).state).toBeNull()
  expect(history(ctx, saved.profile)).toMatchObject([
    { state: 'deleted', endedAt: new Date(ctx.now!()) },
  ])
})
