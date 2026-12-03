import { and, eq, isNull, ne, or } from 'drizzle-orm'
import { assets, removedMedia } from '#db/schema.ts'
import { canonicalJson, sha256Hex } from './json.ts'
import type { Executor } from '#db/client.ts'

// Instagram's immutable key ends in the rendition picked (type, size and
// bitrate) after the media id; a later capture may pick another one.
const INSTAGRAM_RENDITION = /^(instagram:media:.+)(?::[^:]*){3}$/

/** The platform's identity of the media, without the rendition picked. */
function identity(immutableKey: string): string {
  return INSTAGRAM_RENDITION.exec(immutableKey)?.[1] ?? immutableKey
}

/**
 * What names one media item across captures and collections (a repost or a
 * quote lists the same one): the platform's media identity, or the address
 * where the platform gave none. Never empty.
 */
export function mediaKey(
  platform: string,
  resource: { immutableKey: string; url: string },
): string {
  return resource.immutableKey
    ? sha256Hex(canonicalJson([platform, identity(resource.immutableKey)]))
    : `url:${resource.url}`
}

/**
 * What `assets.cache_key` holds: the rendition's own key (the sha256 of the
 * platform and the whole immutable key), which reuse of a stored blob is
 * looked up by. NULL where it is the media key, so the same hash is not
 * stored twice; '' where there is no immutable key, which is never reused.
 */
export function cacheKey(
  platform: string,
  resource: { immutableKey: string },
  key: string,
): string | null {
  if (!resource.immutableKey) return ''
  const own = sha256Hex(canonicalJson([platform, resource.immutableKey]))
  return own === key ? null : own
}

/**
 * Whether this media is not to be fetched: the owner removed it, or a
 * download left it out for its size (`size-limit.ts`). Not while a restore
 * redownloads it, and again once that fails. With `limit` (a capture's file
 * size limit in bytes, 0 for none), media left out for its size is fetched
 * after all when that limit lets its known size in.
 */
export function isRemoved(db: Executor, key: string, limit?: number): boolean {
  const mark = db
    .select({ reason: removedMedia.reason, size: removedMedia.size })
    .from(removedMedia)
    .where(
      and(
        eq(removedMedia.mediaKey, key),
        or(
          isNull(removedMedia.restore),
          ne(removedMedia.restore, 'downloading'),
        ),
      ),
    )
    .get()
  if (!mark) return false
  if (mark.reason !== 'size' || limit === undefined) return true
  // A size the server never stated is only tried again without a limit.
  return limit > 0 && (mark.size === null || mark.size > limit)
}

/**
 * X's reason ('' for none) when an earlier capture was told this media is
 * unavailable, else undefined. X does not bring such media back, so a
 * capture whose source cannot tell (the public path, see
 * `platforms/x/availability.ts`) keeps the mark rather than failing to
 * download it.
 */
export function knownUnavailable(
  db: Executor,
  key: string,
): string | undefined {
  return db
    .select({ reason: assets.error })
    .from(assets)
    .where(and(eq(assets.mediaKey, key), eq(assets.state, 'unavailable')))
    .limit(1)
    .get()?.reason
}
