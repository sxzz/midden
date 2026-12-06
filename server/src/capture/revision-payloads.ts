import { sql } from 'drizzle-orm'
import {
  assemblePayload,
  type StoredEntityRow,
  type StoredPayload,
  type StoredRelationRow,
} from './graph-skeleton.ts'
import type { Executor } from '#db/client.ts'
import type { Payload } from './payload.ts'

/**
 * Whole payloads of these revisions, their graphs filled in from the
 * entity tables (see `graph-skeleton.ts`): two queries for all of them.
 * `payload` is the stored column, parsed or not.
 */
export function revisionPayloads(
  db: Executor,
  revisions: readonly { id: string; payload: unknown }[],
): Map<string, Payload> {
  const stored = revisions.map((revision) => ({
    id: revision.id,
    payload: (typeof revision.payload === 'string'
      ? JSON.parse(revision.payload)
      : revision.payload) as StoredPayload,
  }))
  const ids = JSON.stringify(
    stored.filter((r) => r.payload.graph).map((r) => r.id),
  )
  const entities = new Map<string, StoredEntityRow[]>()
  const relations = new Map<string, StoredRelationRow[]>()
  if (ids !== '[]') {
    for (const row of db.all<StoredEntityRow & { revision_id: string }>(sql`
      SELECT re.revision_id, re.entity_key, re.entity_version_id AS version_id,
        v.entity_id, e.kind, e.external_id, v.data
      FROM json_each(${ids}) w
      JOIN revision_entities re ON re.revision_id = w.value
      JOIN entity_versions v ON v.id = re.entity_version_id
      JOIN entities e ON e.id = v.entity_id`)) {
      const list = entities.get(row.revision_id)
      if (list) list.push(row)
      else entities.set(row.revision_id, [row])
    }
    for (const row of db.all<StoredRelationRow & { revision_id: string }>(sql`
      SELECT r.revision_id, r.source_key, r.target_key, r.kind
      FROM json_each(${ids}) w
      JOIN entity_relations r ON r.revision_id = w.value`)) {
      const list = relations.get(row.revision_id)
      if (list) list.push(row)
      else relations.set(row.revision_id, [row])
    }
  }
  return new Map(
    stored.map((r) => [
      r.id,
      assemblePayload(
        r.id,
        r.payload,
        entities.get(r.id) ?? [],
        relations.get(r.id) ?? [],
      ),
    ]),
  )
}

/** One revision's whole payload; see `revisionPayloads`. */
export function revisionPayload(
  db: Executor,
  revision: { id: string; payload: unknown },
): Payload {
  return revisionPayloads(db, [revision]).get(revision.id)!
}
