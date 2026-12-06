// Check, read-only, that every revision's graph can be put back together
// from the entity tables before the `revision_graph_skeleton` migration
// drops it from the payload: for each revision with a whole graph, the one
// `assemblePayload` makes from `storedPayload` and the tables must equal it
// (entity data up to the order of object keys), and its counts must equal
// those of its capture in `capture_metrics`. Prints only counts and ids.
//
//   node scripts/verify-revision-graphs.ts <database> [batch=500] [pause=20]
//
// Safe on the live database: it opens it read-only and reads in short
// transactions of `batch` revisions, `pause` ms apart, so it holds back no
// checkpoint for long. It needs nothing but Node and the file beside it:
// copy `scripts/verify-revision-graphs.ts` and `src/capture/graph-skeleton.ts`
// keeping their relative paths. The two queries match
// `capture/revision-payloads.ts`.
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  assemblePayload,
  storedPayload,
  type StoredEntityRow,
  type StoredRelationRow,
} from '../src/capture/graph-skeleton.ts'
import type { Payload, PayloadRelation } from '../src/capture/payload.ts'

const [file, batchArg, pauseArg] = process.argv.slice(2)
if (!file) {
  console.error(
    'usage: verify-revision-graphs.ts <database> [batch=500] [pause=20]',
  )
  process.exit(2)
}
const BATCH = Number(batchArg ?? 500)
const PAUSE = Number(pauseArg ?? 20)

const db = new DatabaseSync(file, { readOnly: true })

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).toSorted())
      out[key] = sortKeys((value as Record<string, unknown>)[key])
    return out
  }
  return value
}
const canonical = (value: unknown) => JSON.stringify(sortKeys(value))

const KNOWN_ENTITY_FIELDS = new Set([
  'id',
  'version_id',
  'key',
  'type',
  'external_id',
  'data',
  'resource_indices',
  'context_only',
])

const counts: Record<string, number> = {}
const examples: Record<string, string[]> = {}
function count(what: string, id?: string) {
  counts[what] = (counts[what] ?? 0) + 1
  if (!id) return
  const list = (examples[what] ??= [])
  if (list.length < 10) list.push(id)
}

const revisionsAfter = db.prepare(`
  SELECT rowid, id, capture_id, payload FROM revisions
  WHERE rowid > ? ORDER BY rowid LIMIT ?`)
const entitiesOf = db.prepare(`
  SELECT re.revision_id, re.entity_key, re.entity_version_id AS version_id,
    v.entity_id, e.kind, e.external_id, v.data
  FROM json_each(?) w
  JOIN revision_entities re ON re.revision_id = w.value
  JOIN entity_versions v ON v.id = re.entity_version_id
  JOIN entities e ON e.id = v.entity_id`)
const relationsOf = db.prepare(`
  SELECT r.revision_id, r.source_key, r.target_key, r.kind
  FROM json_each(?) w
  JOIN entity_relations r ON r.revision_id = w.value`)
const metricsOf = db.prepare(`
  SELECT m.capture_id, m.metrics FROM json_each(?) w
  JOIN capture_metrics m ON m.capture_id = w.value`)

function group<T extends { revision_id: string }>(rows: T[]) {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const list = out.get(row.revision_id)
    if (list) list.push(row)
    else out.set(row.revision_id, [row])
  }
  return out
}

function check(
  id: string,
  payload: Payload,
  entityRows: StoredEntityRow[],
  relationRows: StoredRelationRow[],
) {
  const graph = payload.graph!
  for (const key of Object.keys(graph))
    if (!['root', 'entities', 'relations'].includes(key))
      count('graph_unknown_field', id)
  if (entityRows.length !== graph.entities.length)
    count('entity_rows_count_differs', id)
  let rebuilt: Payload
  try {
    rebuilt = assemblePayload(
      id,
      storedPayload(payload),
      entityRows,
      relationRows,
    )
  } catch {
    count('entity_row_missing', id)
    return false
  }
  let same = true
  const differs = (what: string) => {
    count(what, id)
    same = false
  }
  const { graph: _graph, metrics: _m, metric_paths: _p, ...rest } = payload
  const { graph: rebuiltGraph, ...rebuiltRest } = rebuilt
  if (JSON.stringify(rest) !== JSON.stringify(rebuiltRest))
    differs('payload_fields_differ')
  if (rebuiltGraph!.root !== graph.root) differs('root_differs')
  graph.entities.forEach((entity, i) => {
    const other = rebuiltGraph!.entities[i]!
    for (const key of Object.keys(entity))
      if (!KNOWN_ENTITY_FIELDS.has(key)) count('entity_unknown_field', id)
    if (other.key !== entity.key) differs('entity_order_differs')
    if (entity.id !== undefined && other.id !== entity.id)
      differs('entity_id_differs')
    if (entity.version_id === undefined) count('entity_without_version_id')
    else if (other.version_id !== entity.version_id)
      differs('version_id_differs')
    if (other.type !== entity.type || other.external_id !== entity.external_id)
      differs('identity_differs')
    if (
      JSON.stringify(other.resource_indices) !==
        JSON.stringify(entity.resource_indices) ||
      !!other.context_only !== !!entity.context_only
    )
      differs('skeleton_differs')
    if (JSON.stringify(other.data) === JSON.stringify(entity.data))
      count('data_exact')
    else if (canonical(other.data) === canonical(entity.data))
      count('data_key_order_only')
    else differs('data_differs')
  })
  // Older payloads wrote a relation's fields in another order.
  const sequence = (list: PayloadRelation[]) =>
    JSON.stringify(list.map((r) => [r.source, r.type, r.target]))
  if (sequence(rebuiltGraph!.relations) !== sequence(graph.relations)) {
    const set = (list: PayloadRelation[]) =>
      JSON.stringify(
        list.map((r) => `${r.source}|${r.type}|${r.target}`).toSorted(),
      )
    if (set(rebuiltGraph!.relations) === set(graph.relations))
      differs('relations_order_differs')
    else differs('relations_differ')
  }
  return same
}

const started = performance.now()
let after = 0
for (;;) {
  db.exec('BEGIN')
  let last: number | undefined
  try {
    const rows = revisionsAfter.all(after, BATCH) as {
      rowid: number
      id: string
      capture_id: string
      payload: string
    }[]
    if (!rows.length) break
    last = rows.at(-1)!.rowid
    const parsed = rows.map((row) => ({
      ...row,
      payload: JSON.parse(row.payload) as Payload,
    }))
    const withGraph = parsed.filter((row) => row.payload.graph)
    const ids = JSON.stringify(withGraph.map((row) => row.id))
    const entities = group(
      entitiesOf.all(ids) as (StoredEntityRow & { revision_id: string })[],
    )
    const relations = group(
      relationsOf.all(ids) as (StoredRelationRow & { revision_id: string })[],
    )
    const metrics = new Map(
      (
        metricsOf.all(
          JSON.stringify(
            parsed.filter((r) => r.payload.metrics).map((r) => r.capture_id),
          ),
        ) as { capture_id: string; metrics: string }[]
      ).map((row) => [row.capture_id, JSON.parse(row.metrics)]),
    )
    for (const row of parsed) {
      count('revisions')
      if (row.payload.metrics) {
        const stored = metrics.get(row.capture_id)
        if (stored === undefined) count('metrics_without_row', row.id)
        else if (canonical(stored) === canonical(row.payload.metrics))
          count('metrics_same')
        else count('metrics_differ', row.id)
      }
      if (row.payload.graph)
        count(
          check(
            row.id,
            row.payload,
            entities.get(row.id) ?? [],
            relations.get(row.id) ?? [],
          )
            ? 'rebuilt_equal'
            : 'rebuilt_differs',
        )
      else {
        if (entities.has(row.id)) count('entity_rows_without_graph', row.id)
        count('without_graph')
      }
    }
  } finally {
    db.exec('COMMIT')
  }
  after = last!
  if (PAUSE) await sleep(PAUSE)
}
console.log(
  JSON.stringify(
    {
      seconds: Math.round((performance.now() - started) / 1000),
      counts,
      examples,
    },
    null,
    1,
  ),
)
