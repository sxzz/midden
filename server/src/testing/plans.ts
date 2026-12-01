// Query plans in tests. A test database is small and has no statistics, so
// SQLite plans it unlike production; `plannerStats` gives it statistics of
// production's size so that it chooses as there, and `plansOf` reads the
// plan of each statement a piece of code runs.
import type { Database } from '#db/client.ts'

/**
 * `sqlite_stat1` rows by table and index (`null` for the table's own row):
 * the `stat` text ANALYZE writes, the row count then rows per key prefix.
 */
export type PlannerStats = Record<string, Record<string, string>>

/**
 * About production's statistics on 2026-12-01 (rounded): enough for the
 * planner to weigh the large tables as it does there.
 */
export const PRODUCTION_STATS: PlannerStats = {
  assets: {
    sqlite_autoindex_assets_1: '640000 1',
    assets_position: '640000 4 1',
    assets_blob: '640000 15',
    assets_media: '640000 26',
  },
  captures: {
    sqlite_autoindex_captures_1: '200000 1',
    captures_collection: '200000 5 1',
    captures_finished: '200000 1',
  },
  collections: {
    sqlite_autoindex_collections_1: '110000 1',
    collections_identity: '110000 400 400 400 1',
  },
  submissions: {
    sqlite_autoindex_submissions_1: '360000 1',
    submissions_capture: '360000 2',
    submissions_parent: '356000 4',
  },
  revisions: {
    sqlite_autoindex_revisions_1: '130000 1',
    revisions_head: '130000 2 1 1',
  },
  connections: {
    sqlite_autoindex_connections_1: '2 1',
    connections_account: '2 2 2 1',
  },
  follow_edges: {
    follow_edges_follower: '41000 100 100 1',
    follow_edges_followee: '41000 60 60 1',
  },
  entities: {
    sqlite_autoindex_entities_1: '130000 1',
    entities_identity: '130000 400 400 1',
  },
  entity_versions: {
    sqlite_autoindex_entity_versions_1: '180000 1',
    entity_versions_newest: '180000 2 1 1',
  },
  source_responses: {
    sqlite_autoindex_source_responses_1: '185000 1',
    source_responses_position: '185000 2 1',
  },
  catalog: {
    sqlite_autoindex_catalog_1: '220000 1',
    catalog_observed: '220000 2 1',
    catalog_published: '220000 2 1',
    catalog_storage: '220000 10 1',
    catalog_root: '220000 1',
    catalog_post_type: '220000 110000 55000 27500 1',
  },
  library: {
    sqlite_autoindex_library_1: '220000 1',
    library_created: '220000 2 1',
  },
  revision_entities: {
    sqlite_autoindex_revision_entities_1: '600000 3 1',
    revision_entities_version: '600000 3',
  },
  entity_relations: {
    sqlite_autoindex_entity_relations_1: '400000 2 2 2 1',
    entity_relations_kind: '400000 100000 2',
  },
}

/**
 * Replace the planner's statistics with these, as ANALYZE would have
 * written them, for the connection's next statements.
 */
export function plannerStats(db: Database, stats = PRODUCTION_STATS): void {
  const client = db.$client
  // ANALYZE creates sqlite_stat1; its rows are then replaced.
  client.exec('ANALYZE')
  client.exec('DELETE FROM sqlite_stat1')
  const insert = client.prepare(
    'INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)',
  )
  for (const [table, rows] of Object.entries(stats))
    for (const [index, stat] of Object.entries(rows))
      insert.run(table, index, stat)
  // Read again by the planner.
  client.exec('ANALYZE sqlite_schema')
}

/**
 * The plans (`EXPLAIN QUERY PLAN`, one line per step) of the statements
 * `fn` runs on `db` whose SQL contains `marker`, in order.
 */
export function plansOf(
  db: Database,
  marker: string,
  fn: () => void,
): string[] {
  const client = db.$client
  const prepare = client.prepare
  const ran: { sql: string; params: unknown[] }[] = []
  client.prepare = ((query: string) => {
    const statement = prepare.call(client, query)
    if (!query.includes(marker)) return statement
    for (const method of ['all', 'get', 'run', 'iterate'] as const) {
      const original = statement[method].bind(statement) as (
        ...params: unknown[]
      ) => unknown
      Object.defineProperty(statement, method, {
        configurable: true,
        value: (...params: unknown[]) => {
          ran.push({ sql: query, params })
          return original(...params)
        },
      })
    }
    return statement
  }) as typeof client.prepare
  try {
    fn()
  } finally {
    client.prepare = prepare
  }
  return ran.map(({ sql, params }) =>
    (
      client
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(params as never[])) as { detail: string }[]
    )
      .map((row) => row.detail)
      .join('\n'),
  )
}
