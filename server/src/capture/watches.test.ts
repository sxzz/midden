import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  collections,
  jobs,
  telegramDeliveries,
  updates,
  watches,
} from '#db/schema.ts'
import { deleteCollections } from '#library/delete.ts'
import { createFolder, deleteFolder } from '#library/folders.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, fakeProfile, postGraph } from '#testing/fake-platform.ts'
import { addUser } from '#testing/users.ts'
import { adminId, deleteUser, revokeUser } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { resolveOptions } from './options.ts'
import { captureURL } from './records.ts'
import { startUpdate } from './update-start.ts'
import { pauseUpdate, resumeUpdate, updateRecord } from './updates.ts'
import {
  deleteWatch,
  editWatch,
  listWatches,
  MAX_RUNS,
  runWatches,
  setWatch,
  watchNextRun,
} from './watches.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { FetchRequest } from '#platforms/protocol.ts'
import type { Interval } from './watch-schedule.ts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const SIX_HOURS = { count: 6, unit: 'hour' } as const
const DAILY = { count: 1, unit: 'day' } as const
const WEEKLY = { count: 1, unit: 'week' } as const
const START = Date.parse('2026-11-26T00:00:00Z')

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const listed = (id: number) => ({
  url: `https://fake.test/p/${id}`,
  refreshAfterSeconds: 0,
  updatedAt: '',
  publishedAt: '',
  mediaTypes: [],
  postType: 'post',
  prefetch: Buffer.alloc(0),
  listedAt: '',
  pinned: false,
})

/** Profiles list posts 1–6, three a page; the clock moves by hand. */
function setup(options: { run?: boolean } = {}) {
  const clock = { now: START }
  const requests: FetchRequest[] = []
  ctx = testContext({
    now: () => clock.now,
    platforms: [
      fakePlatform({
        current: (req) => {
          requests.push(req)
          if (req.kind === 'post')
            return { text: 'post', graph: postGraph(req.externalId, {}) }
          const start = Number(req.pageCursor || 0)
          const posts = [1, 2, 3, 4, 5, 6]
          return {
            ...fakeProfile(req.externalId, {
              username: `u${req.externalId}`,
            }),
            providerId: req.providerId,
            relatedTargets: posts.slice(start, start + 3).map(listed),
            nextPageCursor: start + 3 < posts.length ? String(start + 3) : '',
          }
        },
      }),
    ],
    handlers: captureHandlers,
  })
  if (options.run !== false) ctx.queue.start()
  return { ctx, clock, requests }
}

async function save(c: AccountsContext, url: string) {
  const job = captureURL(
    c,
    url,
    adminId(c.db),
    undefined,
    resolveOptions({ posts: 'none' }),
  )
  await c.queue.drain()
  return job.collectionId
}

/** Run every job, moving the clock past the delayed ones (snoozes). */
async function settle(c: AccountsContext, clock: { now: number }) {
  for (let i = 0; i < 100; i++) {
    await c.queue.drain()
    if (!c.db.select().from(jobs).all().length) return
    clock.now += 10_000
  }
  throw new Error('jobs left')
}

const watchRow = (c: AccountsContext, id: string) =>
  c.db.select().from(watches).where(eq(watches.id, id)).get()!

const watchRuns = (c: AccountsContext) =>
  c.db.select().from(updates).where(eq(updates.origin, 'watch')).all()

describe('watches (scheduled updates)', () => {
  test('a profile or a folder; one watch per target', async () => {
    const { ctx } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    const post = await save(ctx, 'https://fake.test/p/9')
    const folder = createFolder(ctx.db, adminId(ctx.db), {
      name: '猫',
      filter: '',
    })
    const options = resolveOptions({})
    const id = setWatch(
      ctx,
      { target: 'collection', id: profile },
      { userId: adminId(ctx.db), admin: true, every: DAILY, options },
    )
    expect(watchRow(ctx, id).nextRunAt.getTime()).toBe(
      watchNextRun(watchRow(ctx, id), START),
    )
    expect(() =>
      setWatch(
        ctx!,
        { target: 'collection', id: post },
        { userId: adminId(ctx!.db), admin: true, every: DAILY, options },
      ),
    ).toThrow('只能定期更新账号或收藏夹')
    setWatch(
      ctx,
      { target: 'folder', id: folder.id },
      { userId: adminId(ctx.db), admin: true, every: WEEKLY, options },
    )
    // Watching again edits the same watch, from the new interval's slot.
    expect(
      setWatch(
        ctx,
        { target: 'collection', id: profile },
        {
          userId: adminId(ctx.db),
          admin: true,
          every: SIX_HOURS,
          options: resolveOptions({ relations: true }),
        },
      ),
    ).toBe(id)
    expect(watchRow(ctx, id)).toMatchObject({
      everyCount: 6,
      everyUnit: 'hour',
      options: { relations: true },
      nextRunAt: new Date(watchNextRun(watchRow(ctx, id), START)),
    })
    expect(
      listWatches(ctx.db).map((w) => [w.target, w.name || w.handle]),
    ).toEqual([
      ['collection', 'u100'],
      ['folder', '猫'],
    ])
  })

  test('a due watch runs as an ordinary update with its own options, and tells nobody', async () => {
    const { ctx, clock, requests } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    // Saved long before: a run leaves what was captured just now. (Captures
    // are stamped by the wall clock, not this test's.)
    ctx.db.$client
      .prepare('UPDATE captures SET created_at = ?')
      .run(START - DAY)
    const id = setWatch(
      ctx,
      { target: 'collection', id: profile },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: DAILY,
        options: resolveOptions({ count: 3, capture_references: false }),
      },
    )
    // Not due yet.
    expect(runWatches(ctx).started).toEqual([])
    clock.now = watchRow(ctx, id).nextRunAt.getTime()
    requests.length = 0
    const tick = runWatches(ctx)
    expect(tick.started).toHaveLength(1)
    const run = tick.started[0]!.updateId
    const ranAt = clock.now
    expect(
      ctx.db.select().from(updates).where(eq(updates.id, run)).get(),
    ).toMatchObject({
      origin: 'watch',
      watchId: id,
      target: 'collection',
      targetId: profile,
      options: { posts: 'latest', count: 3, captureReferences: false },
    })
    // Its jobs rank as a watch's.
    expect(
      ctx.db
        .select({ priority: jobs.priority })
        .from(jobs)
        .where(eq(jobs.updateId, run))
        .all(),
    ).toEqual([{ priority: 2 }])
    await settle(ctx, clock)
    expect(updateRecord(ctx.db, run)).toMatchObject({
      done: true,
      state: 'complete',
      update: { watch: true, profiles: 1 },
    })
    // The first page of three, as the options say.
    expect(
      requests.filter((r) => r.kind === 'post').map((r) => r.externalId),
    ).toEqual(['1', '2', '3'])
    expect(ctx.db.select().from(telegramDeliveries).all()).toEqual([])
    expect(listWatches(ctx.db)[0]).toMatchObject({
      nextRunAt: new Date(ranAt + DAY),
      lastRun: { id: run, state: 'complete', done: true },
    })
  })

  test('a slot whose last run still goes is skipped', async () => {
    const { ctx, clock } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    const id = setWatch(
      ctx,
      { target: 'collection', id: profile },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: SIX_HOURS,
        options: resolveOptions({}),
      },
    )
    clock.now = watchRow(ctx, id).nextRunAt.getTime()
    const [first] = runWatches(ctx).started
    pauseUpdate(ctx, first!.updateId)

    clock.now += 6 * HOUR
    expect(runWatches(ctx)).toMatchObject({ started: [], skipped: [id] })
    expect(watchRuns(ctx)).toHaveLength(1)
    expect(watchRow(ctx, id).nextRunAt.getTime()).toBe(clock.now + 6 * HOUR)

    // Over, the next slot runs again.
    resumeUpdate(ctx, first!.updateId)
    await settle(ctx, clock)
    clock.now += 6 * HOUR
    expect(runWatches(ctx).started).toHaveLength(1)
    expect(watchRuns(ctx)).toHaveLength(2)
  })

  test('after downtime a watch runs once, not once per missed slot', async () => {
    const { ctx, clock } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    const id = setWatch(
      ctx,
      { target: 'collection', id: profile },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: SIX_HOURS,
        options: resolveOptions({}),
      },
    )
    // Ten days down: forty slots passed.
    clock.now = watchRow(ctx, id).nextRunAt.getTime() + 10 * 24 * HOUR + 1234
    expect(runWatches(ctx).started).toHaveLength(1)
    await settle(ctx, clock)
    expect(runWatches(ctx).started).toEqual([])
    expect(watchRuns(ctx)).toHaveLength(1)
    const next = watchRow(ctx, id).nextRunAt.getTime()
    expect(next).toBe(watchNextRun(watchRow(ctx, id), clock.now))
    expect(next - clock.now).toBeLessThanOrEqual(6 * HOUR)
  })

  test(`at most ${MAX_RUNS} watch runs go at once; the others wait, still due`, async () => {
    const { ctx, clock } = setup()
    const ids = []
    for (let i = 0; i < MAX_RUNS + 1; i++) {
      const profile = await save(ctx, `https://fake.test/u/${100 + i}`)
      ids.push(
        setWatch(
          ctx,
          { target: 'collection', id: profile },
          {
            userId: adminId(ctx.db),
            admin: true,
            every: DAILY,
            options: resolveOptions({}),
          },
        ),
      )
    }
    await ctx.queue.stop()
    clock.now += DAY
    const tick = runWatches(ctx)
    expect(tick.started).toHaveLength(MAX_RUNS)
    expect(tick.waiting).toHaveLength(1)
    const [waiting] = tick.waiting
    expect(watchRow(ctx, waiting!).nextRunAt.getTime()).toBeLessThanOrEqual(
      clock.now,
    )
    expect(runWatches(ctx).waiting).toEqual([waiting])
  })

  test('the waiting watch starts once a run ends', async () => {
    const { ctx, clock } = setup()
    const ids = []
    for (let i = 0; i < MAX_RUNS + 1; i++) {
      const profile = await save(ctx, `https://fake.test/u/${100 + i}`)
      ids.push(
        setWatch(
          ctx,
          { target: 'collection', id: profile },
          {
            userId: adminId(ctx.db),
            admin: true,
            every: DAILY,
            options: resolveOptions({}),
          },
        ),
      )
    }
    clock.now += DAY
    const { waiting } = runWatches(ctx)
    await settle(ctx, clock)
    clock.now += 60_000
    expect(runWatches(ctx).started.map((s) => s.watchId)).toEqual(waiting)
  })

  test("uploads a finished run left queued neither hold it open nor take a run's place", async () => {
    const { ctx, clock } = setup()
    const ids = []
    for (let i = 0; i < MAX_RUNS + 1; i++) {
      const profile = await save(ctx, `https://fake.test/u/${100 + i}`)
      ids.push(
        setWatch(
          ctx,
          { target: 'collection', id: profile },
          {
            userId: adminId(ctx.db),
            admin: true,
            every: SIX_HOURS,
            options: resolveOptions({}),
          },
        ),
      )
    }
    clock.now += 6 * HOUR
    const first = runWatches(ctx).started
    await settle(ctx, clock)
    // Uploads the bucket has not taken yet, still with their run's id as
    // ones queued before they stopped taking it have.
    await ctx.queue.stop()
    for (const { updateId } of first) {
      ctx.queue.enqueue(ctx.db, 'raw-upload', `raw-${updateId}`, { updateId })
      ctx.queue.enqueue(ctx.db, 'upload', `blob-${updateId}`, { updateId })
    }

    // Neither skipped nor counted: the watch left waiting last time starts
    // first, and one of the others beside it.
    clock.now += 6 * HOUR
    const tick = runWatches(ctx)
    expect(tick.skipped).toEqual([])
    expect(tick.started).toHaveLength(MAX_RUNS)
    expect(tick.waiting).toHaveLength(1)
    expect(ids).toContain(tick.waiting[0])
  })

  test('a slot that cannot start says why, and the next one tries again', async () => {
    const { ctx, clock } = setup()
    const folder = createFolder(ctx.db, adminId(ctx.db), {
      name: '空',
      filter: 'q=nothing',
    })
    const id = setWatch(
      ctx,
      { target: 'folder', id: folder.id },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: DAILY,
        options: resolveOptions({}),
      },
    )
    clock.now = watchRow(ctx, id).nextRunAt.getTime()
    expect(runWatches(ctx).failed).toEqual([id])
    expect(watchRow(ctx, id)).toMatchObject({
      error: '收藏夹是空的',
      nextRunAt: new Date(clock.now + DAY),
    })
  })

  test('turned off it does not run; turned on it starts from its next slot', async () => {
    const { ctx, clock } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    const id = setWatch(
      ctx,
      { target: 'collection', id: profile },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: DAILY,
        options: resolveOptions({}),
      },
    )
    editWatch(
      ctx,
      id,
      { enabled: false },
      { userId: adminId(ctx.db), admin: true },
    )
    clock.now += 3 * DAY
    expect(runWatches(ctx).started).toEqual([])
    editWatch(
      ctx,
      id,
      { enabled: true },
      { userId: adminId(ctx.db), admin: true },
    )
    expect(watchRow(ctx, id).nextRunAt.getTime()).toBe(
      watchNextRun(watchRow(ctx, id), clock.now),
    )
    expect(runWatches(ctx).started).toEqual([])
  })

  test('removing the profile or the folder removes its watch', async () => {
    const { ctx, clock } = setup()
    const profile = await save(ctx, 'https://fake.test/u/100')
    const folder = createFolder(ctx.db, adminId(ctx.db), {
      name: '猫',
      filter: '',
    })
    const onProfile = setWatch(
      ctx,
      { target: 'collection', id: profile },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: DAILY,
        options: resolveOptions({}),
      },
    )
    setWatch(
      ctx,
      { target: 'folder', id: folder.id },
      {
        userId: adminId(ctx.db),
        admin: true,
        every: DAILY,
        options: resolveOptions({}),
      },
    )
    clock.now = watchRow(ctx, onProfile).nextRunAt.getTime()
    const run = runWatches(ctx).started.find((s) => s.watchId === onProfile)
    await ctx.queue.drain()

    deleteCollections(ctx.db, [profile])
    expect(listWatches(ctx.db).map((w) => w.target)).toEqual(['folder'])
    // Its runs stay, still marked as a watch's.
    expect(
      ctx.db.select().from(updates).where(eq(updates.id, run!.updateId)).get(),
    ).toMatchObject({ origin: 'watch', watchId: null })
    deleteFolder(ctx.db, adminId(ctx.db), folder.id)
    expect(listWatches(ctx.db)).toEqual([])
    expect(ctx.db.select().from(collections).all().length).toBeGreaterThan(0)
  })
})

describe('each user’s watches (docs/design/multi-user.md §10.6)', () => {
  test('a user has at most 20, an hour apart at least; the admin neither limit; each may watch the same account', async () => {
    const { ctx } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    const profile = await save(ctx, 'https://fake.test/u/100')
    const target = { target: 'collection', id: profile } as const
    const options = resolveOptions({})
    const as = (userId: string, every: Interval) =>
      setWatch(ctx, target, {
        every,
        options,
        userId,
        admin: userId === admin,
      })
    const minutes = { count: 30, unit: 'minute' } as const
    expect(() => as(friend, minutes)).toThrow('间隔最短 1 小时')
    const theirs = as(friend, { count: 1, unit: 'hour' })
    const mine = as(admin, minutes)
    expect(theirs).not.toBe(mine)
    // Changing theirs keeps to their limit; the admin's own does not.
    expect(() =>
      editWatch(
        ctx,
        theirs,
        { every: minutes },
        { userId: friend, admin: false },
      ),
    ).toThrow('间隔最短 1 小时')
    editWatch(
      ctx,
      mine,
      { every: { count: 5, unit: 'minute' } },
      {
        userId: admin,
        admin: true,
      },
    )
    // Twenty in all, then no more for them; changing one still works.
    for (let i = 0; i < 19; i++) {
      const folder = createFolder(ctx.db, friend, { name: `f${i}`, filter: '' })
      setWatch(
        ctx,
        { target: 'folder', id: folder.id },
        { every: DAILY, options, userId: friend, admin: false },
      )
    }
    const last = createFolder(ctx.db, friend, { name: 'last', filter: '' })
    expect(() =>
      setWatch(
        ctx,
        { target: 'folder', id: last.id },
        { every: DAILY, options, userId: friend, admin: false },
      ),
    ).toThrow('最多 20 个定期更新')
    expect(as(friend, DAILY)).toBe(theirs)
    for (let i = 0; i < 25; i++) {
      const folder = createFolder(ctx.db, admin, { name: `a${i}`, filter: '' })
      setWatch(
        ctx,
        { target: 'folder', id: folder.id },
        { every: DAILY, options, userId: admin, admin: true },
      )
    }
    expect(listWatches(ctx.db, { userId: admin })).toHaveLength(26)
    // Another's watch is none to them; the admin changes or removes anyone's.
    expect(() =>
      editWatch(
        ctx,
        mine,
        { enabled: false },
        { userId: friend, admin: false },
      ),
    ).toThrow('内容不存在或已删除')
    expect(() =>
      deleteWatch(ctx.db, mine, { userId: friend, admin: false }),
    ).toThrow('内容不存在或已删除')
    editWatch(ctx, theirs, { enabled: false }, { userId: admin, admin: true })
    expect(watchRow(ctx, theirs).enabled).toBe(false)
    deleteWatch(ctx.db, theirs, { userId: admin, admin: true })
    expect(listWatches(ctx.db, { id: theirs })).toEqual([])
  })

  test('a run leaves what anyone captured in the last 10 minutes or is capturing; not what failed; an update by hand leaves nothing', async () => {
    const { ctx, clock } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    const ids: Record<string, string> = {}
    for (const id of ['100', '101', '102', '103'])
      ids[id] = await save(ctx, `https://fake.test/u/${id}`)
    // Saved long before (captures are stamped by the wall clock).
    ctx.db.$client
      .prepare('UPDATE captures SET created_at = ?')
      .run(START - DAY)
    const folder = createFolder(ctx.db, friend, {
      name: 'accounts',
      query: '',
    })
    const id = setWatch(
      ctx,
      { target: 'folder', id: folder.id },
      {
        every: DAILY,
        options: resolveOptions({ posts: 'none' }),
        userId: friend,
        admin: false,
      },
    )
    clock.now = watchRow(ctx, id).nextRunAt.getTime()
    const latest = (collection: string) =>
      ctx.db.$client
        .prepare(
          `SELECT id FROM captures WHERE collection_id = ?
            ORDER BY created_at DESC LIMIT 1`,
        )
        .get(collection)!.id as string
    const stamp = (collection: string, at: number, state: string) =>
      ctx.db.$client
        .prepare('UPDATE captures SET created_at = ?, state = ? WHERE id = ?')
        .run(at, state, latest(collection))
    // 101: the admin captured it five minutes ago. 102: that capture
    // failed. 103: someone has been capturing it for half an hour.
    stamp(ids['101']!, clock.now - 5 * 60_000, 'complete')
    stamp(ids['102']!, clock.now - 5 * 60_000, 'failed')
    stamp(ids['103']!, clock.now - 30 * 60_000, 'queued')
    const run = runWatches(ctx).started[0]!.updateId
    await ctx.queue.drain()
    const skipped = ctx.db.$client
      .prepare(
        'SELECT collection_id AS id, reason FROM update_skips WHERE update_id = ?',
      )
      .all(run)
    expect(
      Object.fromEntries(skipped.map((s) => [s.id as string, s.reason])),
    ).toEqual({ [ids['101']!]: 'recent', [ids['103']!]: 'recent' })
    expect(updateRecord(ctx.db, run).update.skipped).toBe(2)
    // By hand, nothing is left out.
    const manual = startUpdate(
      ctx,
      { target: 'folder', id: folder.id },
      { userId: friend, options: resolveOptions({ posts: 'none' }) },
    )
    await ctx.queue.drain()
    expect(updateRecord(ctx.db, manual).update.skipped).toBe(0)
    expect(admin).not.toBe(friend)
  })

  test('a revoked user’s watches stop running; a deleted user’s go', async () => {
    const { ctx, clock } = setup()
    const friend = addUser(ctx.db)
    const other = addUser(ctx.db, '另一位')
    const profile = await save(ctx, 'https://fake.test/u/100')
    const watch = (userId: string) =>
      setWatch(
        ctx,
        { target: 'collection', id: profile },
        { every: DAILY, options: resolveOptions({}), userId, admin: false },
      )
    const theirs = watch(friend)
    const others = watch(other)
    revokeUser(ctx.db, friend)
    expect(watchRow(ctx, theirs).enabled).toBe(false)
    clock.now += 2 * DAY
    expect(runWatches(ctx).started.map((s) => s.watchId)).toEqual([others])
    deleteUser(ctx.db, other)
    expect(listWatches(ctx.db)).toHaveLength(1)
  })
})
