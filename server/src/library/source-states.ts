import { sql, type SQL } from 'drizzle-orm'
import type { Executor } from '#db/client.ts'

/*
 * What a collection shows of its source, worked out in one place from two
 * kinds of fact (see 「原站状态」 in docs/architecture.md):
 *
 * - the post's own (`collections.source_state`, history in
 *   `collection_states`): deleted, or its author suspended while nothing
 *   names the author (a post never read);
 * - its account's, stored once per account entity (`account_states`):
 *   suspended, or gone (`deleted`).
 *
 * A post shows its own deletion, else its author's account state (the
 * account being gone reads `author_deleted`), else the suspension kept on
 * it; a profile shows its own account's. Everything that reads a collection's state (lists, filters
 * and the query language, counts, capture records, public pages, the
 * Agent API, the bot, profile change records) goes through here.
 */

/** A collection's state as shown. */
export const shownStates = ['deleted', 'suspended', 'author_deleted'] as const
export type ShownState = (typeof shownStates)[number]

/** `account_states` rows in force; the partial index `account_states_current`. */
const IN_FORCE = `confirmed_at IS NOT NULL AND ended_at IS NULL`

/**
 * SQL: the account entity of the collection aliased `a`: a profile's own
 * (by its identity, so also before it was ever read), a post's author
 * (the catalog's subject; none before the post was read).
 */
export const accountOfSQL = (a: string) => `(CASE WHEN ${a}.kind = 'profile'
  THEN (SELECT e.id FROM entities e WHERE e.platform = ${a}.platform
    AND e.kind = ${a}.platform || '.profile' AND e.external_id = ${a}.external_id)
  ELSE (SELECT k.subject_entity_id FROM catalog k
    WHERE k.collection_id = ${a}.id) END)`

const accountRow = (a: string, column: string) =>
  `(SELECT ${column} FROM account_states s
    WHERE s.entity_id = ${accountOfSQL(a)}
      AND s.confirmed_at IS NOT NULL AND s.ended_at IS NULL
    ORDER BY s.since DESC LIMIT 1)`

/** SQL: the state the collection aliased `a` shows, or NULL. */
export const shownStateSQL = (a: string) => `(CASE
  WHEN ${a}.source_state = 'deleted' THEN 'deleted'
  ELSE coalesce(${accountRow(
    a,
    `CASE WHEN s.state = 'deleted' AND ${a}.kind <> 'profile'
      THEN 'author_deleted' ELSE s.state END`,
  )}, ${a}.source_state) END)`

/** SQL: since when the collection aliased `a` shows its state, or NULL. */
export const shownSinceSQL = (a: string) => `(CASE
  WHEN ${a}.source_state = 'deleted' THEN ${a}.source_state_at
  ELSE coalesce(${accountRow(a, 's.since')}, ${a}.source_state_at) END)`

/**
 * SQL: whether the catalog row aliased `k` shows `state`, for the list's
 * `source_state` and the query language's `state:`, in the order
 * `shownStateSQL` reads them. Each part reads an index of the few with a
 * state: `collections_source_state` for a post's own, and
 * `account_states_current` and `catalog_subject` for accounts.
 */
export function stateFilterSQL(state: string, k = 'k'): SQL {
  const own = (s: 'deleted' | 'suspended') =>
    `${k}.collection_id IN (SELECT id FROM collections
      WHERE source_state = '${s}')`
  const deleted = own('deleted')
  const accounts = (s: 'deleted' | 'suspended') =>
    `${k}.subject_entity_id IN (SELECT entity_id FROM account_states
      WHERE state = '${s}' AND ${IN_FORCE})`
  const profile = `${k}.root_entity_id IS ${k}.subject_entity_id`
  switch (state) {
    case 'deleted':
      return sql.raw(`(${deleted} OR (${profile} AND ${accounts('deleted')}))`)
    case 'suspended':
      return sql.raw(
        `((${accounts('suspended')} OR (${own('suspended')}
          AND NOT ${accounts('deleted')})) AND NOT ${deleted})`,
      )
    case 'author_deleted':
      return sql.raw(
        `(NOT ${profile} AND ${accounts('deleted')} AND NOT ${deleted})`,
      )
    default:
      return sql`0`
  }
}

/** What these collections show, by id; those showing none are left out. */
export function shownStatesOf(
  db: Executor,
  ids: readonly string[],
): Map<string, { state: ShownState; since: Date | null }> {
  if (!ids.length) return new Map()
  return new Map(
    db
      .all<{ id: string; state: ShownState; since: number | null }>(
        sql`SELECT id, state, since FROM (
          SELECT a.id, ${sql.raw(shownStateSQL('a'))} AS state,
            ${sql.raw(shownSinceSQL('a'))} AS since
          FROM collections a
          WHERE a.id IN (SELECT value FROM json_each(${JSON.stringify([...new Set(ids)])})))
        WHERE state IS NOT NULL`,
      )
      .map((row) => [
        row.id,
        {
          state: row.state,
          since: row.since === null ? null : new Date(Number(row.since)),
        },
      ]),
  )
}
