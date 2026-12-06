// One-off: media that failed for an address the download now handles (see
// docs/architecture.md「缩略图」「平台媒体」): X banners whose bare address
// the CDN refuses, which now fall back to their sizes, and YouTube
// thumbnails whose address kept what followed the video id in a share
// link, now repaired when read. A YouTube thumbnail gets the repaired
// address and the keys a capture now gives it; then both are downloaded
// again in their capture, as a retry of its missing media does, and the
// capture settles in place (`settleRetriedMedia`). Run by maintenance
// while the worker is idle, until nothing is left to take up; remove it
// (and its `settings` row) once it has run on prod.
import { and, eq, inArray, or } from 'drizzle-orm'
import { assets, captures, collections, settings } from '#db/schema.ts'
import { RANK } from '#jobs/queue.ts'
import {
  EXTERNAL_PURPOSE,
  externalThumbnail,
  youtubeThumbnail,
} from '#platforms/x/external.ts'
import { readSetting } from '#settings.ts'
import { cacheKey, mediaKey } from './media-key.ts'
import type { CaptureContext } from './context.ts'

/** Set in `settings` once done. */
export const REPAIR_KEY = 'media_url_repair'

const finished = new WeakSet<CaptureContext>()

export interface RepairCounts {
  /** Banners downloaded again, to fall back to their sizes. */
  banners: number
  /** YouTube thumbnails given the repaired address and downloaded again. */
  thumbnails: number
  /** Captures downloading again. */
  captures: number
  /** Left as they are: in a capture that failed, with no version. */
  skipped: number
  /** Left for a later pass: their capture is downloading. */
  waiting: number
}

/**
 * Take up the failed banners and YouTube thumbnails, all in one write
 * transaction (on prod about 130 assets). Returns the counts, or nothing
 * once done.
 */
export function repairMediaUrls(ctx: CaptureContext): RepairCounts | undefined {
  if (finished.has(ctx)) return
  if (readSetting(ctx.db, REPAIR_KEY)) {
    finished.add(ctx)
    return
  }
  const fallbacks = new Map(
    ctx.platforms
      .all()
      .map((p) => [p.description.adapterId, p.mediaFallbacks] as const),
  )
  const counts: RepairCounts = {
    banners: 0,
    thumbnails: 0,
    captures: 0,
    skipped: 0,
    waiting: 0,
  }
  ctx.db.transaction((tx) => {
    const rows = tx
      .select({
        id: assets.id,
        captureId: assets.captureId,
        purpose: assets.purpose,
        sourceUrl: assets.sourceUrl,
        capture: captures.state,
        revisionId: captures.revisionId,
        adapterId: captures.adapterId,
        platform: collections.platform,
      })
      .from(assets)
      .innerJoin(captures, eq(captures.id, assets.captureId))
      .innerJoin(collections, eq(collections.id, captures.collectionId))
      .where(
        and(
          eq(assets.state, 'failed'),
          or(
            eq(assets.purpose, 'banner'),
            eq(assets.purpose, EXTERNAL_PURPOSE),
          ),
        ),
      )
      .all()
    const reopen = new Map<string, string[]>()
    for (const row of rows) {
      const banner = row.purpose === 'banner'
      const repaired = banner ? undefined : youtubeThumbnail(row.sourceUrl)
      if (
        banner
          ? !fallbacks.get(row.adapterId)?.(row.sourceUrl).length
          : repaired === row.sourceUrl
      )
        continue
      if (row.capture === 'downloading') {
        // Its failed media already failed in this round (a retry from the
        // record); taken up once it has settled.
        counts.waiting++
        continue
      }
      if (row.capture !== 'partial' || !row.revisionId) {
        counts.skipped++
        continue
      }
      if (repaired) {
        // The address and keys a capture of the post gives it now, so the
        // next one reuses what this download keeps.
        const resource = externalThumbnail(repaired)
        const key = mediaKey(row.platform, resource)
        tx.update(assets)
          .set({
            sourceUrl: repaired,
            mediaKey: key,
            cacheKey: cacheKey(row.platform, resource, key),
          })
          .where(eq(assets.id, row.id))
          .run()
        counts.thumbnails++
      } else counts.banners++
      reopen.set(row.captureId, [...(reopen.get(row.captureId) ?? []), row.id])
    }
    for (const [captureId, ids] of reopen) {
      tx.update(assets)
        .set({ state: 'pending', error: '' })
        .where(inArray(assets.id, ids))
        .run()
      tx.update(captures)
        .set({ state: 'downloading' })
        .where(eq(captures.id, captureId))
        .run()
      // Background work, after everything else; the download settles the
      // capture once its media have.
      for (const id of ids)
        ctx.queue.enqueue(tx, 'download', id, {
          updateId: null,
          rank: RANK.maintenance,
        })
      counts.captures++
    }
    if (!counts.waiting)
      tx.insert(settings)
        .values({ key: REPAIR_KEY, value: new Date().toISOString() })
        .onConflictDoNothing()
        .run()
  })
  if (!counts.waiting) finished.add(ctx)
  ctx.logger.info(counts, 'media url repair')
  return counts
}
