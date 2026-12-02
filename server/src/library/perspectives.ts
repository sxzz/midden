import { sql } from 'drizzle-orm'
import { AppError } from '#errors.ts'
import { sees, type Seeing } from '#users/principal.ts'
import { authorKey, parseAuthorKey } from './list.ts'
import { iso, list, type Page, type Reader } from './views.ts'

/**
 * How far one list (following or followers) of an account was read: the newest complete
 * fetch, or failing that the newest partial one. Neither means it was never
 * read, and what is known of it comes from other accounts' lists.
 */
export interface ListFetch {
  complete_at?: string
  partial_at?: string
}

/** An account the relations filter can look from. */
export interface Perspective {
  /** The account key, as `rel_of` takes it. */
  id: string
  name?: string
  username?: string
  /** One of the owner's capture accounts. */
  own?: true
  following: ListFetch
  followers: ListFetch
  /** Asked for by key and without relation data (now or ever). */
  no_data?: true
}

export interface PerspectiveFilter {
  /** Part of the name, the username or the platform's id, any case. */
  q?: string
  cursor?: string
  /** Only these account keys, unpaged: the labels of chosen ones. */
  relOf?: string[]
}

const PAGE = 50
const MAX_QUERY = 500

/**
 * Accounts with relation data, in a stored follow either way or with a
 * fetch of one of their lists, with how many current follows involve
 * them. Counted in one pass over the follow indexes, which lead with each
 * side's id, so each side is grouped without sorting.
 */
const WITH_DATA = sql`
  SELECT id, sum(n) AS edges FROM (
    SELECT follower_id AS id, sum(ended_at IS NULL) AS n
    FROM follow_edges GROUP BY follower_id
    UNION ALL
    SELECT followee_id, sum(ended_at IS NULL) FROM follow_edges
    GROUP BY followee_id
    UNION ALL
    SELECT entity_id, 0 FROM relation_fetches WHERE entity_id IS NOT NULL)
  GROUP BY id`

/** The current follows an account is in, either way. */
const EDGES = (column: string) =>
  sql.raw(`(SELECT count(*) FROM follow_edges f
      WHERE f.follower_id = ${column} AND f.ended_at IS NULL)
    + (SELECT count(*) FROM follow_edges f
      WHERE f.followee_id = ${column} AND f.ended_at IS NULL)`)

/**
 * The accounts a user captures with, by their platform's account id: the
 * shared ones and their own, never another user's.
 */
const OWN = (userId: string) => sql`
  SELECT e.id FROM connections c
  JOIN entities e ON e.platform = c.adapter_id
    AND e.kind = c.adapter_id || '.profile' AND e.external_id = c.account_id
  WHERE c.state <> 'revoked' AND c.account_id <> ''
    AND (c.user_id IS NULL OR c.user_id = ${userId})`

/**
 * The data an account's name and username come from: its saved profile's
 * own, else the newest stored anywhere. A post's author is often stored
 * with less, so the newest alone may have no name.
 */
const NEWEST = (column: string) =>
  sql.raw(`coalesce((SELECT v.data FROM catalog k
      JOIN revision_entities re ON re.revision_id = k.revision_id
        AND re.is_root = 1
      JOIN entity_versions v ON v.id = re.entity_version_id
      WHERE k.root_entity_id = ${column} LIMIT 1),
    (SELECT v.data FROM entity_versions v WHERE v.entity_id = ${column}
      ORDER BY v.created_at DESC, v.id DESC LIMIT 1))`)

/** The order before the name, which only breaks ties. */
const KEYS = 'own DESC, fetched_at IS NULL, fetched_at DESC, edges DESC'
const ORDER = sql.raw(`${KEYS}, label, id`)

const fetchedAt = (list: string, state: string) =>
  sql.raw(`(SELECT max(f.finished_at) FROM relation_fetches f
    WHERE f.entity_id = page.id AND f.list = '${list}'
      AND f.state = '${state}')`)

function listFetch(complete: number | null, partial: number | null) {
  if (complete === null)
    return partial === null ? {} : { partial_at: iso(partial) }
  return { complete_at: iso(complete) }
}

/**
 * Accounts with relation data, 50 a page: the owner's capture accounts
 * first, then those whose lists were fetched (newest first), then the rest
 * by how many current follows involve them. Each says how far its lists
 * were read, for the filter's note on how complete it is.
 *
 * The name (each account's newest data, two lookups) only breaks ties, so
 * without a search it is read only for the accounts that can be on the
 * page: those with no more accounts before them by the other keys than
 * the page's last place (`rank()`). Reading it for every account (26,000
 * in production) took most of the 450 ms a page did.
 */
export function listPerspectives(
  r: Reader & Seeing,
  input: PerspectiveFilter = {},
): Page<Perspective> {
  const q = (input.q ?? '').trim().toLocaleLowerCase()
  const offset = input.cursor ? Number(input.cursor) : 0
  const keys = (input.relOf ?? []).filter(Boolean)
  const wanted = keys.map((key) => parseAuthorKey(key))
  if (
    [...q].length > MAX_QUERY ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (input.cursor && String(offset) !== input.cursor) ||
    wanted.some((account) => !account)
  )
    throw new AppError('invalid_filter')
  const like = `%${q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`
  // A chosen account is labelled even when its data is gone, so the
  // filter still reads by name.
  const chosen = wanted.length > 0
  const candidates = chosen
    ? sql`SELECT e.id, ${EDGES('e.id')} AS edges
        FROM json_each(${list(wanted.map((a) => [a!.platform, a!.kind, a!.external]))}) w
        JOIN entities e ON e.platform = w.value ->> 0
          AND e.kind = w.value ->> 1 AND e.external_id = w.value ->> 2`
    : WITH_DATA
  const searching = !!q && !chosen
  // Without a search, only the accounts the page can hold (see above);
  // chosen ones are all on it.
  const named =
    searching || chosen
      ? sql`keyed`
      : sql`(SELECT * FROM (
          SELECT *, rank() OVER (ORDER BY ${sql.raw(KEYS)}) AS place
          FROM keyed) WHERE place <= ${offset + PAGE + 1})`
  const rows = r.db.all<{
    platform: string
    kind: string
    external: string
    name: string | null
    username: string | null
    own: number
    following_complete: number | null
    following_partial: number | null
    followers_complete: number | null
    followers_partial: number | null
    data: number
  }>(sql`
    WITH fetched AS (
      SELECT entity_id AS id, max(coalesce(finished_at, created_at)) AS at
      FROM relation_fetches WHERE entity_id IS NOT NULL GROUP BY entity_id
    ),
    keyed AS (
      SELECT e.id, e.platform, e.kind, e.external_id, ${
        // The capture accounts one may use: nobody is told another's.
        sees(r.principal).captureAccounts
          ? sql`e.id IN (${OWN(r.principal.userId)})`
          : sql`0`
      } AS own, fetched.at AS fetched_at, c.edges
      FROM (${candidates}) c JOIN entities e ON e.id = c.id
      LEFT JOIN fetched ON fetched.id = e.id
      WHERE e.kind LIKE '%.profile'
    ),
    -- Materialized, so that each account's data is read once.
    accounts AS MATERIALIZED (
      SELECT a.id, a.platform, a.kind, a.external_id, a.own, a.fetched_at,
        a.edges, ${NEWEST('a.id')} AS data
      FROM ${named} a
    ),
    ranked AS (
      SELECT id, platform, kind, external_id, own, fetched_at, edges, name,
        username, coalesce(name, username, external_id) AS label
      FROM (
        SELECT accounts.*, nullif(data ->> '$.name', '') AS name,
          nullif(data ->> '$.username', '') AS username
        FROM accounts)
      WHERE ${
        searching
          ? sql`(lower(name) LIKE ${like} ESCAPE '\\'
              OR lower(username) LIKE ${like} ESCAPE '\\'
              OR lower(external_id) LIKE ${like} ESCAPE '\\')`
          : sql`1 = 1`
      }
    ),
    page AS (
      SELECT * FROM ranked ORDER BY ${ORDER}
      LIMIT ${chosen ? -1 : PAGE + 1} OFFSET ${chosen ? 0 : offset}
    )
    SELECT platform, kind, external_id AS external, name, username, own,
      ${fetchedAt('following', 'complete')} AS following_complete,
      ${fetchedAt('following', 'partial')} AS following_partial,
      ${fetchedAt('followers', 'complete')} AS followers_complete,
      ${fetchedAt('followers', 'partial')} AS followers_partial,
      ${
        chosen
          ? sql`(EXISTS (SELECT 1 FROM follow_edges WHERE follower_id = page.id)
            OR EXISTS (SELECT 1 FROM follow_edges WHERE followee_id = page.id)
            OR EXISTS (SELECT 1 FROM relation_fetches
              WHERE entity_id = page.id))`
          : sql`1`
      } AS data
    FROM page ORDER BY ${ORDER}`)
  const page: Page<Perspective> = {
    items: (chosen ? rows : rows.slice(0, PAGE)).map((row) => ({
      id: authorKey(row),
      ...(row.name ? { name: row.name } : {}),
      ...(row.username ? { username: row.username } : {}),
      ...(row.own ? { own: true as const } : {}),
      following: listFetch(row.following_complete, row.following_partial),
      followers: listFetch(row.followers_complete, row.followers_partial),
      ...(row.data ? {} : { no_data: true as const }),
    })),
  }
  if (!chosen && rows.length > PAGE) page.next_cursor = String(offset + PAGE)
  return page
}
