import { sql } from 'drizzle-orm'
import { knownAccount } from '#capture/identity.ts'
import { linkSavedEntities } from './entities.ts'
import {
  parseJson,
  type CollectionView,
  type EntityView,
  type Reader,
} from './views.ts'

/*
 * A Threads account and an Instagram account that are one person's link to
 * each other, as the platforms themselves say (they keep them apart: their
 * ids differ). Only what a platform states counts, never a username that
 * merely matches:
 * - a Threads profile whose `show_text_post_app_badge` is true shows its
 *   Instagram account, the one of its own username (`instagram_linked`);
 * - an Instagram profile names its Threads account in its Threads badge
 *   (`threads_username`, from `text_post_app_badge_label`).
 * Either side's statement links both pages.
 */

const HANDLE = /^[\w.]{1,30}$/

interface Claim {
  platform: 'threads' | 'instagram'
  username: string
}

function own(view: CollectionView) {
  const graph = view.graph
  const root = graph?.entities.find((e) => e.key === graph.root)
  if (!root || !root.type.endsWith('.profile')) return
  const username =
    typeof root.data.username === 'string' ? root.data.username : ''
  const metadata = (root.data.metadata ?? {}) as Record<string, unknown>
  return { root, username, metadata }
}

/** The other account a profile's own data names, if it names one. */
function stated(view: CollectionView): Claim | undefined {
  const profile = own(view)
  if (!profile) return
  const { root, username, metadata } = profile
  if (
    root.type === 'threads.profile' &&
    metadata.instagram_linked === true &&
    HANDLE.test(username)
  )
    return { platform: 'instagram', username }
  const threads = metadata.threads_username
  if (
    root.type === 'instagram.profile' &&
    typeof threads === 'string' &&
    HANDLE.test(threads)
  )
    return { platform: 'threads', username: threads }
}

/**
 * The account on the other platform whose newest version names this one:
 * an Instagram profile whose badge names this Threads username, or a
 * Threads profile of this Instagram username that shows its Instagram.
 */
function naming(r: Reader, view: CollectionView): Claim | undefined {
  const profile = own(view)
  if (!profile || !HANDLE.test(profile.username)) return
  const lower = profile.username.toLowerCase()
  const threads = profile.root.type === 'threads.profile'
  if (!threads && profile.root.type !== 'instagram.profile') return
  const row = r.db.get<{ username: string }>(sql`
    SELECT v.data ->> '$.username' AS username
    FROM entities e
    JOIN entity_versions v ON v.id = (
      SELECT id FROM entity_versions WHERE entity_id = e.id
      ORDER BY created_at DESC, id DESC LIMIT 1)
    WHERE e.platform = ${threads ? 'instagram' : 'threads'}
      AND e.kind = ${threads ? 'instagram.profile' : 'threads.profile'}
      AND ${
        threads
          ? sql`lower(v.data ->> '$.metadata.threads_username') = ${lower}`
          : sql`lower(v.data ->> '$.username') = ${lower}
              AND v.data ->> '$.metadata.instagram_linked' = 1`
      }
    LIMIT 1`)
  return row?.username
    ? { platform: threads ? 'instagram' : 'threads', username: row.username }
    : undefined
}

/**
 * The profile's account on the other platform (`linked_account`): the
 * saved account where the library has it (linked like a graph entity),
 * else a reference by handle the page links to on the platform.
 */
export function attachLinkedAccount(r: Reader, view: CollectionView): void {
  const claim = stated(view) ?? naming(r, view)
  if (!claim) return
  const external = knownAccount(r.db, claim.platform, claim.username)
  const type = `${claim.platform}.profile`
  const row = external
    ? r.db.get<{ id: string; version: string; data: string }>(sql`
        SELECT e.id, v.id AS version, v.data FROM entities e
        JOIN entity_versions v ON v.entity_id = e.id
        WHERE e.platform = ${claim.platform} AND e.kind = ${type}
          AND e.external_id = ${external}
        ORDER BY v.created_at DESC, v.id DESC LIMIT 1`)
    : undefined
  const data = row ? parseJson<Record<string, unknown>>(row.data) : {}
  const entity: EntityView = {
    ...(row ? { id: row.id, version_id: row.version } : {}),
    key: 'linked_account',
    type,
    external_id: external || `handle:${claim.username.toLowerCase()}`,
    data: {
      username:
        typeof data.username === 'string' ? data.username : claim.username,
      ...(typeof data.name === 'string' ? { name: data.name } : {}),
    },
  }
  if (row)
    linkSavedEntities(r, {
      graph: { root: '', entities: [entity], relations: [] },
    })
  view.linked_account = entity
}
