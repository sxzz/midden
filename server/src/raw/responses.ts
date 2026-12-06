import { and, asc, eq, sql } from 'drizzle-orm'
import {
  rawGarbage,
  rawPackDirty,
  rawPacks,
  rawUploadFailures,
  sourceResponseBodies,
  sourceResponses,
} from '#db/schema.ts'
import type { Executor, Transaction } from '#db/client.ts'
import type { RawStore } from './store.ts'
import type { Buffer } from 'node:buffer'

export type SourceResponse = typeof sourceResponses.$inferSelect

/** A row whose body is still in the database. */
export const isLocal = sql`EXISTS (SELECT 1 FROM ${sourceResponseBodies} WHERE ${sourceResponseBodies.responseId} = ${sourceResponses.id})`

/**
 * A row whose body is an object of its own in the bucket, stored before
 * packs: neither here nor in a pack.
 */
export const isLegacy = sql`(${sourceResponses.packId} IS NULL AND NOT ${isLocal})`

/**
 * Delete the raw responses of these captures, with their bodies. What they
 * leave unused in the bucket goes later: the packs they were in are marked
 * for a look (`raw_pack_dirty`, see `collectRawPacks`), and the keys of
 * bodies stored on their own become garbage (see `collectRawGarbage`).
 * `pruned`: only the retention of unchanged captures deletes them, which
 * no one waits for; anything else (a collection removed) rewrites their
 * packs without them within the hour.
 */
export function deleteSourceResponses(
  tx: Transaction,
  captureIds: readonly string[],
  now: Date,
  options: { pruned?: boolean } = {},
): void {
  if (!captureIds.length) return
  const ids = JSON.stringify(captureIds)
  const ofCaptures = sql`${sourceResponses.captureId} IN (SELECT value FROM json_each(${ids}))`
  tx.run(sql`
    INSERT INTO ${rawGarbage} (key, since)
    SELECT DISTINCT ${sourceResponses.sha256}, ${now.getTime()}
    FROM ${sourceResponses}
    WHERE ${ofCaptures} AND ${isLegacy}
    ON CONFLICT (key) DO NOTHING`)
  markDirty(
    tx,
    sql`SELECT DISTINCT ${sourceResponses.packId} AS pack_id FROM ${sourceResponses}
      WHERE ${ofCaptures} AND ${sourceResponses.packId} IS NOT NULL`,
    !options.pruned,
    now,
  )
  tx.run(sql`DELETE FROM ${sourceResponses} WHERE ${ofCaptures}`)
}

/**
 * Mark packs (a query giving their ids as `pack_id`) as having lost
 * entries; `removed` once any loss was a removal, and since the first mark.
 */
export function markDirty(
  tx: Transaction,
  packIds: ReturnType<typeof sql>,
  removed: boolean,
  now: Date,
): void {
  tx.run(sql`
    INSERT INTO ${rawPackDirty} (pack_id, removed, since)
    SELECT ids.pack_id, ${removed ? 1 : 0}, ${now.getTime()}
    FROM (${packIds}) AS ids
    WHERE true
    ON CONFLICT (pack_id) DO UPDATE SET removed = max(removed, excluded.removed)`)
}

/**
 * A row whose bytes did not match its hash: it is never stored, so its
 * bytes stay as they are, and nothing retries it.
 */
export const notCorrupt = sql`NOT EXISTS (SELECT 1 FROM ${rawUploadFailures} WHERE ${rawUploadFailures.responseId} = ${sourceResponses.id} AND ${rawUploadFailures.retryAt} IS NULL)`

/** Where a raw response's body is kept. */
export type RawLocation = 'database' | 'pack' | 'bucket'

/** A raw response as listed: where its body is kept. */
export type ListedResponse = Omit<
  SourceResponse,
  'packId' | 'packOffset' | 'packLength'
> & { location: RawLocation }

/** The raw responses of a capture, in order, without their bodies. */
export function captureResponses(
  db: Executor,
  captureId: string,
): ListedResponse[] {
  return db
    .select({
      id: sourceResponses.id,
      captureId: sourceResponses.captureId,
      position: sourceResponses.position,
      contentType: sourceResponses.contentType,
      sourceUrl: sourceResponses.sourceUrl,
      sha256: sourceResponses.sha256,
      size: sourceResponses.size,
      createdAt: sourceResponses.createdAt,
      location: sql<RawLocation>`CASE WHEN ${isLocal} THEN 'database'
        WHEN ${sourceResponses.packId} IS NOT NULL THEN 'pack'
        ELSE 'bucket' END`,
    })
    .from(sourceResponses)
    .where(eq(sourceResponses.captureId, captureId))
    .orderBy(asc(sourceResponses.position))
    .all()
}

/**
 * A raw response's body, from the database or the raw bucket: a range of
 * its pack, or the object it was stored in on its own before packs.
 */
export function sourceBody(
  db: Executor,
  raw: RawStore | undefined,
  row: Pick<SourceResponse, 'id' | 'sha256'>,
  signal?: AbortSignal,
): Promise<Buffer> {
  const local = db
    .select({ body: sourceResponseBodies.body })
    .from(sourceResponseBodies)
    .where(eq(sourceResponseBodies.responseId, row.id))
    .get()
  if (local) return Promise.resolve(local.body)
  if (!raw)
    return Promise.reject(
      new Error(
        `raw response ${row.sha256} is in the raw bucket, but RAW_R2_BUCKET is not set`,
      ),
    )
  const packed = db
    .select({
      key: rawPacks.key,
      offset: sourceResponses.packOffset,
      length: sourceResponses.packLength,
    })
    .from(sourceResponses)
    .innerJoin(rawPacks, eq(rawPacks.id, sourceResponses.packId))
    .where(
      and(
        eq(sourceResponses.id, row.id),
        eq(sourceResponses.sha256, row.sha256),
      ),
    )
    .get()
  if (packed)
    return raw.getEntry(
      packed.key,
      { offset: packed.offset!, length: packed.length! },
      row.sha256,
      signal,
    )
  return raw.get(row.sha256, signal)
}
