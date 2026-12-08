import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import { catalog, collections, collectionStates } from '#db/schema.ts'
import { inJson } from '#db/sql.ts'
import type { Executor } from '#db/client.ts'

/*
 * A suspension is a fact about an account, not about one collection: a post
 * whose author is suspended cannot be read for that reason alone. So the
 * account's saved profile and every saved post by it share it, whichever
 * of them a capture found it on, and share its end. The account of a
 * collection is the catalog's subject: the profile's own entity, a post's
 * author. A post deleted on its own is a fact about the post alone: a
 * suspension leaves it deleted, and the account's return does not end it.
 */

/** The collections of one account: its profile, and posts by it. */
function members(tx: Executor, subject: string) {
  return tx
    .select({
      id: catalog.collectionId,
      account: sql<number>`${catalog.rootEntityId} = ${catalog.subjectEntityId}`,
      state: collections.sourceState,
      since: collections.sourceStateAt,
    })
    .from(catalog)
    .innerJoin(collections, eq(collections.id, catalog.collectionId))
    .where(eq(catalog.subjectEntityId, subject))
    .all()
}

/**
 * A capture of `collectionId` confirmed its account suspended since
 * `since`: mark the account's profile and posts the same way, but a post
 * confirmed deleted stays deleted. All of them say the earliest time any
 * of them was confirmed suspended still.
 */
export function suspendAccount(
  tx: Executor,
  collectionId: string,
  since: Date,
  now: Date,
): void {
  const subject = tx
    .select({ subject: catalog.subjectEntityId })
    .from(catalog)
    .where(eq(catalog.collectionId, collectionId))
    .get()?.subject
  if (!subject) return
  const rows = members(tx, subject)
  const earliest = Math.min(
    since.getTime(),
    ...rows.flatMap((row) =>
      row.state === 'suspended' && row.since ? [row.since.getTime()] : [],
    ),
  )
  const at = new Date(earliest)
  const ids = rows
    .filter((row) => row.account || row.state !== 'deleted')
    .map((row) => row.id)
  if (!ids.length) return
  const open = and(
    inJson(collectionStates.collectionId, ids),
    isNull(collectionStates.endedAt),
  )
  // An answer still waiting that says otherwise is dropped, as one
  // answer that disagrees is (`observeSourceState`); one that agrees is
  // confirmed by this.
  tx.delete(collectionStates)
    .where(
      and(
        open,
        isNull(collectionStates.confirmedAt),
        sql`${collectionStates.state} <> 'suspended'`,
      ),
    )
    .run()
  // The account found gone before is now found suspended.
  tx.update(collectionStates)
    .set({ endedAt: now })
    .where(
      and(
        open,
        isNotNull(collectionStates.confirmedAt),
        sql`${collectionStates.state} <> 'suspended'`,
      ),
    )
    .run()
  tx.update(collectionStates)
    .set({
      since: at,
      confirmedAt: sql`coalesce(${collectionStates.confirmedAt}, ${now.getTime()})`,
      seenAt: sql`max(${collectionStates.seenAt}, ${now.getTime()})`,
    })
    .where(and(open, eq(collectionStates.state, 'suspended')))
    .run()
  const marked = new Set(
    tx
      .select({ id: collectionStates.collectionId })
      .from(collectionStates)
      .where(and(open, eq(collectionStates.state, 'suspended')))
      .all()
      .map((row) => row.id),
  )
  const missing = ids.filter((id) => !marked.has(id))
  // In batches below SQLite's limit of bound values.
  for (let i = 0; i < missing.length; i += 500)
    tx.insert(collectionStates)
      .values(
        missing.slice(i, i + 500).map((id) => ({
          id: newId(),
          collectionId: id,
          state: 'suspended' as const,
          since: at,
          confirmedAt: now,
          seenAt: now,
        })),
      )
      .run()
  tx.update(collections)
    .set({ sourceState: 'suspended', sourceStateAt: at })
    .where(inJson(collections.id, ids))
    .run()
}

/**
 * The collections were read normally, so their accounts exist and are not
 * suspended: on each account's profile any state is over (suspended or
 * gone), on its posts a suspension. Their own states the caller ends.
 */
export function accountsBack(
  tx: Executor,
  collectionIds: readonly string[],
  now: Date,
): void {
  if (!collectionIds.length) return
  const subjects = tx
    .selectDistinct({ subject: catalog.subjectEntityId })
    .from(catalog)
    .where(
      and(
        inJson(catalog.collectionId, collectionIds),
        isNotNull(catalog.subjectEntityId),
      ),
    )
    .all()
    .map((row) => row.subject!)
  if (!subjects.length) return
  // The profiles, by their root (`catalog_root`).
  const accounts = tx
    .select({
      id: catalog.collectionId,
      subject: catalog.rootEntityId,
      state: collections.sourceState,
    })
    .from(catalog)
    .innerJoin(collections, eq(collections.id, catalog.collectionId))
    .where(inJson(catalog.rootEntityId, subjects))
    .all()
  const profiles = accounts.map((row) => row.id)
  // A suspension found on any post marks the saved profile too, so posts
  // need looking at only when the profile has a state or is not saved, or
  // is what was read (the caller has just cleared its state). Most
  // captures read a post of an account whose saved profile is fine: they
  // look no further.
  const read = new Set(collectionIds)
  const fine = new Set(
    accounts
      .filter((row) => !row.state && !read.has(row.id))
      .map((row) => row.subject),
  )
  const unsure = subjects.filter((subject) => !fine.has(subject))
  // By the account's posts (`catalog_subject`), not by every collection
  // with a state: an account has few saved posts, or is rarely unsure.
  const posts = unsure.length
    ? tx
        .select({ id: collections.id })
        .from(catalog)
        .innerJoin(collections, eq(collections.id, catalog.collectionId))
        .where(
          and(
            inJson(catalog.subjectEntityId, unsure),
            sql`+${collections.sourceState} = 'suspended'`,
          ),
        )
        .all()
        .map((row) => row.id)
    : []
  if (profiles.length) {
    tx.delete(collectionStates)
      .where(
        and(
          inJson(collectionStates.collectionId, profiles),
          isNull(collectionStates.confirmedAt),
        ),
      )
      .run()
    tx.update(collectionStates)
      .set({ endedAt: now })
      .where(
        and(
          inJson(collectionStates.collectionId, profiles),
          isNotNull(collectionStates.confirmedAt),
          isNull(collectionStates.endedAt),
        ),
      )
      .run()
    tx.update(collections)
      .set({ sourceState: null, sourceStateAt: null })
      .where(
        and(
          inJson(collections.id, profiles),
          isNotNull(collections.sourceState),
        ),
      )
      .run()
  }
  if (!posts.length) return
  tx.update(collectionStates)
    .set({ endedAt: now })
    .where(
      and(
        inJson(collectionStates.collectionId, posts),
        eq(collectionStates.state, 'suspended'),
        isNotNull(collectionStates.confirmedAt),
        isNull(collectionStates.endedAt),
      ),
    )
    .run()
  tx.update(collections)
    .set({ sourceState: null, sourceStateAt: null })
    .where(inJson(collections.id, posts))
    .run()
}
