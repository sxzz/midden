// The worker writes down the capture records that have finished
// (`record-summaries.ts`): in a sweep every few seconds it counts each
// finished record that has no summary, whose summary no longer matches the
// record's own rows, or that is older than `SUMMARY_MAX_AGE`, newest first,
// until a time budget is spent.
//
// Counting a large record takes a few hundred milliseconds, so it reads in
// a DEFERRED transaction, which holds no lock against the web process's
// writes. Writing the count down is a short IMMEDIATE transaction after it,
// only if no other connection committed in between (`PRAGMA data_version`
// is what it was in the read snapshot): a write of the web process's that
// dropped the summary (a retry, a deletion) or changed the record would
// otherwise be covered by a count from before it. Such a record is left to
// the next sweep, which counts it again.
//
// A record that is not done is left alone (the read counts it live, and the
// read thread keeps it for a few seconds); it is looked at again after
// `NOT_DONE_WAIT`. The same sweep is the backfill: a deployment that adds
// summaries has them written within a few sweeps, newest first.
import { performance } from 'node:perf_hooks'
import { desc, eq, ne, sql } from 'drizzle-orm'
import { submissions, updates } from '#db/schema.ts'
import { isAppError } from '#errors.ts'
import { settleProgress, withoutProgressWrites } from './progress.ts'
import {
  detailKey,
  dropOrphanSummaries,
  dropSummaries,
  storeSummary,
  SUMMARY_MAX_AGE,
  summaryStamps,
} from './record-summaries.ts'
import {
  countRecordDetail,
  recordRows,
  rowStamp,
  toRecords,
  type CaptureRecord,
} from './records.ts'
import {
  countUpdateDetail,
  countUpdates,
  loadUpdate,
  savedTargets,
  updateStamp,
} from './updates.ts'
import type { Database, Executor, Transaction } from '#db/client.ts'
import type { CaptureContext } from './context.ts'

/**
 * How long a sweep may count: short, as it holds up the worker's event loop
 * (and its status, written every two seconds) meanwhile.
 */
export const SWEEP_BUDGET = 500
/** How many of the newest updates and requests a sweep looks at. */
const SCAN = 2000
const REQUEST_SCAN = 200
/** How long before a record found not done is counted again. */
export const NOT_DONE_WAIT = 30_000

const looked = new WeakMap<CaptureContext, Map<string, number>>()

/** Which commits of other connections this one has seen. */
const dataVersion = (db: Executor) =>
  db.get<{ data_version: number }>(sql`PRAGMA data_version`)!.data_version

interface Counted {
  /** The record's stamp, the record, and its detail when it is done. */
  stamp: string
  record: CaptureRecord
  detail?: CaptureRecord
  /** The data version of the snapshot it was counted in. */
  version: number
}

/**
 * Count in one read snapshot, without settling progress (which writes):
 * undefined when the record went meanwhile.
 */
function countRead(
  db: Database,
  count: (rx: Transaction) => Omit<Counted, 'version'> | undefined,
): Counted | undefined {
  try {
    return withoutProgressWrites(() =>
      db.transaction(
        (rx) => {
          const counted = count(rx)
          // The snapshot starts at the first read, which has happened by
          // now; the version stays the snapshot's until it ends.
          return counted && { ...counted, version: dataVersion(rx) }
        },
        { behavior: 'deferred' },
      ),
    )
  } catch (error) {
    if (isAppError(error, 'not_found')) return
    throw error
  }
}

/**
 * Write in a short IMMEDIATE transaction, unless another connection
 * committed since the snapshot `version` was read in; whether it wrote.
 */
function writeIfUnchanged(
  db: Database,
  version: number,
  write: (tx: Transaction) => void,
): boolean {
  return db.transaction((tx) => {
    if (dataVersion(tx) !== version) return false
    write(tx)
    return true
  })
}

/** One sweep; returns how many records it wrote down. */
export function refreshSummaries(
  ctx: CaptureContext,
  options: { budgetMs?: number } = {},
): number {
  const { db } = ctx
  const now = ctx.now?.() ?? Date.now()
  const deadline = performance.now() + (options.budgetMs ?? SWEEP_BUDGET)
  const notDone = looked.get(ctx) ?? new Map<string, number>()
  looked.set(ctx, notDone)
  const due = (id: string, stored: { computedAt: number } | undefined) =>
    !(notDone.get(id)! > now - NOT_DONE_WAIT) &&
    (!stored || now - stored.computedAt > SUMMARY_MAX_AGE)
  let written = 0
  /**
   * Write down what was counted, or drop a summary that was there of a
   * record not done; whether it could (no other commit came in between).
   */
  const writeDown = (id: string, counted: Counted, found: boolean) => {
    if (!counted.record.done) {
      if (
        found &&
        !writeIfUnchanged(db, counted.version, (tx) => dropSummaries(tx, [id]))
      )
        return
      notDone.set(id, now)
      return
    }
    const done = writeIfUnchanged(db, counted.version, (tx) => {
      storeSummary(tx, id, counted.stamp, counted.record, now)
      storeSummary(tx, detailKey(id), counted.stamp, counted.detail!, now)
    })
    if (!done) return
    notDone.delete(id)
    written++
  }

  // Updates, by the columns their stamp reads.
  const rows = db
    .select({
      id: updates.id,
      target: updates.target,
      targetId: updates.targetId,
      state: updates.state,
      position: updates.position,
      skipped: updates.skipped,
      error: updates.error,
      pausedAt: updates.pausedAt,
    })
    .from(updates)
    .where(ne(updates.state, 'running'))
    .orderBy(desc(updates.createdAt), desc(updates.id))
    .limit(SCAN)
    .all()
  const saved = savedTargets(db, rows)
  const stored = summaryStamps(
    db,
    rows.map((row) => row.id),
  )
  // Counts read the progress last settled, so it is settled first, once.
  let settled = false
  for (const row of rows) {
    if (performance.now() > deadline) return written
    const found = stored.get(row.id)
    const stamp = updateStamp(row, saved.has(row.id))
    if (
      found?.stamp === stamp
        ? !due(row.id, found)
        : notDone.get(row.id)! > now - NOT_DONE_WAIT
    )
      continue
    if (!settled) {
      settleProgress(db)
      settled = true
    }
    const counted = countRead(db, (rx) => {
      const update = loadUpdate(rx, row.id)
      const isSaved = savedTargets(rx, [update]).has(row.id)
      const [record] = countUpdates(rx, [update])
      return {
        stamp: updateStamp(update, isSaved),
        record: record!,
        detail: record!.done
          ? countUpdateDetail(rx, update, isSaved, record)
          : undefined,
      }
    })
    if (counted) writeDown(row.id, counted, !!found)
  }

  // The newest requests' records.
  const requests = recordRows(db, undefined, REQUEST_SCAN)
  const requestStored = summaryStamps(
    db,
    requests.map((row) => row.submission.id),
  )
  for (const row of requests) {
    if (performance.now() > deadline) return written
    const id = row.submission.id
    const found = requestStored.get(id)
    if (
      found?.stamp === rowStamp(row)
        ? !due(id, found)
        : notDone.get(id)! > now - NOT_DONE_WAIT
    )
      continue
    const counted = countRead(db, (rx) => {
      const [fresh] = recordRows(rx, eq(submissions.id, id), 1)
      if (!fresh) return
      const [record] = toRecords(rx, [fresh])
      return {
        stamp: rowStamp(fresh),
        record: record!,
        detail: record!.done ? countRecordDetail(rx, fresh, record) : undefined,
      }
    })
    if (counted) writeDown(id, counted, !!found)
  }
  dropOrphanSummaries(db)
  return written
}
