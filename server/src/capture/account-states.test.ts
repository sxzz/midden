import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import {
  accountStates,
  captures,
  collections,
  collectionStates,
  entities,
} from '#db/schema.ts'
import { countCollections, listCollections } from '#library/list.ts'
import { shownStatesOf } from '#library/source-states.ts'
import { status } from '#platforms/rpc.ts'
import { compileQuery } from '#query/compile.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  type FakeFetch,
} from '#testing/fake-platform.ts'
import { entity, graph } from '#testing/library.ts'
import { adminPrincipal } from '#testing/principals.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { submit, type SubmitInput } from './submit.ts'
import { listRecords } from './updates.ts'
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

/**
 * Posts 1 and 2 are by account 7, post 3 by account 8, post 5 by account
 * 9 (named only once post 5 is read).
 */
const AUTHOR: Record<string, string> = {
  '1': '7',
  '2': '7',
  '3': '8',
  '5': '9',
}

function setup() {
  let clock = Date.parse('2026-11-01T00:00:00Z')
  const answers = new Map<string, Answer>()
  let fetches = 0
  const fetch: FakeFetch = (req) => {
    fetches++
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
    fetches: () => fetches,
  }
}

async function capture(c: CaptureContext, input: SubmitInput) {
  const job = submit(c, { userId: adminId(c.db), ...input })
  await c.queue.drain()
  return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
}

const id = async (c: CaptureContext, path: string) =>
  (await capture(c, { url: `https://fake.test/${path}` })).collectionId

/** Saves the profile of account 7, its posts 1 and 2, and post 3 by 8. */
async function library(c: CaptureContext) {
  return {
    profile: await id(c, 'u/7'),
    post1: await id(c, 'p/1'),
    post2: await id(c, 'p/2'),
    other: await id(c, 'p/3'),
  }
}

/** What each collection shows, by name. */
function shown(c: CaptureContext, ids: Record<string, string>) {
  const states = shownStatesOf(c.db, Object.values(ids))
  return Object.fromEntries(
    Object.entries(ids).map(([name, id]) => {
      const s = states.get(id)
      return [name, s ? [s.state, s.since?.getTime()] : null]
    }),
  )
}

test("a post finding its author suspended shows on the author's profile and posts, stored once for the account", async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  advance(HOUR)
  answers.set('1', 'suspended')
  await capture(ctx, { refreshId: saved.post1 })
  const since = now()
  expect(shown(ctx, saved)).toEqual({
    profile: ['suspended', since],
    post1: ['suspended', since],
    post2: ['suspended', since],
    other: null,
  })
  expect(ctx.db.select().from(accountStates).all()).toHaveLength(1)
  expect(ctx.db.select().from(collectionStates).all()).toEqual([])
  expect(
    ctx.db
      .select({ state: collections.sourceState })
      .from(collections)
      .all()
      .filter((row) => row.state),
  ).toEqual([])
})

test("an account's state holds without its profile saved", async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = {
    post1: await id(ctx, 'p/1'),
    post2: await id(ctx, 'p/2'),
  }
  advance(HOUR)
  answers.set('2', 'suspended')
  await capture(ctx, { refreshId: saved.post2 })
  expect(shown(ctx, saved)).toEqual({
    post1: ['suspended', now()],
    post2: ['suspended', now()],
  })
})

test('a profile found suspended shows on its posts; a post deleted on its own shows deleted', async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  answers.set('2', 'deleted')
  await capture(ctx, { refreshId: saved.post2 })
  const deleted = now()
  advance(HOUR)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  const since = now()
  expect(shown(ctx, saved)).toEqual({
    profile: ['suspended', since],
    post1: ['suspended', since],
    post2: ['deleted', deleted],
    other: null,
  })
})

test('the account read again anywhere ends its state, but not a post deleted on its own', async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  answers.set('2', 'deleted')
  await capture(ctx, { refreshId: saved.post2 })
  const deleted = now()
  advance(HOUR)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  const since = now()
  advance(HOUR)
  // A post of the account reads normally: it is back.
  answers.delete('7')
  await capture(ctx, { refreshId: saved.post1 })
  expect(shown(ctx, saved)).toEqual({
    profile: null,
    post1: null,
    post2: ['deleted', deleted],
    other: null,
  })
  expect(
    ctx.db
      .select({
        state: accountStates.state,
        since: accountStates.since,
        endedAt: accountStates.endedAt,
      })
      .from(accountStates)
      .all(),
  ).toEqual([
    { state: 'suspended', since: new Date(since), endedAt: new Date(now()) },
  ])
})

test("the account's profile read again ends its posts' suspension", async () => {
  const { ctx, answers, advance } = setup()
  const saved = await library(ctx)
  advance(HOUR)
  answers.set('1', 'suspended')
  answers.set('2', 'suspended')
  await capture(ctx, { refreshId: saved.post1 })
  advance(HOUR)
  await capture(ctx, { refreshId: saved.profile })
  expect(shown(ctx, saved)).toEqual({
    profile: null,
    post1: null,
    post2: null,
    other: null,
  })
})

test("an account found gone shows on its posts as their author's; a post read normally ends it", async () => {
  const { ctx, answers, advance, now } = setup()
  const saved = await library(ctx)
  answers.set('7', 'deleted')
  await capture(ctx, { refreshId: saved.profile })
  const since = now()
  expect(shown(ctx, saved)).toEqual({
    profile: ['deleted', since],
    post1: ['author_deleted', since],
    post2: ['author_deleted', since],
    other: null,
  })
  advance(HOUR)
  await capture(ctx, { refreshId: saved.post1 })
  expect(shown(ctx, saved)).toEqual({
    profile: null,
    post1: null,
    post2: null,
    other: null,
  })
})

test('the list and the query language select what each collection shows', async () => {
  const { ctx, answers, advance } = setup()
  const saved = await library(ctx)
  const post4 = await id(ctx, 'p/4')
  answers.set('2', 'deleted')
  await capture(ctx, { refreshId: saved.post2 })
  advance(HOUR)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  // Account 8 is gone; its post 3 shows it.
  answers.set('8', 'deleted')
  const profile8 = await id(ctx, 'u/8')
  const ids = (filter: Parameters<typeof listCollections>[1]) =>
    listCollections(ctx, filter)
      .items.map((item) => item.id)
      .toSorted()
  const queried = (q: string) => {
    const compiled = compileQuery(q, {
      db: ctx.db,
      types: ctx.platforms.types(),
      principal: adminPrincipal(ctx.db),
      kind: 'all',
      filter: {},
      scoped: true,
    })!
    return listCollections(
      ctx,
      compiled.filter,
      undefined,
      undefined,
      undefined,
      compiled.extra,
    )
      .items.map((item) => item.id)
      .toSorted()
  }
  const expectSelected = (state: string, wanted: string[]) => {
    expect(ids({ sourceState: state })).toEqual(wanted.toSorted())
    expect(queried(`state:${state}`)).toEqual(wanted.toSorted())
    expect(countCollections(ctx.db, { sourceState: state }).count).toBe(
      wanted.length,
    )
  }
  expectSelected('suspended', [saved.profile, saved.post1])
  expectSelected('deleted', [saved.post2])
  expectSelected('author_deleted', [saved.other])
  // Said in SQL rather than the filter's terms.
  expect(queried('state:suspended OR state:author_deleted')).toEqual(
    [saved.profile, saved.post1, saved.other].toSorted(),
  )
  expect(
    listCollections(ctx, { sourceState: 'author_deleted' }).items[0],
  ).toMatchObject({ id: saved.other, source_state: 'author_deleted' })
  // The gone profile has no version, so no row in the list; it shows it.
  expect(shown(ctx, { profile8 })).toMatchObject({
    profile8: ['deleted', expect.any(Number)],
  })
  expect(shown(ctx, { post4 })).toEqual({ post4: null })
})

test("a post's capture failing on its author's known suspension is no anomaly", async () => {
  const { ctx, answers, advance } = setup()
  const saved = await library(ctx)
  answers.set('7', 'suspended')
  await capture(ctx, { refreshId: saved.profile })
  advance(HOUR)
  answers.set('2', 'suspended')
  const failed = await capture(ctx, { refreshId: saved.post2, key: 'again' })
  expect(failed.state).toBe('failed')
  expect(
    listRecords(ctx.db, undefined, undefined).items.find(
      (r) => 'jobId' in r && r.jobId === failed.id,
    ),
  ).toMatchObject({ sourceState: 'suspended' })
})

/** The account rows, by the account's id on the platform. */
const accountRows = (c: CaptureContext) =>
  c.db
    .select({
      account: entities.externalId,
      state: accountStates.state,
      since: accountStates.since,
      endedAt: accountStates.endedAt,
    })
    .from(accountStates)
    .innerJoin(entities, eq(entities.id, accountStates.entityId))
    .all()

test('a post never read found suspended keeps it on itself, then moves it to its author once read', async () => {
  const { ctx, answers, advance, now } = setup()
  answers.set('5', 'suspended')
  const post5 = await id(ctx, 'p/5')
  const since = now()
  // Nothing names its author: the post shows it, from its own row.
  expect(shown(ctx, { post5 })).toEqual({ post5: ['suspended', since] })
  expect(accountRows(ctx)).toEqual([])
  expect(
    ctx.db
      .select({ state: collectionStates.state })
      .from(collectionStates)
      .all(),
  ).toEqual([{ state: 'suspended' }])
  // Read at last: its author is account 9, back. The state becomes the
  // account's history, and the post keeps no copy.
  advance(HOUR)
  answers.delete('5')
  await capture(ctx, { refreshId: post5 })
  expect(shown(ctx, { post5 })).toEqual({ post5: null })
  expect(accountRows(ctx)).toEqual([
    {
      account: '9',
      state: 'suspended',
      since: new Date(since),
      endedAt: new Date(now()),
    },
  ])
  expect(ctx.db.select().from(collectionStates).all()).toEqual([])
  expect(
    ctx.db
      .select({ state: collections.sourceState })
      .from(collections)
      .where(eq(collections.id, post5))
      .get(),
  ).toEqual({ state: null })
})

test('a suspension kept on a post answers automatic requests and records as an account’s does', async () => {
  const { ctx, answers, advance, fetches } = setup()
  answers.set('5', 'suspended')
  const post5 = await id(ctx, 'p/5')
  const before = fetches()
  const auto = (key: string) =>
    submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/5',
      automatic: true,
      refreshAfterSeconds: 60,
      key,
    })
  // Quoted again a moment later: the answer holds, nothing is fetched.
  advance(30_000)
  auto('a')
  await ctx.queue.drain()
  expect(fetches()).toBe(before)
  // Past the window it may be back: asked again, and the failure is known.
  advance(60_000)
  const again = auto('b')
  await ctx.queue.drain()
  expect(fetches()).toBe(before + 1)
  expect(
    listRecords(ctx.db, undefined, undefined).items.find(
      (r) => 'jobId' in r && r.jobId === again.id,
    ),
  ).toMatchObject({ sourceState: 'suspended' })
  expect(shown(ctx, { post5 })).toMatchObject({
    post5: ['suspended', expect.any(Number)],
  })
})
