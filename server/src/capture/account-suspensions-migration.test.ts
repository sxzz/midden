import { readdirSync, readFileSync } from 'node:fs'
import { asc, eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { newId } from '#db/id.ts'
import { captures, collections, collectionStates } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, type FakeFetch } from '#testing/fake-platform.ts'
import { entity, graph } from '#testing/library.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** Run the `account_suspensions` migration again. */
function migrate(c: CaptureContext) {
  const folder = new URL('../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) =>
    n.endsWith('_account_suspensions'),
  )
  for (const statement of readFileSync(
    new URL(`${name}/migration.sql`, folder),
    'utf8',
  ).split('--> statement-breakpoint'))
    c.db.$client.exec(statement)
}

const HOUR = 60 * 60_000
/** Posts 1–3 are by account 7, post 4 by account 8. */
const AUTHOR: Record<string, string> = {
  '1': '7',
  '2': '7',
  '3': '7',
  '4': '8',
}

test('the account_suspensions migration gives an account’s suspension to its profile and posts, unless it was read since', async () => {
  let clock = Date.parse('2026-11-01T00:00:00Z')
  const fetch: FakeFetch = (req) => {
    const id = req.externalId
    return AUTHOR[id]
      ? {
          text: `post ${id}`,
          graph: graph(
            [
              entity('root', 'fake.post', id),
              entity('author', 'fake.profile', AUTHOR[id]),
            ],
            ['root', 'authored_by', 'author'],
          ),
        }
      : { text: 'bio', graph: graph([entity('root', 'fake.profile', id)]) }
  }
  const c = (ctx = testContext({
    platforms: [fakePlatform({ current: fetch })],
    handlers: captureHandlers,
    now: () => clock,
  }))
  c.queue.start()
  const save = async (path: string) => {
    const job = submit(c, {
      userId: adminId(c.db),
      url: `https://fake.test/${path}`,
    })
    await c.queue.drain()
    return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
      .collectionId
  }
  const ids = {
    profile7: await save('u/7'),
    post1: await save('p/1'),
    post2: await save('p/2'),
    post3: await save('p/3'),
    profile8: await save('u/8'),
    post4: await save('p/4'),
  }
  // As each collection kept its own: post 1 found its author suspended,
  // the profile was found so a day later, post 3 was deleted on its own.
  const t1 = new Date((clock += HOUR))
  const t2 = new Date(clock + 24 * HOUR)
  const mark = (id: string, state: 'deleted' | 'suspended', since: Date) => {
    c.db
      .insert(collectionStates)
      .values({
        id: newId(),
        collectionId: id,
        state,
        since,
        confirmedAt: since,
        seenAt: since,
      })
      .run()
    c.db
      .update(collections)
      .set({ sourceState: state, sourceStateAt: since })
      .where(eq(collections.id, id))
      .run()
  }
  mark(ids.post1, 'suspended', t1)
  mark(ids.profile7, 'suspended', t2)
  mark(ids.post3, 'deleted', t1)
  // Account 8's post was found suspended, but its profile read normally
  // afterwards: the account is back, and the migration leaves it be.
  mark(ids.post4, 'suspended', t1)
  clock += 2 * HOUR
  c.db
    .update(collections)
    .set({ observedAt: new Date(clock) })
    .where(eq(collections.id, ids.profile8))
    .run()

  const view = () =>
    Object.fromEntries(
      Object.entries(ids).map(([name, id]) => [
        name,
        {
          ...c.db
            .select({
              state: collections.sourceState,
              at: collections.sourceStateAt,
            })
            .from(collections)
            .where(eq(collections.id, id))
            .get(),
          rows: c.db
            .select({
              state: collectionStates.state,
              since: collectionStates.since,
              confirmed: collectionStates.confirmedAt,
              ended: collectionStates.endedAt,
            })
            .from(collectionStates)
            .where(eq(collectionStates.collectionId, id))
            .orderBy(asc(collectionStates.since))
            .all()
            .map((row) => [
              row.state,
              row.since.toISOString(),
              !!row.confirmed,
              !!row.ended,
            ]),
        },
      ]),
    )
  migrate(c)
  const suspended = {
    state: 'suspended',
    at: t1,
    rows: [['suspended', t1.toISOString(), true, false]],
  }
  const after = view()
  expect(after).toEqual({
    profile7: suspended,
    post1: suspended,
    post2: suspended,
    post3: {
      state: 'deleted',
      at: t1,
      rows: [['deleted', t1.toISOString(), true, false]],
    },
    profile8: { state: null, at: null, rows: [] },
    post4: {
      state: 'suspended',
      at: t1,
      rows: [['suspended', t1.toISOString(), true, false]],
    },
  })
  // Once is enough: a second run changes nothing.
  migrate(c)
  expect(view()).toEqual(after)
})
