import { sql } from 'drizzle-orm'
import { HANDLE } from '#capture/identity.ts'
import { linkSavedEntities } from './entities.ts'
import {
  list,
  type CollectionView,
  type EntityView,
  type Reader,
} from './views.ts'
import type { PhotoTagUser } from '@midden/shared'

/** A post's tagged users, once each (handles compared without case). */
function taggedUsers(root: EntityView): PhotoTagUser[] {
  const tags = root.data.photo_tags
  if (!Array.isArray(tags)) return []
  const users = new Map<string, PhotoTagUser>()
  for (const tag of tags as { users?: unknown }[])
    for (const user of Array.isArray(tag?.users) ? tag.users : []) {
      const { username, id } = (user ?? {}) as Partial<PhotoTagUser>
      if (typeof username !== 'string' || !username) continue
      const key = username.toLowerCase()
      if (!users.has(key))
        users.set(key, { username, ...(typeof id === 'string' ? { id } : {}) })
    }
  return [...users.values()]
}

interface Wanted {
  root: EntityView
  platform: string
  kind: string
  user: PhotoTagUser
  /** The account's entity, once found. */
  entity?: { id: string; external: string }
}

/**
 * Each post's tagged users that are saved in the library, as accounts on
 * its root (`saved_photo_tags`): linked and given their current avatar the
 * way any graph entity is (`linkSavedEntities`). A tag finds its account by
 * the platform's user id first, else by handle: the one account whose
 * newest version goes by it, or else the one that ever did. Every post's
 * tags are read together, in three queries, never one per tag.
 */
export function attachPhotoTags(
  r: Reader,
  views: readonly CollectionView[],
): void {
  const wanted: Wanted[] = []
  for (const view of views) {
    const graph = view.graph
    const root = graph?.entities.find((e) => e.key === graph.root)
    if (!root || !root.type.endsWith('.post')) continue
    const platform = root.type.slice(0, root.type.indexOf('.'))
    for (const user of taggedUsers(root))
      wanted.push({ root, platform, kind: `${platform}.profile`, user })
  }
  if (!wanted.length) return
  const byId = new Map(
    r.db
      .all<{ key: string; id: string; external: string }>(
        sql`SELECT j.value AS key, e.id, e.external_id AS external
          FROM json_each(${list([
            ...new Set(
              wanted
                .filter((w) => w.user.id)
                .map((w) => JSON.stringify([w.platform, w.kind, w.user.id])),
            ),
          ])}) j
          JOIN entities e ON e.platform = j.value ->> 0
            AND e.kind = j.value ->> 1 AND e.external_id = j.value ->> 2`,
      )
      .map((row) => [row.key, row]),
  )
  for (const w of wanted)
    w.entity = byId.get(JSON.stringify([w.platform, w.kind, w.user.id]))
  const handleKey = (w: Wanted) =>
    JSON.stringify([w.platform, w.kind, w.user.username.toLowerCase()])
  const handles = [...new Set(wanted.filter((w) => !w.entity).map(handleKey))]
  if (handles.length) {
    const owners = new Map<
      string,
      { now: Map<string, string>; ever: Map<string, string> }
    >()
    for (const row of r.db.all<{
      key: string
      id: string
      external: string
      newest: number
    }>(sql`
      SELECT j.value AS key, e.id, e.external_id AS external,
        v.id = (SELECT n.id FROM entity_versions n WHERE n.entity_id = e.id
          ORDER BY n.created_at DESC, n.id DESC LIMIT 1) AS newest
      FROM json_each(${list(handles)}) j
      JOIN entity_versions v ON lower(v.data ->> '$.username') = j.value ->> 2
        AND v.data ->> '$.username' IS NOT NULL
      JOIN entities e ON e.id = v.entity_id AND e.platform = j.value ->> 0
        AND e.kind = j.value ->> 1 AND e.external_id NOT LIKE ${`${HANDLE}%`}`)) {
      const found = owners.get(row.key) ?? { now: new Map(), ever: new Map() }
      owners.set(row.key, found)
      found.ever.set(row.id, row.external)
      if (row.newest) found.now.set(row.id, row.external)
    }
    // A handle passes from one account to another: only a single owner is sure.
    const only = (accounts?: Map<string, string>) =>
      accounts?.size === 1
        ? [...accounts].map(([id, external]) => ({ id, external }))[0]
        : undefined
    for (const w of wanted) {
      if (w.entity) continue
      const found = owners.get(handleKey(w))
      w.entity =
        only(found?.now) ?? (found?.now.size ? undefined : only(found?.ever))
    }
  }
  const accounts = wanted
    .filter((w) => w.entity)
    .map((w, index): { root: EntityView; account: EntityView } => ({
      root: w.root,
      account: {
        id: w.entity!.id,
        key: `photo_tag_${index}`,
        type: w.kind,
        external_id: w.entity!.external,
        // The handle as tagged, which is how the post's page finds it.
        data: { username: w.user.username },
      },
    }))
  if (!accounts.length) return
  linkSavedEntities(r, {
    graph: {
      root: '',
      entities: accounts.map((a) => a.account),
      relations: [],
    },
  })
  for (const { root, account } of accounts)
    if (account.saved_collection_id)
      (root.saved_photo_tags ??= []).push(account)
}
