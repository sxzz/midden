import { readdirSync, readFileSync } from 'node:fs'
import { asc, eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { newId } from '#db/id.ts'
import {
  accountStates,
  captures,
  collections,
  collectionStates,
  entities,
  jobs,
} from '#db/schema.ts'
import { shownStatesOf } from '#library/source-states.ts'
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
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** Run the `account_states_move` migration again. */
function migrate(c: CaptureContext) {
  const folder = new URL('../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) =>
    n.endsWith('_account_states_move'),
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

test('the account_states_move migration keeps account facts once per account, and on a post what names no account', async () => {
  let clock = Date.parse('2026-11-01T00:00:00Z')
  // Profile 9 and post 5 were never read: their captures failed.
  const fetch: FakeFetch = (req) => {
    const id = req.externalId
    if (id === '9' || id === '5')
      throw new FakeFailure(status.UNAVAILABLE, 'unavailable')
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
    profile9: await save('u/9'),
    post5: await save('p/5'),
  }
  expect(
    c.db.select().from(entities).where(eq(entities.externalId, '9')).all(),
  ).toEqual([])
  // As each collection kept its own before: post 1 found its author
  // suspended, the profile a day later; the account_suspensions backfill
  // copied it to post 2; post 3 was deleted on its own. Account 8 was
  // suspended once, then a first answer that it is gone waits. Profile 9
  // and post 5 (whose author no version names) were found suspended:
  // post 5 keeps it on itself, as nothing names its account.
  const t0 = new Date((clock += HOUR))
  const t1 = new Date((clock += HOUR))
  const t2 = new Date((clock += 24 * HOUR))
  const pendingId = newId()
  const row = (
    id: string,
    state: 'deleted' | 'suspended',
    since: Date,
    o: { ended?: Date; pending?: boolean; rowId?: string } = {},
  ) => {
    c.db
      .insert(collectionStates)
      .values({
        id: o.rowId ?? newId(),
        collectionId: id,
        state,
        since,
        confirmedAt: o.pending ? null : since,
        seenAt: since,
        endedAt: o.ended ?? null,
      })
      .run()
    if (!o.ended && !o.pending)
      c.db
        .update(collections)
        .set({ sourceState: state, sourceStateAt: since })
        .where(eq(collections.id, id))
        .run()
  }
  row(ids.post1, 'suspended', t1)
  row(ids.profile7, 'suspended', t2)
  row(ids.post2, 'suspended', t1)
  row(ids.post3, 'deleted', t1)
  row(ids.profile8, 'suspended', t0, { ended: t1 })
  row(ids.profile8, 'deleted', t2, { pending: true, rowId: pendingId })
  row(ids.profile9, 'suspended', t1)
  row(ids.post5, 'suspended', t1)
  c.queue.enqueue(c.db, 'source-check', pendingId, { delayMs: HOUR })

  const view = () => ({
    shown: Object.fromEntries(
      Object.entries(ids).map(([name, id]) => {
        const s = shownStatesOf(c.db, [id]).get(id)
        return [name, s ? [s.state, s.since?.toISOString()] : null]
      }),
    ),
    own: c.db
      .select({ id: collections.id, state: collections.sourceState })
      .from(collections)
      .orderBy(collections.id)
      .all()
      .filter((r) => r.state),
    postRows: c.db
      .select({
        id: collectionStates.collectionId,
        state: collectionStates.state,
      })
      .from(collectionStates)
      .orderBy(collectionStates.collectionId)
      .all(),
    accountRows: c.db
      .select({
        id: accountStates.id,
        account: entities.externalId,
        collectionId: accountStates.collectionId,
        state: accountStates.state,
        since: accountStates.since,
        confirmed: accountStates.confirmedAt,
        ended: accountStates.endedAt,
      })
      .from(accountStates)
      .innerJoin(entities, eq(entities.id, accountStates.entityId))
      .orderBy(asc(entities.externalId), asc(accountStates.since))
      .all()
      .map(({ id, confirmed, ...rest }) => ({
        ...rest,
        confirmed: !!confirmed,
        ...(id === pendingId ? { keptId: true } : {}),
      })),
  })
  migrate(c)
  const after = view()
  const at = (d: Date) => d.toISOString()
  expect(after).toEqual({
    shown: {
      profile7: ['suspended', at(t1)],
      post1: ['suspended', at(t1)],
      post2: ['suspended', at(t1)],
      post3: ['deleted', at(t1)],
      // A first answer that it is gone shows nothing yet.
      profile8: null,
      post4: null,
      profile9: ['suspended', at(t1)],
      post5: ['suspended', at(t1)],
    },
    own: [
      { id: ids.post3, state: 'deleted' },
      { id: ids.post5, state: 'suspended' },
    ].toSorted((a, b) => a.id.localeCompare(b.id)),
    postRows: [
      { id: ids.post3, state: 'deleted' },
      { id: ids.post5, state: 'suspended' },
    ].toSorted((a, b) => a.id.localeCompare(b.id)),
    accountRows: [
      {
        account: '7',
        collectionId: ids.profile7,
        state: 'suspended',
        since: t1,
        confirmed: true,
        ended: null,
      },
      {
        account: '8',
        collectionId: ids.profile8,
        state: 'suspended',
        since: t0,
        confirmed: true,
        ended: t1,
      },
      {
        account: '8',
        collectionId: ids.profile8,
        state: 'deleted',
        since: t2,
        confirmed: false,
        ended: null,
        keptId: true,
      },
      {
        account: '9',
        collectionId: ids.profile9,
        state: 'suspended',
        since: t1,
        confirmed: true,
        ended: null,
      },
    ],
  })
  // The waiting answer's re-check still finds it.
  expect(
    c.db.select().from(jobs).where(eq(jobs.ref, pendingId)).all(),
  ).toHaveLength(1)
  // Once is enough: a second run changes nothing.
  migrate(c)
  expect(view()).toEqual(after)
})
