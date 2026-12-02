import { eq } from 'drizzle-orm'
import { removedMedia, submissions } from '#db/schema.ts'
import { PermanentError } from '#jobs/queue.ts'
import { DEFAULT_OPTIONS, maxFileBytes, storedOptions } from './options.ts'
import type { Executor, Transaction } from '#db/client.ts'

// The file size limit of the capture options (`maxFileMb`; none unless a
// capture sets one). A media file
// larger than its capture's limit is not downloaded: the download job
// (`download.ts`) leaves a removal mark with the reason `size`, holding the
// file's size and its thumbnail, and the asset settles as `removed`, like
// media the owner removed, so everything that shows or counts removed
// media handles it. Restoring it (`library/media-restore.ts`) downloads it
// by hand, whatever its size; a later capture whose limit lets it in
// downloads it as well.

/**
 * The media server holds a file larger than the capture's limit. `size` is
 * what the server stated, absent when it only showed while downloading.
 */
export class OversizeError extends PermanentError {
  override name = 'OversizeError'
  readonly size: number | undefined
  constructor(size?: number) {
    super('文件超过大小上限')
    this.size = size
  }
}

/**
 * The largest file a capture's downloads may store, in bytes; 0 for no
 * limit. The most generous of the requests sharing the capture: one of
 * them asked for the file.
 */
export function fileLimit(db: Executor, captureId: string): number {
  const limits = db
    .select({ options: submissions.captureOptions })
    .from(submissions)
    .where(eq(submissions.captureId, captureId))
    .all()
    .map((row) => maxFileBytes(storedOptions(row.options)))
  if (!limits.length) return maxFileBytes(DEFAULT_OPTIONS)
  return limits.includes(0) ? 0 : Math.max(...limits)
}

export interface KeptThumbnail {
  key: string
  mime: string
  width: number
  height: number
  size: number
  remoteAt: Date | null
}

/**
 * Mark a media item as left out for its size, with the thumbnail fetched
 * for it. A mark already there (the owner's removal, a restore under way)
 * keeps its meaning and only takes what it lacks.
 */
export function markOversize(
  tx: Transaction,
  media: { mediaKey: string; kind: 'image' | 'video' | 'file' },
  size: number | undefined,
  thumbnail: KeptThumbnail | undefined,
): void {
  tx.insert(removedMedia)
    .values({
      mediaKey: media.mediaKey,
      kind: media.kind,
      reason: 'size',
      size: size ?? null,
      thumbnailKey: thumbnail?.key ?? null,
      thumbnailMime: thumbnail?.mime ?? null,
      thumbnailWidth: thumbnail?.width || null,
      thumbnailHeight: thumbnail?.height || null,
      thumbnailSize: thumbnail?.size ?? null,
      thumbnailRemoteAt: thumbnail?.remoteAt ?? null,
    })
    .onConflictDoNothing()
    .run()
}
