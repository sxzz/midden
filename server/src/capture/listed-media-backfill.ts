// One-off: the images (avatar, banner) of accounts saved from follow lists
// before those were downloaded, recorded as failed with LISTED_MEDIA. Each
// is now taken as a capture of the profile would keep it and downloaded,
// and its capture settles complete. Run by maintenance while the worker is
// idle; remove it (and its `settings` row) once it has finished on prod.
// See docs/architecture.md「关系网」.
import { and, eq, sql } from 'drizzle-orm'
import { assets, captures, revisions, settings } from '#db/schema.ts'
import { RANK } from '#jobs/queue.ts'
import { readSetting } from '#settings.ts'
import { pace, type CaptureContext } from './context.ts'
import { finalizeSettled } from './lifecycle.ts'
import { cacheKey, isRemoved, mediaKey } from './media-key.ts'
import { cachedBlob, reuseKey, thumbnailDue } from './media-reuse.ts'
import { LISTED_MEDIA } from './relation-store.ts'
import type { Transaction } from '#db/client.ts'
import type { Resource } from '#platforms/protocol.ts'
import type { Payload } from './payload.ts'

/** Progress in `settings`: the last asset id looked at, and whether done. */
export const BACKFILL_KEY = 'listed_media_backfill'
interface Progress {
  after: string
  done?: true
}

// Assets are walked by id, WALK at a time (on prod 38,325 of 827,000 are
// such images), for up to BUDGET a pass while the worker stays idle. A
// pass queues at most PASS_DOWNLOADS downloads: they keep the worker busy,
// and the next pass waits for it to be idle again, so for them to be done.
const WALK = 2000
const BUDGET = 20_000
const PASS_DOWNLOADS = 200

const finished = new WeakSet<CaptureContext>()

interface Counts {
  /** Captures whose images were taken up. */
  captures: number
  /** Images already stored under their key, ready at once. */
  reused: number
  /** Downloads queued (an image, or a stored one's thumbnail). */
  queued: number
  /** Images the owner removed: not fetched. */
  removed: number
}

/**
 * Take up one capture's listed images: each becomes the rendition a capture
 * of the profile would keep (`Relations.listedMedia`), ready at once when
 * stored before, else pending with a download queued as the worker's own
 * background work. The version the list made is no longer incomplete for
 * it, and the capture settles once they do (`settleRetriedMedia`).
 */
function takeUp(
  ctx: CaptureContext,
  tx: Transaction,
  captureId: string,
  counts: Counts,
): void {
  const capture = tx
    .select({
      state: captures.state,
      revisionId: captures.revisionId,
      platform: captures.adapterId,
    })
    .from(captures)
    .where(eq(captures.id, captureId))
    .get()
  // Being downloaded again already (a retry from the record), or not a
  // version the list made.
  if (capture?.state !== 'partial' || !capture.revisionId) return
  const listed = ctx.platforms
    .all()
    .find((p) => p.description.adapterId === capture.platform)
    ?.relations?.listedMedia
  const rows = tx
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.captureId, captureId),
        eq(assets.state, 'failed'),
        eq(assets.error, LISTED_MEDIA),
      ),
    )
    .all()
  if (!rows.length) return
  counts.captures++
  for (const row of rows) {
    const stored: Resource = {
      url: row.sourceUrl,
      kind: row.kind,
      immutableKey: '',
      altText: row.altText,
      sensitive: row.sensitive,
      purpose: row.purpose,
    }
    const resource = listed ? listed(stored) : stored
    const key = mediaKey(capture.platform, resource)
    const cache = cacheKey(capture.platform, resource, key)
    const removed = isRemoved(tx, key)
    const reused = removed
      ? undefined
      : cachedBlob(tx, reuseKey({ cacheKey: cache, mediaKey: key }))
    const thumbnailUrl = resource.thumbnailUrl || null
    tx.update(assets)
      .set({
        sourceUrl: resource.url,
        mediaKey: key,
        cacheKey: cache,
        thumbnailUrl,
        state: removed ? 'removed' : reused ? 'ready' : 'pending',
        blobId: reused ?? null,
        error: '',
      })
      .where(eq(assets.id, row.id))
      .run()
    if (removed) counts.removed++
    else if (reused) counts.reused++
    if (
      removed ||
      (reused && !thumbnailDue(tx, { blobId: reused, thumbnailUrl }))
    )
      continue
    ctx.queue.enqueue(tx, 'download', row.id, {
      updateId: null,
      rank: RANK.maintenance,
    })
    counts.queued++
  }
  // The list's version was incomplete only for its images; one whose data
  // said more (a warning) stays so.
  const own = tx
    .select({ id: revisions.id, payload: revisions.payload })
    .from(revisions)
    .where(eq(revisions.captureId, captureId))
    .get()
  const payload = own?.payload as Payload | undefined
  if (own && payload?.incomplete && !payload.warnings?.length) {
    const { incomplete: _, ...rest } = payload
    tx.update(revisions)
      .set({ payload: rest })
      .where(eq(revisions.id, own.id))
      .run()
  }
  tx.update(captures)
    .set({ state: 'downloading' })
    .where(eq(captures.id, captureId))
    .run()
  finalizeSettled(ctx, tx, captureId)
}

/**
 * One batch: the next `walk` assets by id; the captures of listed images
 * among them are taken up, until `room` downloads are queued. The cursor
 * moves past what was looked at, in the same transaction.
 */
function backfillBatch(
  ctx: CaptureContext,
  after: string,
  walk: number,
  room: number,
) {
  const counts: Counts = { captures: 0, reused: 0, queued: 0, removed: 0 }
  const next = ctx.db.transaction((tx) => {
    const rows = tx.all<{ id: string; capture_id: string; due: number }>(sql`
      SELECT a.id, a.capture_id,
        a.state = 'failed' AND a.error = ${LISTED_MEDIA} AS due
      FROM assets a WHERE a.id > ${after} ORDER BY a.id LIMIT ${walk}`)
    let last = after
    const seen = new Set<string>()
    for (const row of rows) {
      if (counts.queued >= room) break
      last = row.id
      if (!row.due || seen.has(row.capture_id)) continue
      seen.add(row.capture_id)
      takeUp(ctx, tx, row.capture_id, counts)
    }
    const progress: Progress =
      rows.length < walk && last === (rows.at(-1)?.id ?? after)
        ? { after: last, done: true }
        : { after: last }
    tx.insert(settings)
      .values({ key: BACKFILL_KEY, value: JSON.stringify(progress) })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: JSON.stringify(progress) },
      })
      .run()
    return progress
  })
  return { next, ...counts }
}

/**
 * Download the images of accounts saved from follow lists before they
 * were, batch after batch while the worker stays idle and the pass has
 * time and room, from where the last pass stopped; once done, nothing until
 * it is removed. Returns the batches written.
 */
export async function backfillListedMedia(
  ctx: CaptureContext,
  idle: () => boolean = () => true,
  options: { walk?: number; room?: number } = {},
): Promise<number> {
  if (finished.has(ctx)) return 0
  const walk = options.walk ?? WALK
  const room = options.room ?? PASS_DOWNLOADS
  const stored = readSetting(ctx.db, BACKFILL_KEY)
  let progress: Progress = stored ? JSON.parse(stored) : { after: '' }
  const total: Counts = { captures: 0, reused: 0, queued: 0, removed: 0 }
  const started = Date.now()
  let batches = 0
  while (
    !progress.done &&
    idle() &&
    total.queued < room &&
    Date.now() - started < BUDGET
  ) {
    const batch = backfillBatch(ctx, progress.after, walk, room - total.queued)
    batches++
    progress = batch.next
    for (const name of Object.keys(total) as (keyof Counts)[])
      total[name] += batch[name]
    // Batch after batch would keep the write lock from the web process.
    if (!progress.done) await pace(ctx)
  }
  if (batches)
    ctx.logger.info(
      { ...total, batches, after: progress.after, done: !!progress.done },
      'listed media backfill',
    )
  if (progress.done) finished.add(ctx)
  return batches
}
