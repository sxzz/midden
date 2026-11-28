import type { Database } from '#db/client.ts'

/**
 * The search indexes: the table whose rows they hold a document for, by
 * `id`, and how each is built from it. The catalog's from its search
 * columns, as the triggers of the `catalog_id` migration do per row; the
 * admin's notes' from `note_search`, as those of `note_search` do.
 */
const INDEXES = {
  catalog_fts: {
    source: 'catalog',
    columns: 'text, name, quoted, extra',
    select: `SELECT id, search_text, search_name, search_quoted, search_extra FROM catalog`,
  },
  catalog_cjk: {
    source: 'catalog',
    columns: 'text, name, quoted, extra',
    select: `SELECT id, search_words(search_text), search_words(search_name),
      search_words(search_quoted), search_words(search_extra) FROM catalog`,
  },
  note_fts: {
    source: 'note_search',
    columns: 'note',
    select: `SELECT id, note FROM note_search`,
  },
  note_cjk: {
    source: 'note_search',
    columns: 'note',
    select: `SELECT id, search_words(note) FROM note_search`,
  },
} as const

export type SearchIndex = keyof typeof INDEXES
export const SEARCH_INDEXES = Object.keys(INDEXES) as SearchIndex[]

export interface SearchIndexCheck {
  index: SearchIndex
  /** Rows of its table the index has no document for. */
  missing: number
  /** Documents of the index no row of its table has. */
  extra: number
  /** FTS5's own check of the index's structure; empty when it passed. */
  error: string
}

/**
 * Whether each index holds a document for every row of its table and for
 * no other, by id, and is sound in itself. The indexes are contentless:
 * what a document holds cannot be compared with the table, only rebuilt
 * from it. Ids that match are what a renumbering of the catalog would break.
 */
export function checkSearchIndexes(db: Database): SearchIndexCheck[] {
  const client = db.$client
  return SEARCH_INDEXES.map((index) => {
    const { source } = INDEXES[index]
    const row = client
      .prepare(
        `SELECT
          (SELECT count(*) FROM ${source} k WHERE NOT EXISTS (
            SELECT 1 FROM ${index}_docsize d WHERE d.id = k.id)) AS missing,
          (SELECT count(*) FROM ${index}_docsize d WHERE NOT EXISTS (
            SELECT 1 FROM ${source} k WHERE k.id = d.id)) AS extra`,
      )
      .get() as { missing: number; extra: number }
    let error = ''
    try {
      client.exec(`INSERT INTO ${index} (${index}) VALUES ('integrity-check')`)
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_)
    }
    return { index, missing: row.missing, extra: row.extra, error }
  })
}

export const intact = (check: SearchIndexCheck) =>
  !check.missing && !check.extra && !check.error

/** Build the indexes again from their tables, in one transaction. */
export function rebuildSearchIndexes(db: Database): void {
  db.transaction(() => {
    for (const [index, { columns, select }] of Object.entries(INDEXES))
      db.$client.exec(`
        INSERT INTO ${index} (${index}) VALUES ('delete-all');
        INSERT INTO ${index} (rowid, ${columns}) ${select};`)
  })
}

/**
 * Merge each index into one segment: smaller, and quicker to read. Writes
 * the whole index, so only offline (`cli.ts maintain`).
 */
export function optimizeSearchIndexes(db: Database): void {
  for (const index of SEARCH_INDEXES)
    db.$client.exec(`INSERT INTO ${index} (${index}) VALUES ('optimize')`)
}
