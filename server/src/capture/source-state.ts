import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import {
  accountStates,
  catalog,
  collections,
  collectionStates,
  entities,
  library,
} from '#db/schema.ts'
import { inJson } from '#db/sql.ts'
import { RANK, type Job } from '#jobs/queue.ts'
import { accountOfSQL, type ShownState } from '#library/source-states.ts'
import { submit } from './submit.ts'
import type { Executor } from '#db/client.ts'
import type { CaptureContext } from './context.ts'

/** What a platform says: a post deleted, an account suspended or gone. */
export type SourceState = 'deleted' | 'suspended'

/**
 * When a first answer that is not explicit is asked again. The public
 * instance answers "not found" for its own failed lookups too, so one such
 * answer marks nothing; one an hour later that agrees does.
 */
export const RECHECK_MS = 60 * 60_000
/** How far apart two answers must be to confirm each other. */
export const CONFIRM_GAP_MS = 50 * 60_000

/** Ties a re-check's capture to the first answer it checks. */
export const RECHECK_KEY = 'source-check:'

export type Observed =
  /** Already confirmed: nothing new, and nothing failed. */
  | 'known'
  /** Confirmed by this answer. */
  | 'confirmed'
  /** Waiting for a second answer. */
  | 'pending'

/**
 * Where an answer about a collection belongs. A profile's is its account's;
 * a post found suspended is its author's account's, which only a post read
 * before names, else its own until something names the author
 * (`adoptAuthorStates`); a post deleted is its own.
 */
type Subject = { account: string } | { own: true }

/** The entity of a profile's account, made if no capture made it yet. */
function profileEntity(
  tx: Executor,
  collection: { platform: string; externalId: string },
): string {
  const identity = {
    platform: collection.platform,
    kind: `${collection.platform}.profile`,
    externalId: collection.externalId,
  }
  tx.insert(entities)
    .values({ id: newId(), ...identity })
    .onConflictDoNothing()
    .run()
  return tx
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.platform, identity.platform),
        eq(entities.kind, identity.kind),
        eq(entities.externalId, identity.externalId),
      ),
    )
    .get()!.id
}

function subjectOf(
  tx: Executor,
  collectionId: string,
  state: SourceState,
): Subject | undefined {
  const collection = tx
    .select({
      kind: collections.kind,
      platform: collections.platform,
      externalId: collections.externalId,
    })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get()
  if (!collection) return
  if (collection.kind === 'profile')
    return { account: profileEntity(tx, collection) }
  if (state === 'deleted') return { own: true }
  const author = tx
    .select({ subject: catalog.subjectEntityId })
    .from(catalog)
    .where(eq(catalog.collectionId, collectionId))
    .get()?.subject
  return author ? { account: author } : { own: true }
}

interface StateRow {
  id: string
  collection_id: string
  entity_id: string
  state: SourceState
  since: number
  confirmed_at: number | null
  seen_at: number
  ended_at: number | null
}

/**
 * The suspensions kept on these posts while nothing named their author
 * become their author's account's once the catalog names it, so an
 * account's state stays in one place: each row moves (a waiting one keeps
 * its id, which its re-check refers to), merging into the account's own
 * where it already says the same, and the post keeps no copy.
 */
export function adoptAuthorStates(
  tx: Executor,
  collectionIds: readonly string[],
): void {
  if (!collectionIds.length) return
  const rows = tx.all<StateRow>(sql`
    SELECT s.id, s.collection_id, k.subject_entity_id AS entity_id, s.state,
      s.since, s.confirmed_at, s.seen_at, s.ended_at
    FROM collection_states s
    JOIN catalog k ON k.collection_id = s.collection_id
    JOIN collections c ON c.id = s.collection_id
    WHERE s.state = 'suspended' AND c.kind <> 'profile'
      AND k.subject_entity_id IS NOT NULL
      AND ${inJson(sql.raw('s.collection_id'), [...collectionIds])}
    ORDER BY s.since`)
  if (!rows.length) return
  for (const row of rows) {
    const open = tx.all<{
      id: string
      state: string
      since: number
      confirmed: number | null
    }>(sql`
      SELECT id, state, since, confirmed_at AS confirmed FROM account_states
      WHERE entity_id = ${row.entity_id} AND ended_at IS NULL`)
    const same = open.find(
      (o) =>
        o.state === row.state &&
        (o.confirmed !== null) === (row.confirmed_at !== null),
    )
    if (row.ended_at === null && same) {
      // The account says so already: it keeps the earlier start.
      tx.run(sql`UPDATE account_states SET
        since = min(since, ${row.since}), seen_at = max(seen_at, ${row.seen_at})
        WHERE id = ${same.id}`)
      continue
    }
    // A waiting answer the account has settled otherwise is dropped.
    if (
      row.ended_at === null &&
      row.confirmed_at === null &&
      open.some((o) => o.confirmed !== null)
    )
      continue
    tx.insert(accountStates)
      .values({
        id: row.id,
        entityId: row.entity_id,
        collectionId: row.collection_id,
        state: row.state,
        since: new Date(Number(row.since)),
        confirmedAt:
          row.confirmed_at === null ? null : new Date(Number(row.confirmed_at)),
        seenAt: new Date(Number(row.seen_at)),
        endedAt: row.ended_at === null ? null : new Date(Number(row.ended_at)),
      })
      .run()
  }
  tx.delete(collectionStates)
    .where(
      inJson(
        collectionStates.id,
        rows.map((row) => row.id),
      ),
    )
    .run()
  tx.update(collections)
    .set({ sourceState: null, sourceStateAt: null })
    .where(
      and(
        inJson(collections.id, [
          ...new Set(rows.map((row) => row.collection_id)),
        ]),
        eq(collections.sourceState, 'suspended'),
      ),
    )
    .run()
}

interface OpenRow {
  id: string
  state: SourceState
  since: number
  confirmed: number | null
}

/**
 * Record what a capture's platform said of a collection that is gone, on
 * the post itself or on its account (`Subject`). An explicit answer (the
 * account's own view of a tombstone or suspension) confirms at once; any
 * other confirms an earlier one of the same state at least CONFIRM_GAP_MS
 * older, else waits for a re-check RECHECK_MS later. A post never read
 * whose author is suspended keeps it on itself: its account is unknown.
 */
export function observeSourceState(
  ctx: CaptureContext,
  collectionId: string,
  state: SourceState,
  explicit: boolean,
): Observed | undefined {
  const now = new Date(ctx.now?.() ?? Date.now())
  return ctx.db.transaction((tx) => {
    adoptAuthorStates(tx, [collectionId])
    const subject = subjectOf(tx, collectionId, state)
    if (!subject) return
    const account = 'account' in subject ? subject.account : undefined
    // The two tables keep answers alike; only their key differs.
    const table = sql.raw(account ? 'account_states' : 'collection_states')
    const key = account
      ? sql`entity_id = ${account}`
      : sql`collection_id = ${collectionId}`
    const set = (id: string, values: SQL) =>
      tx.run(sql`UPDATE ${table} SET ${values} WHERE id = ${id}`)
    const insert = (row: {
      id: string
      since: Date
      confirmedAt: Date | null
    }) => {
      const values = {
        id: row.id,
        collectionId,
        state,
        since: row.since,
        confirmedAt: row.confirmedAt,
        seenAt: now,
      }
      if (account)
        tx.insert(accountStates)
          .values({ ...values, entityId: account })
          .run()
      else tx.insert(collectionStates).values(values).run()
    }
    const open = tx.all<OpenRow>(sql`
      SELECT id, state, since, confirmed_at AS confirmed FROM ${table}
      WHERE ${key} AND ended_at IS NULL ORDER BY since DESC`)
    const current = open.find((row) => row.confirmed !== null)
    const pending = open.find((row) => row.confirmed === null)
    // A pending answer that disagrees is dropped for this one.
    if (pending && pending.state !== state)
      tx.run(sql`DELETE FROM ${table} WHERE id = ${pending.id}`)
    if (current?.state === state) {
      set(current.id, sql`seen_at = ${now.getTime()}`)
      return 'known'
    }
    const agreeing = pending?.state === state ? pending : undefined
    if (
      explicit ||
      (agreeing && now.getTime() - Number(agreeing.since) >= CONFIRM_GAP_MS)
    ) {
      const since = agreeing ? new Date(Number(agreeing.since)) : now
      if (current) set(current.id, sql`ended_at = ${now.getTime()}`)
      if (agreeing)
        set(
          agreeing.id,
          sql`confirmed_at = ${now.getTime()}, seen_at = ${now.getTime()}`,
        )
      else insert({ id: newId(), since, confirmedAt: now })
      // A post's own state is kept on it too, for the list's filter.
      if (!account)
        tx.update(collections)
          .set({ sourceState: state, sourceStateAt: since })
          .where(eq(collections.id, collectionId))
          .run()
      return 'confirmed'
    }
    if (agreeing) {
      set(agreeing.id, sql`seen_at = ${now.getTime()}`)
      return 'pending'
    }
    const id = newId()
    insert({ id, since: now, confirmedAt: null })
    // Background work of its own, run by the worker: not part of an update
    // the capture may belong to, and after what someone waits for.
    ctx.queue.enqueue(tx, 'source-check', id, {
      delayMs: RECHECK_MS,
      updateId: null,
      rank: RANK.maintenance,
    })
    return 'pending'
  })
}

/**
 * The collections were read normally: an answer still waiting was wrong,
 * and a confirmed state is over, the post's own and its account's (the
 * account exists and is not suspended). Run after the catalog has them, so
 * a post read for the first time names its author. The collections
 * themselves are updated by the caller.
 */
export function endSourceStates(
  tx: Executor,
  collectionIds: readonly string[],
  now: Date,
): void {
  if (!collectionIds.length) return
  const ids = [...collectionIds]
  // A post read for the first time names its author: what it kept of the
  // author goes to the account, to end there with the rest.
  adoptAuthorStates(tx, ids)
  tx.delete(collectionStates)
    .where(
      and(
        inArray(collectionStates.collectionId, ids),
        isNull(collectionStates.confirmedAt),
      ),
    )
    .run()
  tx.update(collectionStates)
    .set({ endedAt: now })
    .where(
      and(
        inArray(collectionStates.collectionId, ids),
        isNotNull(collectionStates.confirmedAt),
        isNull(collectionStates.endedAt),
      ),
    )
    .run()
  const accounts = tx
    .all<{ id: string | null }>(
      sql`SELECT DISTINCT ${sql.raw(accountOfSQL('a'))} AS id FROM collections a
        WHERE ${inJson(sql.raw('a.id'), ids)}`,
    )
    .flatMap((row) => (row.id ? [row.id] : []))
  if (!accounts.length) return
  tx.delete(accountStates)
    .where(
      and(
        inJson(accountStates.entityId, accounts),
        isNull(accountStates.confirmedAt),
        isNull(accountStates.endedAt),
      ),
    )
    .run()
  tx.update(accountStates)
    .set({ endedAt: now })
    .where(
      and(
        inJson(accountStates.entityId, accounts),
        isNotNull(accountStates.confirmedAt),
        isNull(accountStates.endedAt),
      ),
    )
    .run()
}

/**
 * Ask again about a first answer still waiting, a post's or an account's:
 * capture the collection that gave it the way an automatic refresh does,
 * without its timeline or lists.
 */
export function runSourceCheck(ctx: CaptureContext, job: Job): void {
  const own = ctx.db
    .select({ collectionId: collectionStates.collectionId })
    .from(collectionStates)
    .innerJoin(library, eq(library.collectionId, collectionStates.collectionId))
    .where(
      and(
        eq(collectionStates.id, job.ref),
        isNull(collectionStates.confirmedAt),
        isNull(collectionStates.endedAt),
      ),
    )
    .get()
  const row =
    own ??
    ctx.db
      .select({ collectionId: accountStates.collectionId })
      .from(accountStates)
      .innerJoin(library, eq(library.collectionId, accountStates.collectionId))
      .where(
        and(
          eq(accountStates.id, job.ref),
          isNull(accountStates.confirmedAt),
          isNull(accountStates.endedAt),
        ),
      )
      .get()
  if (!row?.collectionId) return
  submit(ctx, {
    refreshId: row.collectionId,
    automatic: true,
    key: `${RECHECK_KEY}${job.ref}`,
    // Maintenance asks, not a user.
    userId: null,
  })
}

/**
 * A collection's confirmed states, oldest first: a profile's are its
 * account's, a post's its own.
 */
export function stateHistory(
  r: Pick<CaptureContext, 'db'>,
  collectionId: string,
): { state: SourceState; since: Date; endedAt: Date | null }[] {
  const account = r.db.get<{ id: string | null }>(
    sql`SELECT ${sql.raw(accountOfSQL('a'))} AS id FROM collections a
      WHERE a.id = ${collectionId} AND a.kind = 'profile'`,
  )?.id
  const columns = (t: typeof accountStates | typeof collectionStates) => ({
    state: t.state,
    since: t.since,
    endedAt: t.endedAt,
  })
  if (account)
    return r.db
      .select(columns(accountStates))
      .from(accountStates)
      .where(
        and(
          eq(accountStates.entityId, account),
          isNotNull(accountStates.confirmedAt),
        ),
      )
      .orderBy(accountStates.since, accountStates.id)
      .all()
  return r.db
    .select(columns(collectionStates))
    .from(collectionStates)
    .where(
      and(
        eq(collectionStates.collectionId, collectionId),
        isNotNull(collectionStates.confirmedAt),
      ),
    )
    .orderBy(collectionStates.since, collectionStates.id)
    .all()
}

export { knownGoneSQL } from './retry-units.ts'

/**
 * The state a failed capture saw again, as `knownGoneSQL` tells it: what
 * its collection shows (`shownStatesOf`), when the capture came after it
 * began.
 */
export function knownGone(
  capture: { state: string; finishedAt: Date | null; createdAt: Date },
  shown: { state: ShownState; since: Date | null } | undefined,
): ShownState | undefined {
  if (capture.state !== 'failed' || !shown?.since) return
  const at = (capture.finishedAt ?? capture.createdAt).getTime()
  return at >= shown.since.getTime() ? shown.state : undefined
}
