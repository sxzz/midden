// No runtime imports: `server/scripts/verify-revision-graphs.ts` runs this
// file on its own against a production copy.
import type { Payload, PayloadEntity, PayloadRelation } from './payload.ts'

/**
 * What a revision keeps of its entity graph: which entity is the root, and
 * for each entity, in the graph's order, its key, its media positions and
 * whether it is context. Everything else is stored once elsewhere: entity
 * data in `entity_versions` (through `revision_entities`), relations in
 * `entity_relations`, observed counts in `capture_metrics`. SQL reads that
 * pick an entity's media (`avatarOf`, profile changes) read the skeleton.
 */
export interface GraphSkeleton {
  root: string
  entities: Pick<PayloadEntity, 'key' | 'resource_indices' | 'context_only'>[]
}

/** A payload as a revision stores it. */
export type StoredPayload = Omit<
  Payload,
  'graph' | 'metrics' | 'metric_paths'
> & { graph?: GraphSkeleton }

/** The stored form of a payload: its graph reduced to the skeleton. */
export function storedPayload(payload: Payload): StoredPayload {
  const { graph, ...rest } = payload
  const stored: StoredPayload & Pick<Payload, 'metrics' | 'metric_paths'> = rest
  delete stored.metrics
  delete stored.metric_paths
  if (graph)
    stored.graph = {
      root: graph.root,
      entities: graph.entities.map((entity) => ({
        key: entity.key,
        ...(entity.resource_indices
          ? { resource_indices: entity.resource_indices }
          : {}),
        ...(entity.context_only ? { context_only: true } : {}),
      })),
    }
  return stored
}

/** An entity of a revision as `revision_entities` and its joins hold it. */
export interface StoredEntityRow {
  entity_key: string
  entity_id: string
  version_id: string
  kind: string
  external_id: string
  /** `entity_versions.data`, as stored. */
  data: string
}

export interface StoredRelationRow {
  source_key: string
  target_key: string
  kind: string
}

// Byte order, as the graph check sorts (`graph.ts`).
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

const relationKey = (r: PayloadRelation) => `${r.source}|${r.type}|${r.target}`

/**
 * The revision's whole payload again: its skeleton with each entity's
 * identity and data, and the relations, ordered as the graph check orders
 * them. Data equals what was captured up to the order of object keys,
 * since a version keeps the first data stored for its content hash, and
 * that hash is taken over the canonical form.
 */
export function assemblePayload(
  revisionId: string,
  stored: StoredPayload,
  entities: readonly StoredEntityRow[],
  relations: readonly StoredRelationRow[],
): Payload {
  const { graph: skeleton, ...rest } = stored
  if (!skeleton) return rest
  const byKey = new Map(entities.map((row) => [row.entity_key, row]))
  return {
    ...rest,
    graph: {
      root: skeleton.root,
      entities: skeleton.entities.map((entity) => {
        const row = byKey.get(entity.key)
        if (!row)
          throw new Error(
            `revision ${revisionId} has no stored entity ${entity.key}`,
          )
        return {
          id: row.entity_id,
          version_id: row.version_id,
          key: entity.key,
          type: row.kind,
          external_id: row.external_id,
          data: JSON.parse(row.data) as Record<string, unknown>,
          ...(entity.resource_indices
            ? { resource_indices: entity.resource_indices }
            : {}),
          ...(entity.context_only ? { context_only: true } : {}),
        }
      }),
      relations: relations
        .map((row) => ({
          source: row.source_key,
          target: row.target_key,
          type: row.kind,
        }))
        .toSorted((a, b) => compare(relationKey(a), relationKey(b))),
    },
  }
}
