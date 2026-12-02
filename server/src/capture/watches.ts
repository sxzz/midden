import { and, asc, eq, lte, sql } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import {
  collections,
  folders,
  jobs,
  library,
  updates,
  watches,
} from '#db/schema.ts'
import { inJson } from '#db/sql.ts'
import { AppError, isAppError } from '#errors.ts'
import { checkOptions, type CaptureOptions } from './options.ts'
import {
  handles,
  startUpdate,
  updateRecords,
  type UpdateTargetInput,
} from './updates.ts'
import {
  checkInterval,
  checkTimeZone,
  fixedMs,
  nextSlot,
  type Interval,
} from './watch-schedule.ts'
import type { Executor } from '#db/client.ts'
import type { CaptureContext } from './context.ts'

/**
 * Scheduled updates: a saved profile or a folder updated on a schedule. A run is an
 * ordinary update with the watch's options, marked as the watch's, so it is
 * one capture record like any other and its jobs rank below manual work.
 *
 * Each watch runs at slots its interval apart (`watch-schedule.ts`), from an
 * offset of its own (from its id), so watches added together do not all
 * start at once. A run that takes longer than its interval skips the slots
 * that come meanwhile. A slot that passes while the worker is down runs once when
 * it is back, and the next slot is the next one after that moment: no run
 * per missed slot. A slot finding the watch's last run still going (or
 * paused) is skipped. At most `MAX_RUNS` watch runs go at a time; a due
 * watch beyond them waits, still due, for one to end.
 */

/** Watch runs going at once; others wait their turn. */
export const MAX_RUNS = 2

/**
 * What a user other than the admin may watch (docs/design/multi-user.md
 * §10.6, Q120): at most this many watches, each at least an hour apart.
 * The admin has neither limit (Q133).
 */
export const USER_WATCHES = 20
const USER_MIN_INTERVAL_MS = 60 * 60_000

/** Who acts on a watch: its user, or the admin, who manages anyone's (Q134). */
export interface WatchActor {
  userId: string
  admin: boolean
}

/** A user's interval, when the admin's limits do not apply. */
function checkUserInterval(every: Interval): void {
  const ms = fixedMs(every)
  if (ms !== undefined && ms < USER_MIN_INTERVAL_MS)
    throw new AppError('invalid_request', '间隔最短 1 小时')
}

/** A watch the actor may change: their own, or for the admin anyone's. */
function ownWatch(tx: Executor, id: string, actor: WatchActor): Watch {
  const watch = tx.select().from(watches).where(eq(watches.id, id)).get()
  if (!watch || (!actor.admin && watch.userId !== actor.userId))
    throw new AppError('not_found')
  return watch
}

type Watch = typeof watches.$inferSelect
export type WatchTarget = { target: 'collection' | 'folder'; id: string }

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

const clock = (ctx: CaptureContext) => ctx.now?.() ?? Date.now()

const inputOf = (watch: Watch): UpdateTargetInput =>
  watch.collectionId
    ? { target: 'collection', id: watch.collectionId }
    : { target: 'folder', id: watch.folderId! }

/** A watch's target must be a saved profile or one of its user's folders. */
function checkTarget(db: Executor, target: WatchTarget, userId: string): void {
  if (!UUID.test(target.id)) throw new AppError('not_found')
  if (target.target === 'folder') {
    const folder = db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.id, target.id), eq(folders.userId, userId)))
      .get()
    if (!folder) throw new AppError('not_found')
    return
  }
  const saved = db
    .select({ kind: collections.kind })
    .from(library)
    .innerJoin(collections, eq(collections.id, library.collectionId))
    .where(eq(library.collectionId, target.id))
    .get()
  if (!saved) throw new AppError('not_found')
  if (saved.kind !== 'profile')
    throw new AppError('unsupported', '只能定期更新账号或收藏夹')
}

const targetWhere = (target: WatchTarget) =>
  eq(
    target.target === 'folder' ? watches.folderId : watches.collectionId,
    target.id,
  )

/** A user's watch of a target: each user has their own (§10.6). */
const ownTarget = (target: WatchTarget, userId: string) =>
  and(targetWhere(target), eq(watches.userId, userId))

const everyOf = (watch: Watch): Interval => ({
  count: watch.everyCount,
  unit: watch.everyUnit,
})

/** When a watch runs next, after `now`. */
export const watchNextRun = (watch: Watch, now: number) =>
  nextSlot(
    {
      id: watch.id,
      every: everyOf(watch),
      timeZone: watch.timeZone,
      anchorAt: watch.anchorAt.getTime(),
    },
    now,
  )

const sameEvery = (watch: Watch, every: Interval, timeZone: string) =>
  watch.everyCount === every.count &&
  watch.everyUnit === every.unit &&
  watch.timeZone === timeZone

/**
 * The columns of a new interval: it counts from now, and starts from its
 * next slot rather than from one long past.
 */
function restarted(
  watch: Watch,
  every: Interval,
  timeZone: string,
  now: number,
) {
  const changed = {
    ...watch,
    everyCount: every.count,
    everyUnit: every.unit,
    timeZone,
    anchorAt: new Date(now),
  }
  return {
    everyCount: every.count,
    everyUnit: every.unit,
    timeZone,
    anchorAt: changed.anchorAt,
    nextRunAt: new Date(watchNextRun(changed, now)),
    error: '',
  }
}

/**
 * Watch a target, or change how its watch runs: one watch per user and
 * target. A new interval (or time zone) starts from its next slot.
 * `timeZone` is the owner's, for months and years; UTC when not given. A
 * user other than the admin keeps to `USER_WATCHES` and an hour apart.
 */
export function setWatch(
  ctx: CaptureContext,
  target: WatchTarget,
  input: {
    every: Interval
    options: CaptureOptions
    timeZone?: string
    /** Whose it is. */
    userId: string
    /** The admin's limits (none) rather than a user's. */
    admin: boolean
  },
): string {
  checkOptions(input.options)
  checkInterval(input.every)
  if (!input.admin) checkUserInterval(input.every)
  const now = clock(ctx)
  return ctx.db.transaction((tx) => {
    const { userId } = input
    checkTarget(tx, target, userId)
    const existing = tx
      .select()
      .from(watches)
      .where(ownTarget(target, userId))
      .get()
    if (!existing && !input.admin) {
      const count = tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(watches)
        .where(eq(watches.userId, userId))
        .get()!.n
      if (count >= USER_WATCHES)
        throw new AppError('invalid_request', `最多 ${USER_WATCHES} 个定期更新`)
    }
    const timeZone = input.timeZone
      ? checkTimeZone(input.timeZone)
      : (existing?.timeZone ?? 'UTC')
    if (existing) {
      tx.update(watches)
        .set({
          options: input.options,
          ...(sameEvery(existing, input.every, timeZone)
            ? {}
            : restarted(existing, input.every, timeZone, now)),
        })
        .where(eq(watches.id, existing.id))
        .run()
      return existing.id
    }
    const row: Watch = {
      id: newId(),
      userId,
      collectionId: target.target === 'collection' ? target.id : null,
      folderId: target.target === 'folder' ? target.id : null,
      everyCount: input.every.count,
      everyUnit: input.every.unit,
      timeZone,
      anchorAt: new Date(now),
      options: input.options,
      enabled: true,
      nextRunAt: new Date(0),
      error: '',
      createdAt: new Date(now),
    }
    row.nextRunAt = new Date(watchNextRun(row, now))
    tx.insert(watches).values(row).run()
    return row.id
  })
}

/**
 * Change a watch: its interval, options, or whether it runs. Its own user's,
 * or the admin's for anyone's (Q134), with the actor's limits.
 */
export function editWatch(
  ctx: CaptureContext,
  id: string,
  input: {
    every?: Interval
    timeZone?: string
    options?: CaptureOptions
    enabled?: boolean
  },
  actor: WatchActor,
): void {
  if (input.options) checkOptions(input.options)
  if (input.every) checkInterval(input.every)
  if (input.every && !actor.admin) checkUserInterval(input.every)
  const now = clock(ctx)
  ctx.db.transaction((tx) => {
    const watch = ownWatch(tx, id, actor)
    const every = input.every ?? everyOf(watch)
    const timeZone = input.timeZone
      ? checkTimeZone(input.timeZone)
      : watch.timeZone
    const changed = !sameEvery(watch, every, timeZone)
    // Turned on again: from the next slot, not from one long past.
    const resumed = input.enabled && !watch.enabled
    tx.update(watches)
      .set({
        ...(input.options ? { options: input.options } : {}),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(changed ? restarted(watch, every, timeZone, now) : {}),
        ...(resumed && !changed
          ? { nextRunAt: new Date(watchNextRun(watch, now)), error: '' }
          : {}),
      })
      .where(eq(watches.id, id))
      .run()
  })
}

/** Delete a watch: its own user's, or the admin's for anyone's (Q134). */
export function deleteWatch(db: Executor, id: string, actor: WatchActor): void {
  ownWatch(db, id, actor)
  db.delete(watches).where(eq(watches.id, id)).run()
}

/** Each watch's newest run, by watch id. */
function lastRuns(db: Executor, ids: string[]) {
  if (!ids.length) return new Map<string, typeof updates.$inferSelect>()
  const rows = db.all<{ id: string }>(sql`
    SELECT (SELECT u.id FROM ${updates} u WHERE u.watch_id = w.value
        ORDER BY u.created_at DESC, u.id DESC LIMIT 1) AS id
    FROM json_each(${JSON.stringify(ids)}) w`)
  const found = rows.flatMap((row) => (row.id ? [row.id] : []))
  return new Map(
    (found.length
      ? db.select().from(updates).where(inJson(updates.id, found)).all()
      : []
    ).map((row) => [row.watchId!, row]),
  )
}

/**
 * Watches whose newest run still goes: it is submitting items, is paused,
 * or has jobs left (captures, pages, lists, downloads, retries). A stopped
 * or failed run is over, whatever it left queued. Uploads to the bucket
 * (the `raw` and `upload` queues) are background storage work that may wait
 * for hours while the worker is busy; they never hold a run open, even the
 * ones queued before they stopped taking their update's id.
 */
function activeWatches(db: Executor): Set<string> {
  return new Set(
    db
      .all<{ id: string }>(
        sql`
      SELECT w.id FROM ${watches} w
      JOIN ${updates} u ON u.id = (SELECT id FROM ${updates}
        WHERE watch_id = w.id ORDER BY created_at DESC, id DESC LIMIT 1)
      WHERE u.state IN ('running', 'complete')
        AND (u.state = 'running' OR u.paused_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM ${jobs} j WHERE j.update_id = u.id
            AND j.queue NOT IN ('raw', 'upload')))`,
      )
      .map((row) => row.id),
  )
}

export interface WatchTick {
  /** Watches that started a run, with the update each started. */
  started: { watchId: string; updateId: string }[]
  /** Due while their last run still went: this slot is skipped. */
  skipped: string[]
  /** Due, waiting for another watch run to end. */
  waiting: string[]
  /** Due, but their target could not be updated (an empty folder, say). */
  failed: string[]
}

/**
 * Start the runs of watches that are due, once each however many slots
 * passed. The worker calls it every minute.
 */
export function runWatches(ctx: CaptureContext): WatchTick {
  const { db } = ctx
  const now = clock(ctx)
  const tick: WatchTick = { started: [], skipped: [], waiting: [], failed: [] }
  const due = db
    .select()
    .from(watches)
    .where(
      and(eq(watches.enabled, true), lte(watches.nextRunAt, new Date(now))),
    )
    .orderBy(asc(watches.nextRunAt), asc(watches.id))
    .all()
  if (!due.length) return tick
  const active = activeWatches(db)
  let running = active.size
  const advance = (watch: Watch, error = '') =>
    db
      .update(watches)
      .set({
        nextRunAt: new Date(watchNextRun(watch, now)),
        error,
      })
      .where(eq(watches.id, watch.id))
      .run()
  for (const watch of due) {
    if (active.has(watch.id)) {
      advance(watch, watch.error)
      tick.skipped.push(watch.id)
      ctx.logger.info(
        { watchId: watch.id },
        'watch slot skipped: its last run still goes',
      )
      continue
    }
    if (running >= MAX_RUNS) {
      tick.waiting.push(watch.id)
      continue
    }
    let updateId
    try {
      // Its user's: their account, their folder. A watch is always
      // someone's (it goes with them).
      updateId = startUpdate(ctx, inputOf(watch), {
        options: watch.options,
        watchId: watch.id,
        userId: watch.userId!,
      })
    } catch (error) {
      // What the owner would be told starting it by hand; the next slot
      // tries again.
      if (!isAppError(error)) throw error
      advance(watch, error.message)
      tick.failed.push(watch.id)
      ctx.logger.warn(
        { watchId: watch.id, err: error },
        'watch run not started',
      )
      continue
    }
    advance(watch)
    running++
    tick.started.push({ watchId: watch.id, updateId })
    ctx.logger.info({ watchId: watch.id, updateId }, 'watch run started')
  }
  return tick
}

export interface WatchView {
  id: string
  /** Whose it is. */
  userId: string | null
  target: 'collection' | 'folder'
  targetId: string
  /** The folder's name. */
  name: string
  /** The profile's username and link. */
  handle: string
  url: string
  every: Interval
  timeZone: string
  options: CaptureOptions
  enabled: boolean
  nextRunAt: Date
  error: string
  createdAt: Date
  lastRun?: {
    id: string
    state: string
    done: boolean
    paused: boolean
    stopped: boolean
    createdAt: Date
  }
}

/**
 * Watches, oldest first: one user's (`userId`), or everyone's (the admin's
 * view of the site); of one target or by id.
 */
export function listWatches(
  db: Executor,
  only: { target?: WatchTarget; id?: string; userId?: string } = {},
): WatchView[] {
  const rows = db
    .select({
      watch: watches,
      folder: folders.name,
      url: collections.url,
    })
    .from(watches)
    .leftJoin(folders, eq(folders.id, watches.folderId))
    .leftJoin(collections, eq(collections.id, watches.collectionId))
    .where(
      and(
        only.target ? targetWhere(only.target) : undefined,
        only.id ? eq(watches.id, only.id) : undefined,
        only.userId === undefined ? undefined : eq(watches.userId, only.userId),
      ),
    )
    .orderBy(asc(watches.createdAt), asc(watches.id))
    .all()
  const ids = rows.map((row) => row.watch.id)
  const runs = lastRuns(db, ids)
  const records = new Map(
    updateRecords(db, [...runs.values()]).map((r) => [r.id, r]),
  )
  const names = handles(
    db,
    rows.flatMap((row) =>
      row.watch.collectionId ? [row.watch.collectionId] : [],
    ),
  )
  return rows.map(({ watch, folder, url }) => {
    const run = runs.get(watch.id)
    const record = run && records.get(run.id)
    return {
      id: watch.id,
      userId: watch.userId,
      target: watch.collectionId ? 'collection' : 'folder',
      targetId: watch.collectionId ?? watch.folderId!,
      name: folder ?? '',
      handle: watch.collectionId ? (names.get(watch.collectionId) ?? '') : '',
      url: url ?? '',
      every: everyOf(watch),
      timeZone: watch.timeZone,
      options: watch.options,
      enabled: watch.enabled,
      nextRunAt: watch.nextRunAt,
      error: watch.error,
      createdAt: watch.createdAt,
      ...(run && record
        ? {
            lastRun: {
              id: run.id,
              state: record.state,
              done: record.done,
              paused: !!record.paused,
              stopped: !!record.stopped,
              createdAt: run.createdAt,
            },
          }
        : {}),
    }
  })
}
