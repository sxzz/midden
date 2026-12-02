import { and, eq, ne, sql } from 'drizzle-orm'
import {
  captureRunning,
  captures,
  collectionIdentityAliases,
  collections,
  library,
  submissions,
} from '#db/schema.ts'
import { inJson } from '#db/sql.ts'
import { markRepostedBy, refreshRepostedRemoved } from '#library/catalog.ts'
import { failCapture } from './lifecycle.ts'
import {
  holdsContent,
  isSaved,
  markUnreferenced,
  upsertCollection,
} from './submit.ts'
import type { Transaction } from '#db/client.ts'
import type { ResolveResponse } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

/**
 * A fetch named the object's stable identity (e.g. `handle:foo` is user
 * 12345). Move the capture onto that collection, or hand its requests to an
 * identical capture already running there.
 */
export function resolveCaptureScope(
  ctx: CaptureContext,
  tx: Transaction,
  captureId: string,
  canonical: ResolveResponse,
): void {
  const row = tx
    .select({
      capture: captures,
      collection: collections,
    })
    .from(captures)
    .innerJoin(collections, eq(collections.id, captures.collectionId))
    .where(eq(captures.id, captureId))
    .get()
  if (!row) return
  const { capture, collection: old } = row
  if (canonical.externalId === old.externalId) {
    // The same object under a new URL, e.g. a renamed profile.
    if (old.url !== canonical.url)
      tx.update(collections)
        .set({ url: canonical.url })
        .where(eq(collections.id, old.id))
        .run()
    return
  }
  if (
    (!capture.refreshFrom || capture.refreshFrom === old.id) &&
    renameInPlace(tx, old, canonical)
  )
    return
  const savedSource = capture.refreshFrom ?? old.id
  // Requests that saved the staging collection as new: the object may have
  // been saved under its stable identity all along.
  const added = tx
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.captureId, captureId),
        eq(submissions.libraryAdded, true),
      ),
    )
    .all()
    .map((row) => row.id)
  const target = upsertCollection(
    tx,
    {
      platform: old.platform,
      kind: old.kind,
      objectScope: old.objectScope,
      externalId: canonical.externalId,
      url: canonical.url,
    },
    capture.providerId,
  )
  // Saved before under the name it had then: the address is the one the
  // platform gives now (a renamed channel or account), as when it is
  // captured by its id.
  tx.update(collections)
    .set({ url: canonical.url })
    .where(and(eq(collections.id, target), ne(collections.url, canonical.url)))
    .run()
  tx.insert(collectionIdentityAliases)
    .values({
      platform: old.platform,
      kind: old.kind,
      objectScope: old.objectScope,
      externalId: old.externalId,
      collectionId: target,
    })
    .onConflictDoUpdate({
      target: [
        collectionIdentityAliases.platform,
        collectionIdentityAliases.kind,
        collectionIdentityAliases.objectScope,
        collectionIdentityAliases.externalId,
      ],
      set: { collectionId: target },
    })
    .run()

  const running = tx
    .select({ id: captures.id })
    .from(captures)
    .where(
      and(
        eq(captures.collectionId, target),
        ne(captures.id, captureId),
        eq(captures.adapterId, capture.adapterId),
        eq(captures.providerId, capture.providerId),
        sql`coalesce(${captures.connectionId}, '') = ${capture.connectionId ?? ''}`,
        eq(captures.pageCursor, capture.pageCursor),
        eq(captures.pageSize, capture.pageSize),
        eq(captures.automatic, capture.automatic),
        captureRunning,
      ),
    )
    .get()
  if (added.length && holdsContent(tx, target))
    tx.update(submissions)
      .set({ libraryAdded: false })
      .where(inJson(submissions.id, added))
      .run()

  if (running) {
    tx.update(submissions)
      .set({ captureId: running.id })
      .where(eq(submissions.captureId, captureId))
      .run()
    failCapture(ctx, tx, captureId, '已并入同一内容正在进行的采集')
  } else {
    // A queued capture has no media or revisions yet, so it moves cleanly.
    tx.update(captures)
      .set({ collectionId: target })
      .where(eq(captures.id, captureId))
      .run()
  }

  if (isSaved(tx, savedSource)) {
    const had = isSaved(tx, target)
    // Who added it stays whose it was.
    const addedBy =
      tx
        .select({ addedBy: library.addedBy })
        .from(library)
        .where(eq(library.collectionId, savedSource))
        .get()?.addedBy ?? null
    tx.insert(library)
      .values({
        collectionId: target,
        providerId: capture.providerId,
        connectionId: capture.connectionId,
        adapterId: capture.adapterId,
        addedBy,
      })
      .onConflictDoUpdate({
        target: library.collectionId,
        set: {
          providerId: capture.providerId,
          connectionId: capture.connectionId,
          adapterId: capture.adapterId,
        },
      })
      .run()
    if (!had) markRepostedBy(tx, [target])
  }
  const now = new Date(ctx.now?.() ?? Date.now())
  unsaveIfEmpty(tx, old.id)
  markUnreferenced(tx, old.id, now)
  if (isSaved(tx, target))
    tx.update(collections)
      .set({ unreferencedAt: null })
      .where(eq(collections.id, target))
      .run()
  markUnreferenced(tx, target, now)
}

/**
 * A profile saved by its handle takes its stable id itself when no other
 * collection has it yet: it keeps its library entry, tags, note, watch and
 * versions, and later captures ask for the account by id rather than by a
 * name that can fail to resolve. Not when its current version shows
 * another account, which held the handle before: that stays where it is.
 */
function renameInPlace(
  tx: Transaction,
  old: typeof collections.$inferSelect,
  canonical: ResolveResponse,
): boolean {
  if (old.kind !== 'profile' || !old.externalId.startsWith('handle:'))
    return false
  const taken = tx
    .select({ id: collections.id })
    .from(collections)
    .where(
      and(
        eq(collections.platform, old.platform),
        eq(collections.kind, old.kind),
        eq(collections.objectScope, old.objectScope),
        eq(collections.externalId, canonical.externalId),
      ),
    )
    .get()
  if (taken) return false
  const shown = tx.get<{ id: string }>(sql`
    SELECT e.external_id AS id FROM revision_entities re
    JOIN entity_versions v ON v.id = re.entity_version_id
    JOIN entities e ON e.id = v.entity_id
    WHERE re.revision_id = ${old.currentRevision} AND re.is_root = 1`)
  // A version rooted at an account known by its handle only shows none.
  if (
    shown &&
    !shown.id.startsWith('handle:') &&
    shown.id !== canonical.externalId
  )
    return false
  tx.update(collections)
    .set({ externalId: canonical.externalId, url: canonical.url })
    .where(eq(collections.id, old.id))
    .run()
  tx.insert(collectionIdentityAliases)
    .values({
      platform: old.platform,
      kind: old.kind,
      objectScope: old.objectScope,
      externalId: old.externalId,
      collectionId: old.id,
    })
    .onConflictDoUpdate({
      target: [
        collectionIdentityAliases.platform,
        collectionIdentityAliases.kind,
        collectionIdentityAliases.objectScope,
        collectionIdentityAliases.externalId,
      ],
      set: { collectionId: old.id },
    })
    .run()
  return true
}

/** Drop a staging collection from the library; one with content stays. */
export function unsaveIfEmpty(tx: Transaction, collectionId: string): void {
  const removed = tx
    .delete(library)
    .where(
      and(
        eq(library.collectionId, collectionId),
        sql`EXISTS (SELECT 1 FROM ${collections} WHERE ${collections.id} = ${collectionId} AND ${collections.currentRevision} IS NULL)`,
      ),
    )
    .run()
  if (removed.changes) refreshRepostedRemoved(tx, [collectionId])
}
