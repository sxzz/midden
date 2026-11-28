// One-off: the video renditions (`assets.variants`, links only) of media
// saved before captures kept them, read from the raw responses those
// captures kept. Run by maintenance while the worker is idle; remove it
// (and its `settings` row) once it has finished on prod. See
// docs/architecture.md「平台媒体」.
import { sql } from 'drizzle-orm'
import { settings } from '#db/schema.ts'
import { sourceBody } from '#raw/responses.ts'
import { RawRateLimitError } from '#raw/store.ts'
import { readSetting } from '#settings.ts'
import { pace, type CaptureContext } from './context.ts'
import { mediaKey } from './media-key.ts'
import type { Platform } from '#platforms/platform.ts'
import type { VideoVariant } from '#platforms/protocol.ts'

/** Progress in `settings`: the last asset id looked at, and whether done. */
export const BACKFILL_KEY = 'video_variants_backfill'
interface Progress {
  after: string
  done?: true
}

// Assets are walked by id, WALK at a time (videos are about 2% of them on
// prod), for up to BUDGET a pass while the worker stays idle.
const WALK = 2000
const BUDGET = 20_000
// Raw responses read for one media at most: its own capture's, then the
// newest of other captures listing it. Each is one object from the raw
// bucket once moved there.
const RAW_READS = 4

const finished = new WeakSet<CaptureContext>()

type Found = { key: string; variants: VideoVariant[] }[]

/**
 * The renditions every raw response kept for this media lists, from the
 * first one that names it; `unreadable` when none did and a body could
 * not be read (left for later rather than written as having none).
 */
async function fromRaw(
  ctx: CaptureContext,
  platform: Platform,
  asset: { media_key: string; capture_id: string },
): Promise<{ found?: Found; unreadable: boolean }> {
  const responses = ctx.db.all<{ id: string; sha256: string }>(sql`
    SELECT r.id, r.sha256 FROM source_responses r
    WHERE r.capture_id IN (
      SELECT a.capture_id FROM assets a WHERE a.media_key = ${asset.media_key})
    ORDER BY r.capture_id = ${asset.capture_id} DESC, r.created_at DESC,
      r.position
    LIMIT ${RAW_READS}`)
  let unreadable = false
  for (const response of responses) {
    let body: Uint8Array
    try {
      body = await sourceBody(ctx.db, ctx.raw, response)
    } catch (error) {
      // The raw bucket asks to wait: the batch waits with it.
      if (error instanceof RawRateLimitError) throw error
      ctx.logger.warn(
        { err: error, response: response.id },
        'raw response unreadable for video variants',
      )
      unreadable = true
      continue
    }
    const found = platform.rawVariants!(body).map((media) => ({
      key: mediaKey(platform.description.adapterId, {
        immutableKey: media.immutableKey,
        url: '',
      }),
      variants: media.variants,
    }))
    if (found.some((media) => media.key === asset.media_key))
      return { found, unreadable }
  }
  return { unreadable }
}

/** The platform each capture's collection is on, by capture id. */
function platformOf(ctx: CaptureContext, captureId: string) {
  const id = ctx.db.get<{ platform: string }>(sql`
    SELECT co.platform FROM captures ca
    JOIN collections co ON co.id = ca.collection_id
    WHERE ca.id = ${captureId}`)?.platform
  return id
    ? ctx.platforms.all().find((p) => p.description.adapterId === id)
    : undefined
}

/**
 * One batch: the next WALK assets by id; each video among them whose
 * renditions are not known gets those a raw response lists, written to
 * every asset of the same media, or `[]` when none lists it. The cursor
 * moves in the same transaction. Returns the progress made.
 */
async function backfillBatch(ctx: CaptureContext, after: string, walk: number) {
  const rows = ctx.db.all<{
    id: string
    capture_id: string
    media_key: string
    due: number
  }>(sql`
    SELECT a.id, a.capture_id, a.media_key,
      a.kind = 'video' AND a.purpose = '' AND a.variants IS NULL AS due
    FROM assets a WHERE a.id > ${after} ORDER BY a.id LIMIT ${walk}`)
  const writes = new Map<string, VideoVariant[]>()
  // Videos looked up (one per media: others the same raw response lists
  // are written with it), found in a raw response, in none, or unreadable.
  const counts = { videos: 0, found: 0, none: 0, unreadable: 0 }
  for (const row of rows) {
    if (!row.due || writes.has(row.media_key)) continue
    const platform = platformOf(ctx, row.capture_id)
    if (!platform?.rawVariants) continue
    counts.videos++
    const { found, unreadable } = await fromRaw(ctx, platform, row)
    for (const media of found ?? [])
      if (!writes.get(media.key)?.length) writes.set(media.key, media.variants)
    if (found) counts.found++
    else if (unreadable) counts.unreadable++
    else {
      counts.none++
      writes.set(row.media_key, [])
    }
  }
  const next: Progress = rows.length
    ? { after: rows.at(-1)!.id }
    : { after, done: true }
  if (rows.length < walk) next.done = true
  ctx.db.transaction((tx) => {
    for (const [key, variants] of writes)
      tx.run(sql`UPDATE assets SET variants = ${JSON.stringify(variants)}
        WHERE media_key = ${key} AND variants IS NULL`)
    tx.insert(settings)
      .values({ key: BACKFILL_KEY, value: JSON.stringify(next) })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: JSON.stringify(next) },
      })
      .run()
  })
  return { next, assets: rows.length, ...counts }
}

/**
 * Fill in the renditions of videos saved before captures kept them, batch
 * after batch while the worker stays idle and the pass has time, from
 * where the last pass stopped; once done, nothing until it is removed.
 * Returns the batches written.
 */
export async function backfillVideoVariants(
  ctx: CaptureContext,
  idle: () => boolean = () => true,
  walk = WALK,
): Promise<number> {
  if (finished.has(ctx)) return 0
  const stored = readSetting(ctx.db, BACKFILL_KEY)
  let progress: Progress = stored ? JSON.parse(stored) : { after: '' }
  const total = { assets: 0, videos: 0, found: 0, none: 0, unreadable: 0 }
  const started = Date.now()
  let batches = 0
  while (
    !progress.done &&
    idle() &&
    !ctx.raw?.pausedFor() &&
    Date.now() - started < BUDGET
  ) {
    let batch: Awaited<ReturnType<typeof backfillBatch>>
    try {
      batch = await backfillBatch(ctx, progress.after, walk)
    } catch (error) {
      // Tried again from the same place next pass.
      if (error instanceof RawRateLimitError) break
      throw error
    }
    batches++
    progress = batch.next
    for (const name of Object.keys(total) as (keyof typeof total)[])
      total[name] += batch[name]
    // Batch after batch would keep the write lock from the web process.
    if (!progress.done) await pace(ctx)
  }
  if (batches)
    ctx.logger.info(
      { ...total, batches, after: progress.after, done: !!progress.done },
      'video variants backfill',
    )
  if (progress.done) finished.add(ctx)
  return batches
}
