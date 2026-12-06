import { sql } from 'drizzle-orm'
import {
  captureAssets,
  ignoredPaths,
  revisionDigest,
} from '#capture/finalize.ts'
import { canonicalJson } from '#capture/json.ts'
import { metricKey, type Payload } from '#capture/payload.ts'
import { revisionPayloads } from '#capture/revision-payloads.ts'
import { PINNED_POSTS } from '#platforms/listing.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { StoredPayload } from '#capture/graph-skeleton.ts'

const live = new Set<CaptureContext>()
// Whole payloads by the stored JSON written for them (`setup.ts` wraps
// `storedPayload`). Revisions of different posts can store the same
// skeleton, so each holds every payload written as it.
const written = new Map<string, Payload[]>()

/** Have `checkRevisionGraphs` look at this context's revisions. */
export function trackRevisions(ctx: CaptureContext): void {
  live.add(ctx)
}

/** Remember the whole payload a revision was written from. */
export function rememberWritten(stored: StoredPayload, whole: Payload): void {
  const key = JSON.stringify(stored)
  const list = written.get(key)
  if (list) list.push(structuredClone(whole))
  else written.set(key, [structuredClone(whole)])
}

function graphForm(payload: Payload) {
  const graph = payload.graph
  return (
    graph &&
    canonicalJson({
      root: graph.root,
      entities: graph.entities.map(({ id: _id, version_id: _v, ...e }) => e),
      relations: graph.relations.map((r) => [r.source, r.type, r.target]),
    })
  )
}

/**
 * Revisions whose graph, put back together from the entity tables, differs
 * from the one they were written from, or gives other hashes with the
 * media as they are now. Finalize compares the next capture with the newest
 * revision this way, so a different hash would make every unchanged capture
 * a new revision. The written side uses the count paths it recorded, as
 * finalize did before the graph was kept apart.
 */
function wholeDifferences(
  ctx: CaptureContext,
  adapterId: string,
  whole: Payload,
  rebuilt: Payload,
  states: ReturnType<typeof captureAssets>,
): string[] {
  const out: string[] = []
  if (graphForm(rebuilt) !== graphForm(whole)) out.push('graph')
  const context = new Set(
    (whole.graph?.entities ?? []).filter((e) => e.context_only).map(metricKey),
  )
  const before = ignoredPaths(ctx.platforms, adapterId, whole.metric_paths)
  const now = ignoredPaths(ctx.platforms, adapterId)
  const root = whole.graph?.entities.find((e) => e.key === whole.graph!.root)
  const pinned = (paths: Record<string, string[]>) =>
    root
      ? { ...paths, [root.type]: [...(paths[root.type] ?? []), PINNED_POSTS] }
      : paths
  for (const [what, a, b, view] of [
    ['content', before, now, false],
    ['pinned', pinned(before), pinned(now), false],
    ['view', before, now, true],
  ] as const)
    if (
      revisionDigest(whole, states, context, a, view) !==
      revisionDigest(rebuilt, states, context, b, view)
    )
      out.push(what)
  return out
}

export function revisionGraphMismatches(ctx: CaptureContext): {
  checked: number
  mismatches: string[]
} {
  const rows = ctx.db.all<{
    id: string
    payload: string
    capture_id: string
    adapter_id: string
  }>(sql`
    SELECT r.id, r.payload, r.capture_id, c.adapter_id
    FROM revisions r JOIN captures c ON c.id = r.capture_id`)
  const payloads = revisionPayloads(ctx.db, rows)
  const out: string[] = []
  let checked = 0
  for (const row of rows) {
    const candidates = written.get(row.payload)
    // Rows a test wrote by hand.
    if (!candidates) continue
    checked++
    const rebuilt = payloads.get(row.id)!
    const states = captureAssets(ctx.db, row.capture_id)
    const differences = candidates.map((whole) =>
      wholeDifferences(ctx, row.adapter_id, whole, rebuilt, states),
    )
    // The one it was written from is the one that matches best.
    const best = differences.toSorted((a, b) => a.length - b.length)[0]!
    out.push(...best.map((what) => `${row.id} ${what}`))
  }
  return { checked, mismatches: out }
}

/** Check, then forget, every context tracked since the last call. */
export function checkRevisionGraphs(): string[] {
  const out: string[] = []
  for (const ctx of live)
    if (ctx.db.$client.isOpen)
      out.push(...revisionGraphMismatches(ctx).mismatches)
  live.clear()
  written.clear()
  return out
}
