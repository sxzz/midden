import { and, eq } from 'drizzle-orm'
import { KeyedLock } from '#blob/locks.ts'
import { newId } from '#db/id.ts'
import {
  assets,
  blobs,
  captures,
  mediaGarbage,
  removedMedia,
} from '#db/schema.ts'
import { PermanentError, SnoozeError, type Job } from '#jobs/queue.ts'
import { finalizeSettled, validateExecution } from './lifecycle.ts'
import {
  fetchSource,
  RefusedError,
  type Fetched,
  type MediaSource,
} from './media-fetch.ts'
import { isRemoved } from './media-key.ts'
import { cachedBlob, reuseKey } from './media-reuse.ts'
import {
  acceptsMediaType,
  sniffMediaType,
  storedMediaType,
} from './media-type.ts'
import { failRestored, isRestoreOf, settleRestored } from './restored-media.ts'
import {
  fileLimit,
  markOversize,
  OversizeError,
  type KeptThumbnail,
} from './size-limit.ts'
import {
  downloadThumbnail,
  failThumbnail,
  keepLooseThumbnail,
} from './thumbnail.ts'
import { enqueueUpload } from './upload.ts'
import type { Transaction } from '#db/client.ts'
import type { CaptureContext } from './context.ts'

/**
 * How long one attempt at a download may take. A download is given up as
 * soon as it stalls (`STALL_MS`), so this only bounds a slow one that keeps
 * going: a gigabyte from Telegram takes minutes.
 */
export const DOWNLOAD_TIMEOUT = 30 * 60_000
const CACHE_WAIT = 2000
const assetLocks = new KeyedLock()
const cacheLocks = new KeyedLock()

type Asset = typeof assets.$inferSelect

function loadAsset(tx: Transaction, id: string) {
  return tx
    .select({ asset: assets, capture: captures })
    .from(assets)
    .innerJoin(captures, eq(captures.id, assets.captureId))
    .where(eq(assets.id, id))
    .get()
}

function attach(
  ctx: CaptureContext,
  tx: Transaction,
  asset: Asset,
  blobId: string,
  /** The address downloaded instead of `source_url`, recorded in its place. */
  kept?: string,
): void {
  const changed = tx
    .update(assets)
    .set({
      state: 'ready',
      blobId,
      error: '',
      ...(kept && { sourceUrl: kept }),
    })
    .where(and(eq(assets.id, asset.id), eq(assets.state, 'pending')))
    .run().changes
  if (changed) settleRestored(tx, asset, blobId)
  finalizeSettled(ctx, tx, asset.captureId)
}

/**
 * Reuse a blob another capture stored for the same rendition (immutable
 * key), when it was stored after this asset was listed (`fetch.ts` reuses
 * those stored before). Returns whether the asset is settled.
 */
function reuseMedia(ctx: CaptureContext, assetId: string): boolean {
  return ctx.db.transaction((tx) => {
    const row = loadAsset(tx, assetId)
    if (row?.asset.state !== 'pending') return true
    validateExecution(tx, row.capture)
    const cached = cachedBlob(tx, reuseKey(row.asset))
    if (!cached) return false
    attach(ctx, tx, row.asset, cached)
    return true
  })
}

async function waitFor(lock: KeyedLock, key: string): Promise<boolean> {
  const deadline = Date.now() + CACHE_WAIT
  while (lock.isHeld(key)) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
}

/**
 * Media the owner removed after this asset was listed (in this collection
 * or another one listing the same media), or that another download left
 * out as too large for this capture's limit too, settles as removed,
 * unfetched.
 */
function skipRemoved(ctx: CaptureContext, assetId: string): boolean {
  return ctx.db.transaction((tx) => {
    const row = loadAsset(tx, assetId)
    if (row?.asset.state !== 'pending') return true
    const limit = fileLimit(tx, row.asset.captureId)
    if (!isRemoved(tx, row.asset.mediaKey, limit)) return false
    tx.update(assets)
      .set({ state: 'removed' })
      .where(and(eq(assets.id, assetId), eq(assets.state, 'pending')))
      .run()
    finalizeSettled(ctx, tx, row.asset.captureId)
    return true
  })
}

/**
 * Download one asset into the media store, then its blob's thumbnail. The
 * asset is ready (and its capture may finish) before the thumbnail is
 * fetched, so a thumbnail that fails fails nothing else: the job is tried
 * again for the thumbnail alone, and `failDownload` records it as failed in
 * the end. A capture finding media stored before without a thumbnail also
 * queues this job, for the thumbnail.
 */
export async function runDownload(
  ctx: CaptureContext,
  job: Job,
): Promise<void> {
  if (assetLocks.isHeld(job.ref)) throw new SnoozeError(1000)
  await assetLocks.run(job.ref, async () => {
    const row = ctx.db.transaction((tx) => loadAsset(tx, job.ref))
    if (row?.asset.state === 'pending') {
      const key = reuseKey(row.asset)
      if (key) {
        // Identical renditions wait for the first download instead of
        // repeating it.
        if (!(await waitFor(cacheLocks, key))) throw new SnoozeError(1000)
        await cacheLocks.run(key, async () => {
          // Checked only now: the media may have been removed while waiting.
          if (skipRemoved(ctx, job.ref)) return
          if (!reuseMedia(ctx, job.ref)) await download(ctx, job)
        })
      } else if (!skipRemoved(ctx, job.ref)) await download(ctx, job)
    }
    await downloadThumbnail(ctx, job.ref, job.signal)
  })
}

async function download(ctx: CaptureContext, job: Job): Promise<void> {
  const row = ctx.db.transaction((tx) => {
    const found = loadAsset(tx, job.ref)
    if (found?.asset.state !== 'pending') return
    validateExecution(tx, found.capture)
    // A restore is asked for by hand, whatever the file's size.
    const limit = isRestoreOf(tx, found.asset)
      ? 0
      : fileLimit(tx, found.asset.captureId)
    return { ...found, limit }
  })
  if (!row) return
  const { asset, limit } = row
  const { signal } = job
  const from = sourceOf(row.capture)
  let fetched: Fetched & { url: string }
  try {
    fetched = await fetchRendition(
      ctx,
      [
        asset.sourceUrl,
        ...fallbacks(ctx, row.capture.adapterId, asset.sourceUrl),
      ],
      from,
      signal,
      asset.id,
      limit,
    )
  } catch (error) {
    if (!(error instanceof OversizeError)) throw error
    await leaveOut(ctx, job, asset, from, error.size, limit)
    return
  }
  const { incoming, url } = fetched
  try {
    if (incoming.size === 0) throw new PermanentError('媒体文件为空')
    // What the bytes say; a platform that hands the file out itself may
    // state a type they do not show (a video in a container we do not
    // sniff, any document).
    const mime = storedMediaType(sniffMediaType(incoming.head), fetched.stated)
    if (!acceptsMediaType(asset.kind, mime))
      throw new PermanentError('不支持的媒体格式')
    const { hash } = incoming
    await ctx.mediaLocks.run(hash, async () => {
      // Claim the key back from garbage collection before writing it.
      ctx.db.delete(mediaGarbage).where(eq(mediaGarbage.key, hash)).run()
      // The bucket holds these bytes already: nothing to write. Nothing is
      // awaited from this check on but the write, so the blob is still
      // there when the transaction below attaches it.
      const before = ctx.db
        .select({ remoteAt: blobs.remoteAt })
        .from(blobs)
        .where(eq(blobs.hash, hash))
        .get()
      const remote = before?.remoteAt
        ? true
        : (await incoming.keep(mime)).remote
      const at = new Date(ctx.now?.() ?? Date.now())
      ctx.db.transaction((tx) => {
        const current = loadAsset(tx, asset.id)
        if (current?.asset.state !== 'pending') {
          // Settled meanwhile (removed, say): the file stays only if shared.
          if (!tx.select().from(blobs).where(eq(blobs.hash, hash)).get())
            tx.insert(mediaGarbage)
              .values({ key: hash })
              .onConflictDoNothing()
              .run()
          return
        }
        validateExecution(tx, current.capture)
        const stored = tx
          .select({ id: blobs.id, remoteAt: blobs.remoteAt })
          .from(blobs)
          .where(eq(blobs.hash, hash))
          .get()
        let blobId = stored?.id
        if (!blobId) {
          blobId = newId()
          // Streamed into the bucket and confirmed there: recorded so from
          // the start, with no local copy and no upload to make.
          tx.insert(blobs)
            .values({
              id: blobId,
              hash,
              size: incoming.size,
              mime,
              remoteAt: remote ? at : null,
            })
            .run()
          if (!remote) enqueueUpload(ctx, tx, blobId)
        } else if (remote && !stored?.remoteAt) {
          // A local original from before: the bucket has it now, and the
          // upload job only deletes the local copy.
          tx.update(blobs)
            .set({ remoteAt: at })
            .where(eq(blobs.id, blobId))
            .run()
          enqueueUpload(ctx, tx, blobId)
        }
        attach(
          ctx,
          tx,
          current.asset,
          blobId,
          url === asset.sourceUrl ? undefined : url,
        )
      })
    })
  } finally {
    await incoming.discard()
  }
}

/**
 * Settle an asset whose file is larger than its capture's limit: removed,
 * marked as left out for its size, with its thumbnail fetched to show it
 * by. A thumbnail that fails for now is tried again with the job; the last
 * attempt goes without one rather than fail the media.
 */
async function leaveOut(
  ctx: CaptureContext,
  job: Job,
  asset: Asset,
  from: Omit<MediaSource, 'url'>,
  size: number | undefined,
  limit: number,
): Promise<void> {
  let thumbnail: KeptThumbnail | undefined
  if (asset.thumbnailUrl)
    try {
      thumbnail = await keepLooseThumbnail(
        ctx,
        { ...from, url: asset.thumbnailUrl },
        job.signal,
      )
    } catch (error) {
      if (job.attempt < job.maxAttempts) throw error
      ctx.logger.warn(
        { assetId: asset.id, err: error },
        'thumbnail download failed',
      )
    }
  ctx.db.transaction((tx) => {
    const current = loadAsset(tx, asset.id)
    const pending = current?.asset.state === 'pending'
    if (pending) {
      validateExecution(tx, current.capture)
      markOversize(tx, current.asset, size, thumbnail)
      tx.update(assets)
        .set({ state: 'removed', error: '' })
        .where(and(eq(assets.id, asset.id), eq(assets.state, 'pending')))
        .run()
      finalizeSettled(ctx, tx, asset.captureId)
    }
    // A thumbnail no mark took is garbage, unless something else uses it.
    if (
      thumbnail &&
      !tx
        .select({ key: removedMedia.mediaKey })
        .from(removedMedia)
        .where(eq(removedMedia.thumbnailKey, thumbnail.key))
        .get()
    )
      tx.insert(mediaGarbage)
        .values({ key: thumbnail.key })
        .onConflictDoNothing()
        .run()
  })
  ctx.logger.info(
    { assetId: asset.id, size, limit },
    'media left out for its size',
  )
}

/** Whose capture an asset is of, for where its files come from. */
const sourceOf = (capture: {
  adapterId: string
  connectionId: string | null
  userId: string | null
}): Omit<MediaSource, 'url'> => ({
  adapterId: capture.adapterId,
  connectionId: capture.connectionId,
  userId: capture.userId,
})

/** The platform's other addresses of a media file (`mediaFallbacks`). */
function fallbacks(ctx: CaptureContext, adapterId: string, url: string) {
  const platform = ctx.platforms
    .all()
    .find((p) => p.description.adapterId === adapterId)
  return platform?.mediaFallbacks?.(url) ?? []
}

/**
 * Fetch the first of these addresses the media server hands out: the next
 * is asked only when it refused the one before outright, and the last
 * refusal is the failure.
 */
async function fetchRendition(
  ctx: CaptureContext,
  urls: string[],
  from: Omit<MediaSource, 'url'>,
  signal: AbortSignal,
  assetId: string,
  maxBytes: number,
): Promise<Fetched & { url: string }> {
  for (const [index, url] of urls.entries()) {
    try {
      return {
        ...(await fetchSource(ctx, { ...from, url }, signal, maxBytes)),
        url,
      }
    } catch (error) {
      if (!(error instanceof RefusedError) || index === urls.length - 1)
        throw error
      ctx.logger.info(
        { assetId, err: error, next: urls[index + 1] },
        'media server refused a rendition; trying the next',
      )
    }
  }
  throw new PermanentError('媒体地址无效')
}

/**
 * A download failed for good: settle the asset as failed, or, when only its
 * thumbnail was left, record that as failed.
 */
export function failDownload(
  ctx: CaptureContext,
  assetId: string,
  message: string,
): void {
  ctx.db.transaction((tx) => {
    const row = loadAsset(tx, assetId)
    if (row?.asset.state === 'ready' && row.asset.thumbnailUrl)
      failThumbnail(tx, row.asset.blobId, message)
    if (row?.asset.state !== 'pending') return
    // A restore's download: removed again, saying why.
    if (failRestored(tx, row.asset, message)) return
    tx.update(assets)
      .set({ state: 'failed', error: message })
      .where(eq(assets.id, assetId))
      .run()
    finalizeSettled(ctx, tx, row.asset.captureId)
  })
}
