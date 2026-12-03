import { sql } from 'drizzle-orm'
import type { Executor } from '#db/client.ts'

/**
 * Quotes nest: a post's card holds the post it quotes, whose card holds
 * the one that quotes, down to this many cards under the post. Capture
 * follows the chain as deep, so each card has its saved post to show; the
 * deepest card links to its post for the rest.
 */
export const MAX_QUOTE_DEPTH = 3

/**
 * The references that nest as cards: an X quote, and the post a Telegram
 * post replies to (kept the same way). A Telegram forward names its
 * original source, never a forward in between, so it has no chain.
 */
export const QUOTE_RELATIONS = ['quoted', 'replied'] as const

/**
 * The posts a revision's root quotes or replies to, as `<entity type>\n<id>`
 * keys (`quoteKey`), so related targets can be told apart from the other
 * references (author, mentions) by what their links resolve to.
 */
export function quotedPosts(db: Executor, revisionId: string): Set<string> {
  const rows = db.all<{ kind: string; external: string }>(sql`
    SELECT e.kind, e.external_id AS external
    FROM revision_entities root
    JOIN entity_relations edge ON edge.revision_id = root.revision_id
      AND edge.source_key = root.entity_key
      AND edge.kind IN (SELECT value FROM json_each(${JSON.stringify(QUOTE_RELATIONS)}))
    JOIN revision_entities target ON target.revision_id = root.revision_id
      AND target.entity_key = edge.target_key
    JOIN entity_versions v ON v.id = target.entity_version_id
    JOIN entities e ON e.id = v.entity_id
    WHERE root.revision_id = ${revisionId} AND root.is_root = 1`)
  return new Set(rows.map((row) => `${row.kind}\n${row.external}`))
}

/** The key `quotedPosts` gives a link's target. */
export const quoteKey = (target: {
  platform: string
  kind: string
  externalId: string
}) => `${target.platform}.${target.kind}\n${target.externalId}`
