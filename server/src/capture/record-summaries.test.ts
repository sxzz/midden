import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { openDatabase, type Database } from '#db/client.ts'
import { memberEvents, recordSummaries, updates } from '#db/schema.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { resolveOptions } from './options.ts'
import {
  forgetRecords,
  keepFinishedRecords,
  RUNNING_TTL,
} from './record-cache.ts'
import {
  detailKey,
  dropAllSummaries,
  dropOrphanSummaries,
  dropSummaries,
  storeSummary,
  SUMMARY_MAX_AGE,
} from './record-summaries.ts'
import { captureURL } from './records.ts'
import { retryRecordFailed } from './retries.ts'
import { refreshSummaries } from './summary-sweep.ts'
import {
  listRecords,
  startUpdate,
  updateDetail,
  updateRecord,
} from './updates.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

let ctx: AccountsContext | undefined
let other: Database | undefined
afterEach(async () => {
  keepFinishedRecords(false)
  vi.useRealTimers()
  await ctx?.queue.stop()
  ctx = undefined
  other?.$client.close()
  other = undefined
})

function setup(
  options: { run?: boolean; now?: () => number; file?: string } = {},
) {
  const broken = new Set<string>()
  const context = testContext({
    platforms: [
      fakePlatform(
        {
          current: (req) => {
            if (broken.has(req.externalId))
              throw new FakeFailure(status.PERMISSION_DENIED, 'no access')
            return { text: 'post', graph: postGraph(req.externalId, {}) }
          },
        },
        { current: () => ({ accounts: [], nextCursor: '' }) },
      ),
    ],
    handlers: captureHandlers,
    now: options.now,
    file: options.file,
  })
  ctx = context
  if (options.run !== false) context.queue.start()
  return { ctx: context, broken }
}

async function save(c: AccountsContext, id: number) {
  const job = captureURL(
    c,
    `https://fake.test/p/${id}`,
    adminId(c.db),
    undefined,
    resolveOptions({ count: 3 }),
  )
  await c.queue.drain()
  return job.collectionId
}

/** How many times the progress of updates was read while `run` ran. */
function countingMembers<T>(c: AccountsContext, run: () => T) {
  const client = c.db.$client
  const prepare = client.prepare.bind(client)
  let counted = 0
  client.prepare = ((text: string) => {
    const statement = prepare(text)
    if (!text.includes('SELECT * FROM update_progress WHERE')) return statement
    const all = statement.all.bind(statement)
    statement.all = ((...args: never[]) => {
      counted++
      return all(...args)
    }) as typeof statement.all
    return statement
  }) as typeof client.prepare
  const restore = () => {
    client.prepare = prepare
  }
  try {
    const result = run()
    // Promises are counted until they settle.
    if (result instanceof Promise) result.finally(restore).catch(() => {})
    else restore()
    return { result, counted: () => counted }
  } catch (error) {
    restore()
    throw error
  }
}

/** The statements prepared while `run` ran. */
function statements(c: AccountsContext, run: () => void): string[] {
  const client = c.db.$client
  const prepare = client.prepare.bind(client)
  const seen: string[] = []
  client.prepare = ((text: string) => {
    seen.push(text)
    return prepare(text)
  }) as typeof client.prepare
  try {
    run()
  } finally {
    client.prepare = prepare
  }
  return seen
}
const writes = (texts: string[]) =>
  texts.filter((text) => /^\s*(?:insert|update|delete|begin)\b/i.test(text))

/**
 * Call `around` about each of the connection's DEFERRED transactions (the
 * sweep's reads), with what to do before and after it.
 */
function aroundReads(
  c: AccountsContext,
  around: { before?: () => void; after?: () => void },
) {
  const begin = c.db.transaction.bind(c.db)
  const behaviors: string[] = []
  c.db.transaction = ((
    fn: Parameters<typeof begin>[0],
    config?: Parameters<typeof begin>[1],
  ) => {
    const behavior = config?.behavior ?? 'immediate'
    behaviors.push(behavior)
    if (behavior !== 'deferred') return begin(fn, config)
    around.before?.()
    try {
      return begin(fn, config)
    } finally {
      around.after?.()
    }
  }) as typeof c.db.transaction
  return behaviors
}

/** A running update: nothing runs it, so it stays in progress. */
function runningUpdate() {
  const { ctx } = setup({ run: false })
  const first = captureURL(ctx, 'https://fake.test/p/1', adminId(ctx.db))
  const second = captureURL(ctx, 'https://fake.test/p/2', adminId(ctx.db))
  return {
    ctx,
    id: startUpdate(
      ctx,
      {
        target: 'many',
        ids: [first.collectionId, second.collectionId],
      },
      { userId: adminId(ctx.db) },
    ),
  }
}

const poll = (c: AccountsContext) =>
  listRecords(c.db, undefined, undefined).items

describe('records in progress are kept for a short while', () => {
  test('polls within the TTL do not count the members again, after it they do', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { ctx, id } = runningUpdate()
    keepFinishedRecords()
    const first = countingMembers(ctx, () => poll(ctx))
    expect(first.counted()).toBe(1)
    expect(first.result[0]).toMatchObject({ id, done: false })
    vi.advanceTimersByTime(RUNNING_TTL - 100)
    const second = countingMembers(ctx, () => poll(ctx))
    expect(second.counted()).toBe(0)
    expect(second.result).toEqual(first.result)
    vi.advanceTimersByTime(200)
    expect(countingMembers(ctx, () => poll(ctx)).counted()).toBe(1)
  })

  test('its position moving is not a change, its state is', () => {
    const { ctx, id } = runningUpdate()
    keepFinishedRecords()
    poll(ctx)
    ctx.db.update(updates).set({ position: 1 }).where(eq(updates.id, id)).run()
    expect(countingMembers(ctx, () => poll(ctx)).counted()).toBe(0)
    ctx.db
      .update(updates)
      .set({ state: 'stopped' })
      .where(eq(updates.id, id))
      .run()
    const stopped = countingMembers(ctx, () => poll(ctx))
    expect(stopped.counted()).toBe(1)
    expect(stopped.result[0]).toMatchObject({ id, done: true })
  })

  test('a write announced to the threads makes the next poll count', () => {
    const { ctx } = runningUpdate()
    keepFinishedRecords()
    poll(ctx)
    expect(countingMembers(ctx, () => poll(ctx)).counted()).toBe(0)
    forgetRecords()
    expect(countingMembers(ctx, () => poll(ctx)).counted()).toBe(1)
  })

  test('requests that arrive together count a record once', async () => {
    const { ctx } = runningUpdate()
    keepFinishedRecords()
    const polls = countingMembers(ctx, () =>
      Promise.all([
        Promise.resolve().then(() => poll(ctx)),
        Promise.resolve().then(() => poll(ctx)),
        Promise.resolve().then(() => poll(ctx)),
      ]),
    )
    await polls.result
    expect(polls.counted()).toBe(1)
  })

  test('the detail takes the counts the list kept', () => {
    const { ctx, id } = runningUpdate()
    keepFinishedRecords()
    poll(ctx)
    const detail = countingMembers(ctx, () => updateDetail(ctx.db, id))
    expect(detail.counted()).toBe(0)
    expect(detail.result).toMatchObject({ id, done: false })
  })
})

describe('finished records are written down by the worker', () => {
  async function finished(now?: () => number, file?: string) {
    const { ctx, broken } = setup({ now, file })
    const ok = await save(ctx, 1)
    const bad = await save(ctx, 2)
    broken.add('2')
    const update = startUpdate(
      ctx,
      { target: 'many', ids: [ok, bad] },
      { userId: adminId(ctx.db) },
    )
    await ctx.queue.drain()
    return { ctx, broken, update }
  }

  test('reads of a finished update count nothing once it is written down', async () => {
    const { ctx, update } = await finished()
    expect(countingMembers(ctx, () => poll(ctx)).counted()).toBeGreaterThan(0)
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(
      ctx.db
        .select()
        .from(recordSummaries)
        .all()
        .map((row) => row.id),
    ).toContain(update)
    const read = countingMembers(ctx, () => poll(ctx))
    expect(read.counted()).toBe(0)
    expect(read.result[0]).toMatchObject({
      id: update,
      state: 'partial',
      retryable: 1,
      members: { complete: 1, failed: 1 },
    })
    expect(read.result[0]!.createdAt).toBeInstanceOf(Date)
    // Nothing changed: the next sweep writes nothing.
    expect(refreshSummaries(ctx)).toBe(0)
  })

  test('a retry drops it, and the record is counted again', async () => {
    const { ctx, broken, update } = await finished()
    refreshSummaries(ctx)
    broken.clear()
    expect(retryRecordFailed(ctx, update)).toBe(1)
    await ctx.queue.drain()
    expect(updateRecord(ctx.db, update)).toMatchObject({
      state: 'complete',
      retryable: 0,
    })
    // And written down again, as it stands now.
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(
      countingMembers(ctx, () => updateRecord(ctx.db, update)).counted(),
    ).toBe(0)
  })

  test('a change to its own row is seen at once; dropping them all', async () => {
    const { ctx, update } = await finished()
    refreshSummaries(ctx)
    ctx.db
      .update(updates)
      .set({ error: 'x' })
      .where(eq(updates.id, update))
      .run()
    expect(updateRecord(ctx.db, update)).toMatchObject({ error: 'x' })
    refreshSummaries(ctx)
    dropAllSummaries(ctx.db)
    expect(ctx.db.select().from(recordSummaries).all()).toEqual([])
  })

  test('one that is not done is not written down', () => {
    const { ctx } = runningUpdate()
    expect(refreshSummaries(ctx)).toBe(0)
    expect(ctx.db.select().from(recordSummaries).all()).toEqual([])
  })

  test('a summary is counted again once it is old', async () => {
    let now = Date.now()
    const { ctx, update } = await finished(() => now)
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(refreshSummaries(ctx)).toBe(0)
    now += SUMMARY_MAX_AGE + 1000
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(
      ctx.db
        .select()
        .from(recordSummaries)
        .where(eq(recordSummaries.id, update))
        .get()
        ?.computedAt.getTime(),
    ).toBe(now)
  })
  /** A finished update in a database file another connection opens too. */
  async function shared(now: () => number) {
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), 'midden-summaries-')),
      'db.sqlite',
    )
    const found = await finished(now, file)
    other = openDatabase(file, { migrate: false })
    return { ...found, other }
  }

  test('counting holds no write lock and settles progress once, before it', async () => {
    let now = Date.now()
    const { ctx, update, other } = await shared(() => now)
    // Something for settling to take up.
    ctx.db
      .insert(memberEvents)
      .values({ kind: 'u', ref: update })
      .onConflictDoNothing()
      .run()
    // The web process holds the write lock while each record is counted:
    // counting that wrote would wait for it, and fail.
    ctx.db.$client.exec('PRAGMA busy_timeout = 0')
    const behaviors = aroundReads(ctx, {
      before: () => other.$client.exec('BEGIN IMMEDIATE'),
      after: () => other.$client.exec('ROLLBACK'),
    })
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(ctx.db.select().from(memberEvents).all()).toEqual([])
    // Settling, then each record read and written down on its own.
    expect(behaviors[0]).toBe('immediate')
    expect(behaviors.filter((b) => b === 'immediate').length - 1).toBe(
      behaviors.filter((b) => b === 'deferred').length,
    )
    expect(
      countingMembers(ctx, () => updateRecord(ctx.db, update)).counted(),
    ).toBe(0)

    // Nothing due: no settling, no transaction, no write at all.
    behaviors.length = 0
    now += 1000
    const idle = statements(ctx, () => expect(refreshSummaries(ctx)).toBe(0))
    expect(behaviors).toEqual([])
    expect(writes(idle)).toEqual([])
  })

  test('a summary the web process dropped while it was counted is not written back', async () => {
    let now = Date.now()
    const { ctx, update, other } = await shared(() => now)
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    now += SUMMARY_MAX_AGE + 1000
    // A retry from the web, between the sweep's count and its write.
    let dropped = false
    aroundReads(ctx, {
      after: () => {
        if (dropped) return
        dropped = true
        dropSummaries(other, [update])
      },
    })
    refreshSummaries(ctx)
    expect(dropped).toBe(true)
    const summary = (id: string) =>
      ctx.db
        .select()
        .from(recordSummaries)
        .where(eq(recordSummaries.id, id))
        .get()
    expect(summary(update)).toBeUndefined()
    expect(summary(detailKey(update))).toBeUndefined()
    // The next sweep counts it again, from what is there now.
    expect(refreshSummaries(ctx)).toBeGreaterThanOrEqual(1)
    expect(summary(update)?.computedAt.getTime()).toBe(now)
    expect(summary(detailKey(update))?.computedAt.getTime()).toBe(now)
  })

  test('summaries of records that are gone are dropped; with none, nothing is written', async () => {
    const { ctx, update } = await finished()
    refreshSummaries(ctx)
    const ids = () =>
      ctx.db
        .select({ id: recordSummaries.id })
        .from(recordSummaries)
        .all()
        .map((row) => row.id)
    const kept = ids()
    const none = statements(ctx, () =>
      expect(dropOrphanSummaries(ctx.db)).toBe(0),
    )
    expect(writes(none)).toEqual([])
    const record = updateRecord(ctx.db, update)
    storeSummary(ctx.db, 'gone', 'stamp', record)
    storeSummary(ctx.db, detailKey('gone'), 'stamp', record)
    expect(dropOrphanSummaries(ctx.db)).toBe(2)
    expect(ids().toSorted()).toEqual(kept.toSorted())
    expect(
      ctx.db.all(sql`SELECT 1 FROM record_summaries WHERE id LIKE 'gone%'`),
    ).toEqual([])
  })
})
