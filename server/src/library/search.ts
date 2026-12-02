import { sql, type SQL } from 'drizzle-orm'
import {
  FUZZY_RATIO,
  isCjkWord,
  parseSearch,
  quote,
  runes,
  type SearchQuery,
} from './search-text.ts'
import type { Executor } from '#db/client.ts'

/**
 * Library search: which catalog rows a query finds, each in a relevance
 * tier, best first:
 *
 * 1. the whole query is the author's (or account's) name or `@handle`;
 * 2. the whole query, as written, is in the names or the post's text;
 * 3. every term is somewhere: names, text, quoted posts, media
 *    descriptions or bio;
 * 4. only when the first three find fewer than `FUZZY_BELOW` rows: enough of
 *    the query's trigrams and CJK pairs are there (`FUZZY_RATIO`), so a typo
 *    or a partly matching multi-word query still finds something. The
 *    commonest units may be left out (`FUZZY_POSTINGS`).
 *
 * The indexes (`search-text.ts`) find the rows holding every term; the
 * tiers are then read from the folded columns the catalog stores, a few
 * `instr` calls per row found. Terms too short for either index (one or two
 * characters that are not CJK) are matched the same way; a query of nothing
 * but such terms reads every row's columns.
 *
 * Within a tier the list keeps the order the user chose; under relevance
 * (`relevance`) it orders by `score`, lower first: bm25 over both indexes
 * with the columns weighted name > text > quoted > extra in the first three
 * tiers, and minus the number of matching units in the fourth.
 *
 * A user's own searches (`notes`, their id) read their notes too, as one
 * more column weighted as the text: a row matches when every term is in its
 * columns or their note on it. The notes have indexes of their own
 * (`note_fts`, `note_cjk`, over `note_search`) that only these searches
 * read, so a search without notes is the same SQL as before notes were
 * searched, and nothing in it, bm25's lengths and counts included, depends
 * on what a note says. With notes, only the user's own are matched; the
 * indexes' statistics (bm25, how common a unit is) are all users' notes'. Rows the catalog's indexes find are found as before; the notes add
 * those that need their note for some term, found from the notes holding
 * any term (few) and checked term by term, so the two never overlap. Such a
 * row is in tier 2 when its names, text or note hold the whole query, else
 * in 3, scored by bm25 over the note indexes.
 */

/** Below this many rows in the first three tiers, fuzzy matches join in. */
export const FUZZY_BELOW = 20

/** bm25 column weights, in the indexes' order: text, name, quoted, extra. */
const WEIGHTS = sql.raw('4.0, 8.0, 2.0, 1.0')

/** A search, as `name(rowid, tier, score)` for a `WITH` clause. */
export interface SearchHits {
  name: string
  ctes: SQL
}

const COLUMNS = ['search_name', 'search_text', 'search_quoted', 'search_extra']

/** The catalog row `k` holds the folded term in any column. */
const holds = (term: string) =>
  sql`(${sql.join(
    COLUMNS.map((c) => sql`instr(k.${sql.raw(c)}, ${term}) > 0`),
    sql` OR `,
  )})`

/** Tier 1: one of the names (or `@handle`s) of row `k` is the whole query. */
const nameIs = (folded: string) =>
  sql`(instr(char(10) || k.search_name || char(10), ${`\n${folded}\n`}) > 0
    OR instr(char(10) || k.search_name || char(10), ${`\n@${folded}\n`}) > 0)`

/** bm25 weight of a note: the text's. */
const NOTE_WEIGHT = sql.raw('4.0')

/**
 * Search options: the fuzzy tier (on by default), and whose notes are
 * searched too (a user id), if any.
 */
export interface SearchOptions {
  fuzzy?: boolean
  notes?: string
}

/** The note `n` holds the folded text. */
const noted = (text: string) => sql`instr(n.note, ${text}) > 0`

/** Any of the terms, as an FTS5 expression. */
const anyOf = (terms: string[]) => terms.map(quote).join(' OR ')

/**
 * The collections whose note by this user holds the folded text, as
 * `collection_id`: the note indexes find the notes when they can, the
 * notes' text decides.
 */
export function notesHolding(folded: string, user: string): SQL {
  const table =
    runes(folded) >= 3 ? 'note_fts' : isCjkWord(folded) ? 'note_cjk' : ''
  const indexed = table
    ? sql`n.id IN (SELECT rowid FROM ${sql.raw(table)}
        WHERE ${sql.raw(table)} MATCH ${quote(folded)}) AND `
    : sql``
  // `+`: the note indexes find the rows, not the user's index, which
  // would read every note of theirs.
  return sql`SELECT n.collection_id FROM note_search n
    WHERE ${table ? sql`+n.user_id` : sql`n.user_id`} = ${user}
      AND ${indexed}${noted(folded)}`
}

/**
 * The notes (`note_search` ids) holding any term of the query, scored by
 * bm25 over the note indexes; anyone's, which the caller narrows to the
 * user's. Terms neither index holds are read in the user's notes
 * themselves.
 */
function notedSQL(query: SearchQuery, user: string): SQL {
  const found: SQL[] = []
  if (query.long.length)
    found.push(sql`SELECT f.rowid AS id, bm25(f.note_fts, ${NOTE_WEIGHT}) AS score
      FROM note_fts f WHERE f.note_fts MATCH ${anyOf(query.long)}`)
  if (query.cjk.length)
    found.push(sql`SELECT p.rowid AS id, bm25(p.note_cjk, ${NOTE_WEIGHT}) AS score
      FROM note_cjk p WHERE p.note_cjk MATCH ${anyOf(query.cjk)}`)
  if (query.short.length)
    found.push(sql`SELECT n.id AS id, 0 AS score FROM note_search n
      WHERE n.user_id = ${user}
        AND (${sql.join(query.short.map(noted), sql` OR `)})`)
  return found.length === 1
    ? found[0]!
    : sql`SELECT id, sum(score) AS score
      FROM (${sql.join(found, sql` UNION ALL `)}) GROUP BY id`
}

/**
 * Tiers 2 and 3 of the rows that need their note: every term is in the
 * row's columns or its note, and not every term in its columns (the rows
 * the catalog's indexes find, which `strictSQL` keeps).
 */
function notedStrictSQL(query: SearchQuery, user: string): SQL {
  return sql`
    SELECT k.id AS rowid,
      CASE WHEN ${phraseIn(query.folded)} OR ${noted(query.folded)} THEN 2
        ELSE 3 END AS tier,
      nh.score AS score
    FROM (${notedSQL(query, user)}) nh
    CROSS JOIN note_search n ON n.id = nh.id
    CROSS JOIN catalog k ON k.collection_id = n.collection_id
    WHERE n.user_id = ${user} AND ${sql.join(
      query.terms.map((term) => sql`(${holds(term)} OR ${noted(term)})`),
      sql` AND `,
    )}
      AND NOT (${sql.join(query.terms.map(holds), sql` AND `)})`
}

/** Tier 2: the names or text of row `k` hold the whole query. */
const phraseIn = (folded: string) =>
  sql`(instr(k.search_name, ${folded}) > 0 OR instr(k.search_text, ${folded}) > 0)`

/** Rows the CJK index finds for the query's short CJK words, scored. */
const pairsSQL = (query: SearchQuery) =>
  sql`SELECT p.rowid AS rowid, bm25(p.catalog_cjk, ${WEIGHTS}) AS score
    FROM catalog_cjk p WHERE p.catalog_cjk MATCH ${query.words}`

/**
 * Rows holding every term the indexes can find, with a bm25 score. With
 * terms for both indexes, the CJK side is read once into `pairs` (a
 * `WITH` item of its own) and joined by rowid: joined directly, SQLite
 * asks the index again for every row the other side finds, and a common
 * word on each side (`music 正文`) took seconds.
 */
function candidatesSQL(query: SearchQuery, pairs: string): SQL {
  const trigrams = query.trigrams
    ? sql`SELECT f.rowid AS rowid, bm25(f.catalog_fts, ${WEIGHTS}) AS score
        FROM catalog_fts f WHERE f.catalog_fts MATCH ${query.trigrams}`
    : undefined
  if (trigrams && query.words)
    return sql`SELECT t.rowid, t.score + p.score AS score
      FROM (${trigrams}) t JOIN ${sql.raw(pairs)} p ON p.rowid = t.rowid`
  if (trigrams) return trigrams
  if (query.words) return pairsSQL(query)
  // Nothing either index can find: every row is a candidate, scored by the
  // columns that hold the query.
  return sql`SELECT k.id AS rowid, -(
      8 * (instr(k.search_name, ${query.folded}) > 0)
      + 4 * (instr(k.search_text, ${query.folded}) > 0)
      + 2 * (instr(k.search_quoted, ${query.folded}) > 0)
      + (instr(k.search_extra, ${query.folded}) > 0)) AS score
    FROM catalog k`
}

/** Tiers 1 to 3. */
function strictSQL(
  query: SearchQuery,
  pairs: string,
  notes: string | undefined,
): SQL {
  const short = query.short.map((term) => holds(term))
  return sql`
    SELECT c.rowid AS rowid,
      CASE WHEN ${nameIs(query.folded)} THEN 1
        WHEN ${phraseIn(query.folded)} THEN 2 ELSE 3 END AS tier,
      c.score AS score
    FROM (${candidatesSQL(query, pairs)}) c
    CROSS JOIN catalog k ON k.id = c.rowid
    ${short.length ? sql`WHERE ${sql.join(short, sql` AND `)}` : sql``}${
      // Nothing for anyone else: their SQL is what it was before notes.
      notes
        ? sql`
    UNION ALL ${notedStrictSQL(query, notes)}`
        : sql``
    }`
}

/**
 * How many index entries a fuzzy search may read. A query made of common
 * trigrams (`the`, `ion`) would read most of the index for little: the
 * commonest units are left out until the rest fit, and the share that must
 * match counts only those kept.
 */
export const FUZZY_POSTINGS = 60_000

/**
 * Tier 4: rows holding enough of the query's units, outside `strict`;
 * undefined when too few units are rare enough to tell anything. With
 * `notes`, a unit in a row's note counts too, once whether its columns, its
 * note or both hold it.
 */
function fuzzySQL(
  db: Executor,
  fuzzy: NonNullable<SearchQuery['fuzzy']>,
  strict: string,
  notes: string | undefined,
): SQL | undefined {
  const docs = (table: string, unit: string) =>
    db.get<{ doc: number }>(
      sql`SELECT doc FROM ${sql.raw(`${table}_terms`)} WHERE term = ${unit}`,
    )?.doc ?? 0
  const units = [
    ...fuzzy.trigrams.map((unit) => ({ unit, table: 'catalog_fts' })),
    ...fuzzy.pairs.map((unit) => ({ unit, table: 'catalog_cjk' })),
  ].map((u) => {
    const index = u.table.replace('catalog_', 'note_')
    return {
      ...u,
      index,
      docs: docs(u.table, u.unit),
      noted: notes ? docs(index, u.unit) : 0,
    }
  })
  const reads = (u: (typeof units)[number]) => u.docs + u.noted
  units.sort((a, b) => reads(a) - reads(b))
  let read = 0
  const kept = units.filter((u) => (read += reads(u)) <= FUZZY_POSTINGS)
  const min =
    kept.length === units.length
      ? fuzzy.min
      : Math.max(2, Math.ceil(kept.length * FUZZY_RATIO))
  // Units no row holds count against the query all the same.
  const held = kept.filter((u) => reads(u))
  if (held.length < min || kept.length < 3) return undefined
  if (held.every((u) => !u.noted)) {
    const rows = held.map(
      ({ unit, table }) =>
        sql`SELECT t.rowid FROM ${sql.raw(table)} t WHERE t.${sql.raw(table)} MATCH ${quote(unit)}`,
    )
    return sql`
      SELECT u.rowid AS rowid, 4 AS tier, -count(*) AS score
      FROM (${sql.join(rows, sql` UNION ALL `)}) u
      WHERE u.rowid NOT IN (SELECT rowid FROM ${sql.raw(strict)})
      GROUP BY u.rowid HAVING count(*) >= ${min}`
  }
  // Numbered, so that a unit in both a row's columns and its note counts
  // once.
  const rows = held.flatMap(({ unit, table, index, docs, noted }, i) => [
    ...(docs
      ? [
          sql`SELECT t.rowid AS rowid, ${i} AS unit FROM ${sql.raw(table)} t
            WHERE t.${sql.raw(table)} MATCH ${quote(unit)}`,
        ]
      : []),
    ...(noted
      ? [
          sql`SELECT k.id AS rowid, ${i} AS unit FROM ${sql.raw(index)} t
            CROSS JOIN note_search n ON n.id = t.rowid
            CROSS JOIN catalog k ON k.collection_id = n.collection_id
            WHERE t.${sql.raw(index)} MATCH ${quote(unit)}
              AND n.user_id = ${notes}`,
        ]
      : []),
  ])
  return sql`
    SELECT u.rowid AS rowid, 4 AS tier, -count(DISTINCT u.unit) AS score
    FROM (${sql.join(rows, sql` UNION ALL `)}) u
    WHERE u.rowid NOT IN (SELECT rowid FROM ${sql.raw(strict)})
    GROUP BY u.rowid HAVING count(DISTINCT u.unit) >= ${min}`
}

/**
 * The catalog rows a query finds, as the `WITH` clause items that define
 * `name(rowid, tier, score)`; undefined when the query folds to nothing.
 * Without `fuzzy`, only the first three tiers: what a term of the query
 * language means under OR or `-`, where near misses would only blur it.
 * With `notes`, that user's notes are searched too: only ever for their own
 * searches (`searchesNotes`).
 */
export function searchHits(
  db: Executor,
  q: string,
  name: string,
  options: SearchOptions = {},
): SearchHits | undefined {
  const notes = options.notes || undefined
  const query = parseSearch(q)
  if (!query) return undefined
  const strict = `${name}_strict`
  const pairs = `${name}_pairs`
  const strictCTE = sql.join(
    [
      ...(query.trigrams && query.words
        ? [sql`${sql.raw(pairs)} AS MATERIALIZED (${pairsSQL(query)})`]
        : []),
      sql`${sql.raw(strict)} AS MATERIALIZED (${strictSQL(query, pairs, notes)})`,
    ],
    sql`, `,
  )
  // Whether the strict tiers find few enough is settled first, so a list
  // and its count agree on it.
  const fuzzy =
    options.fuzzy !== false &&
    query.fuzzy &&
    (db.get<{ n: number }>(sql`
      WITH ${strictCTE} SELECT count(*) AS n FROM ${sql.raw(strict)}`)?.n ??
      0) < FUZZY_BELOW
      ? fuzzySQL(db, query.fuzzy, strict, notes)
      : undefined
  return {
    name,
    ctes: sql.join(
      [
        strictCTE,
        sql`${sql.raw(name)} AS MATERIALIZED (
          SELECT rowid, tier, score FROM ${sql.raw(strict)}
          ${fuzzy ? sql`UNION ALL ${fuzzy}` : sql``})`,
      ],
      sql`, `,
    ),
  }
}
