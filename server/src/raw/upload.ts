import { and, eq, sql } from 'drizzle-orm'
import { isBusy, type Executor } from '#db/client.ts'
import {
  jobs,
  rawGarbage,
  rawPacks,
  rawUploadFailures,
  sourceResponseBodies,
  sourceResponses,
} from '#db/schema.ts'
import { RANK, RetryError, SnoozeError, type Job } from '#jobs/queue.ts'
import {
  compressBody,
  CorruptRawError,
  PACK_BYTES,
  PackBuilder,
} from './pack.ts'
import { isLegacy, markDirty } from './responses.ts'
import { packKey, RawRateLimitError, type RawStore } from './store.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Buffer } from 'node:buffer'

// Out of attempts after about seven hours; the bodies stay in the
// database meanwhile, and maintenance queues them again later.
export const RAW_ATTEMPTS = 12
const FIRST_RETRY = 30_000
const LONGEST_RETRY = 60 * 60_000
const BUSY_WAIT = 2000
// After a job gave up: an hour, doubling with each time, at most a day.
const GAVE_UP_RETRY = 60 * 60_000
const GAVE_UP_LONGEST_RETRY = 24 * 60 * 60_000
/**
 * Bodies waiting this many bytes (as fetched) make a pack without waiting
 * for the oldest to age: about `PACK_BYTES` once compressed, at the 4x API
 * responses compress by.
 */
const PACK_RAW_BYTES = 4 * PACK_BYTES
const BATCH = 100
// Uploads are background work of their own, whoever queues them: not part
// of the capture's update (a watch's run would stay open until they ran),
// and after what someone waits for.
const RAW_ORIGIN = { updateId: null, rank: RANK.maintenance }

/**
 * Which pack a body goes to: `keep` when its capture made a revision (kept
 * for good), `staging` otherwise (pruned after three days unless it stays
 * the newest), so that staging packs mostly die whole and go without a
 * rewrite. The job of each kind has the kind as its ref.
 */
export type PackKind = 'keep' | 'staging'
export const PACK_KINDS: readonly PackKind[] = ['keep', 'staging']

/**
 * The lock packing, rewriting and deleting packs share, in the media
 * locks: one of them at a time, so a pending pack seen under it is one
 * whose upload never finished, and rows point only to live packs.
 */
export const RAW_PACKS_LOCK = 'raw:packs'

const now = (ctx: CaptureContext) => ctx.now?.() ?? Date.now()

/**
 * Bodies here that are waiting to be packed, from `source_response_bodies`
 * (only rows still here are in it): of finished captures of this kind, but
 * for ones found corrupt and ones waiting after a job gave up.
 */
const waiting = (kind: PackKind, at: number) => sql`
  FROM ${sourceResponseBodies} b
  CROSS JOIN ${sourceResponses} sr ON sr.id = b.response_id
  CROSS JOIN captures c ON c.id = sr.capture_id
  WHERE c.state IN ('complete', 'partial')
    AND NOT EXISTS (SELECT 1 FROM ${rawUploadFailures} f
      WHERE f.response_id = sr.id AND (f.retry_at IS NULL OR f.retry_at > ${at}))
    AND ${kind === 'keep' ? sql`` : sql`NOT`} EXISTS (SELECT 1 FROM revisions r
      WHERE r.id = c.revision_id AND r.capture_id = c.id)`

/**
 * Whether a pack of this kind is due: the oldest body waiting has waited
 * `packAfterMs` (an hour), or enough wait to fill one.
 */
export function packDue(
  db: Executor,
  raw: RawStore,
  kind: PackKind,
  at: number,
): boolean {
  const row = db.get<{ oldest: number | null; bytes: number | null }>(
    sql`SELECT min(sr.created_at) AS oldest, sum(sr.size) AS bytes ${waiting(kind, at)}`,
  )
  if (row?.oldest == null) return false
  return (
    Number(row.oldest) <= at - raw.packAfterMs ||
    Number(row.bytes) >= PACK_RAW_BYTES
  )
}

/**
 * Queue the pack job of each kind that is due and not queued yet, from
 * maintenance every minute. Returns the jobs queued.
 */
export function queueRawPacks(ctx: CaptureContext): number {
  const raw = ctx.raw
  if (!raw) return 0
  const at = now(ctx)
  let queued = 0
  for (const kind of PACK_KINDS) {
    if (!packDue(ctx.db, raw, kind, at)) continue
    const job = ctx.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.type, 'raw-upload'), eq(jobs.ref, kind)))
      .get()
    if (job) continue
    ctx.queue.enqueue(ctx.db, 'raw-upload', kind, RAW_ORIGIN)
    queued++
  }
  return queued
}

/** Where a body is in the bucket; no pack id yet for the pack being made. */
interface Pointer {
  packId?: number
  offset: number
  length: number
}

/** A row with this body already in a pack: where it is. */
function packed(db: Executor, sha256: string): Pointer | undefined {
  const row = db
    .select({
      packId: sourceResponses.packId,
      offset: sourceResponses.packOffset,
      length: sourceResponses.packLength,
    })
    .from(sourceResponses)
    .innerJoin(rawPacks, eq(rawPacks.id, sourceResponses.packId))
    .where(and(eq(sourceResponses.sha256, sha256), eq(rawPacks.state, 'live')))
    .get()
  return row
    ? { packId: row.packId!, offset: row.offset!, length: row.length! }
    : undefined
}

/** An error with its causes: Drizzle keeps SQLite's error in `cause`. */
export function describe(error: unknown): string {
  const parts: string[] = []
  for (let e = error; e !== undefined && parts.length < 5;) {
    parts.push(e instanceof Error ? e.message : String(e))
    e = e instanceof Error ? e.cause : undefined
  }
  return parts.join(': ')
}

/**
 * A body that does not match its hash: recorded so that nothing tries it
 * again, and logged this once. Its bytes stay as they are.
 */
function markCorrupt(
  ctx: CaptureContext,
  row: { id: string; sha256: string },
  error: unknown,
): void {
  ctx.db
    .insert(rawUploadFailures)
    .values({ responseId: row.id, failures: 1, error: describe(error) })
    .onConflictDoUpdate({
      target: rawUploadFailures.responseId,
      set: { retryAt: null, error: describe(error) },
    })
    .run()
  ctx.logger.error(
    { responseId: row.id, sha256: row.sha256, err: error },
    'raw response does not match its hash; it stays in the database and is not retried',
  )
}

/**
 * Make one pack of this kind from the bodies waiting, oldest first, up to
 * `PACK_BYTES` compressed, and record their rows: uploaded and confirmed
 * first, then, in one transaction, the pack is live, the rows point to
 * it, and their body rows go. A body some pack already holds is not
 * uploaded again; its rows point there. Rows of a body stored on its own
 * before packs point to the new entry, and that object becomes garbage.
 * Returns the rows taken, 0 when nothing was waiting.
 */
async function packOnce(
  ctx: CaptureContext,
  raw: RawStore,
  kind: PackKind,
  signal: AbortSignal,
): Promise<number> {
  const at = now(ctx)
  const builder = new PackBuilder()
  const pointers = new Map<string, Pointer>()
  const taken: { id: string; sha256: string }[] = []
  let after = ''
  let full = false
  while (!full) {
    const batch = ctx.db.all<{
      id: string
      sha256: string
      size: number
      body: Buffer
    }>(
      sql`SELECT sr.id, sr.sha256, sr.size, b.body ${waiting(kind, at)}
        AND sr.id > ${after} ORDER BY sr.id LIMIT ${BATCH}`,
    )
    if (!batch.length) break
    for (const row of batch) {
      after = row.id
      if (!pointers.has(row.sha256)) {
        const there = packed(ctx.db, row.sha256)
        if (there) pointers.set(row.sha256, there)
        else {
          let frame: Buffer
          try {
            frame = compressBody(row.body, row.sha256)
          } catch (error) {
            if (!(error instanceof CorruptRawError)) throw error
            markCorrupt(ctx, row, error)
            continue
          }
          full =
            builder.entries.length > 0 &&
            builder.bytes + frame.length > PACK_BYTES
          if (full) break
          pointers.set(
            row.sha256,
            builder.add(row.sha256, frame, Number(row.size)),
          )
        }
      }
      taken.push({ id: row.id, sha256: row.sha256 })
    }
  }
  if (!taken.length) return 0
  let packId: number | undefined
  if (builder.entries.length) {
    const bytes = builder.finish()
    const key = packKey()
    // Recorded before the upload: a pack left pending is one that never
    // made it, and its object goes (`collectRawPacks`).
    packId = ctx.db
      .insert(rawPacks)
      .values({
        key,
        kind,
        state: 'pending',
        entries: builder.entries.length,
        entryBytes: builder.bytes,
        size: bytes.length,
        createdAt: new Date(at),
      })
      .returning({ id: rawPacks.id })
      .get().id
    await raw.putPack(key, bytes, { entries: builder.entries.length, signal })
  }
  const newPack = packId
  const done = new Date(now(ctx))
  const recorded = ctx.db.transaction((tx) => {
    if (newPack !== undefined)
      tx.update(rawPacks)
        .set({ state: 'live' })
        .where(eq(rawPacks.id, newPack))
        .run()
    const point = (pointer: Pointer) => ({
      packId: pointer.packId ?? newPack!,
      packOffset: pointer.offset,
      packLength: pointer.length,
    })
    let count = 0
    const lost = new Set<number>()
    for (const row of taken) {
      const pointer = point(pointers.get(row.sha256)!)
      const { changes } = tx
        .update(sourceResponses)
        .set(pointer)
        .where(
          and(
            eq(sourceResponses.id, row.id),
            eq(sourceResponses.sha256, row.sha256),
          ),
        )
        .run()
      if (!changes) {
        // Deleted meanwhile: its entry may have no row left.
        lost.add(pointer.packId)
        continue
      }
      tx.delete(sourceResponseBodies)
        .where(eq(sourceResponseBodies.responseId, row.id))
        .run()
      tx.delete(rawUploadFailures)
        .where(eq(rawUploadFailures.responseId, row.id))
        .run()
      count++
    }
    for (const entry of builder.entries) {
      const { changes } = tx
        .update(sourceResponses)
        .set(point(entry))
        .where(and(eq(sourceResponses.sha256, entry.sha256), isLegacy))
        .run()
      if (changes)
        tx.insert(rawGarbage)
          .values({ key: entry.sha256, since: done })
          .onConflictDoNothing()
          .run()
    }
    if (lost.size)
      markDirty(
        tx,
        sql`SELECT value AS pack_id FROM json_each(${JSON.stringify([...lost])})`,
        true,
        done,
      )
    return count
  })
  ctx.logger.info(
    {
      kind,
      rows: recorded,
      ...(newPack === undefined
        ? {}
        : { entries: builder.entries.length, bytes: builder.bytes }),
    },
    newPack === undefined
      ? 'raw responses already in packs recorded'
      : 'raw pack stored',
  )
  return taken.length
}

/**
 * The raw upload job of a kind (its ref): packs of the bodies waiting, as
 * long as one is due (`packDue`), one at a time under `RAW_PACKS_LOCK`.
 */
export async function runRawUpload(
  ctx: CaptureContext,
  job: Job,
): Promise<void> {
  const raw = ctx.raw
  if (!raw) return
  const kind = job.ref as PackKind
  if (!PACK_KINDS.includes(kind)) return
  // Waiting out the bucket's pause is no attempt.
  const paused = raw.pausedFor()
  if (paused) throw new SnoozeError(paused)
  try {
    await ctx.mediaLocks.run(RAW_PACKS_LOCK, async () => {
      while (packDue(ctx.db, raw, kind, now(ctx)))
        if (!(await packOnce(ctx, raw, kind, job.signal))) break
    })
  } catch (error) {
    if (job.signal.aborted) throw error
    if (error instanceof RawRateLimitError) {
      if (error.started)
        ctx.logger.warn(
          { afterMs: error.afterMs, err: error.cause },
          'raw bucket rate-limited; pausing raw uploads',
        )
      throw new SnoozeError(error.afterMs)
    }
    // The write lock stayed taken: waiting for it is no attempt.
    if (isBusy(error)) throw new SnoozeError(BUSY_WAIT)
    throw new RetryError(
      `raw pack upload failed: ${describe(error)}`,
      Math.min(FIRST_RETRY * 2 ** (job.attempt - 1), LONGEST_RETRY),
      { cause: error },
    )
  }
}

/**
 * The job ran out of attempts (or failed outright): the bodies it was to
 * pack stay here, and are left out of packs for a while that grows with
 * each time (one hour, then doubling, at most a day), so a long outage of
 * the bucket heals by itself.
 */
export function failRawUpload(
  ctx: CaptureContext,
  kind: string,
  error: unknown,
): void {
  if (!PACK_KINDS.includes(kind as PackKind)) return
  const at = now(ctx)
  const message = describe(error)
  ctx.db.transaction((tx) => {
    const rows = tx.all<{ id: string; failures: number | null }>(
      sql`SELECT sr.id, (SELECT failures FROM ${rawUploadFailures}
          WHERE response_id = sr.id) AS failures
        ${waiting(kind as PackKind, at)}`,
    )
    for (const row of rows) {
      const failures = Number(row.failures ?? 0) + 1
      const retryAt = new Date(
        at +
          Math.min(GAVE_UP_RETRY * 2 ** (failures - 1), GAVE_UP_LONGEST_RETRY),
      )
      tx.insert(rawUploadFailures)
        .values({ responseId: row.id, failures, retryAt, error: message })
        .onConflictDoUpdate({
          target: rawUploadFailures.responseId,
          set: { failures, retryAt, error: message },
        })
        .run()
    }
  })
  ctx.logger.error(
    { kind, err: error },
    'raw pack upload gave up; the bodies stay in the database until maintenance queues them again',
  )
}
