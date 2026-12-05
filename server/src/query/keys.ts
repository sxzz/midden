// The keys of the query language's `key:value` terms, on their own so that
// what must not load the parser (the database client's SQL functions) can
// know them too. `grammar.peggy` lists the same.
export const KEYS = [
  'from',
  'mentions',
  'quotes',
  'reposts',
  'reposted-by',
  'protected',
  'related',
  'rel',
  'is',
  'has',
  'domain',
  'lang',
  'platform',
  'since',
  'until',
  'within',
  'saved',
  'saved-since',
  'saved-until',
  'tag',
  'note',
  'folder',
  'by',
  'state',
  'type',
  'sensitive',
  // The list's order, not a condition (`sort.ts`).
  'sort',
] as const

export type Key = (typeof KEYS)[number]

/**
 * Keys that reach beyond one share, refused to its visitor whatever their
 * value: other folders, save dates, follows, what is related to a
 * collection, and an account's reposts, read from its own timeline. Tags
 * too, which answer as unknown ones.
 */
export const BEYOND_SHARE: readonly Key[] = [
  'folder',
  // Who brought it in: about the asker, and nobody behind a share.
  'by',
  'saved',
  'saved-since',
  'saved-until',
  'rel',
  'related',
  'reposted-by',
]

/**
 * Keys a share's visitor is offered: the rest but tags and `note:`, which
 * for anyone but the admin is a plain word, so it is not refused either.
 */
export const SHARE_KEYS: readonly Key[] = KEYS.filter(
  (key) => key !== 'tag' && key !== 'note' && !BEYOND_SHARE.includes(key),
)
