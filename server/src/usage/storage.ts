import {
  alertThresholds,
  billingAnchor,
  checkAlerts,
  type AlertThresholds,
} from './alerts.ts'
import {
  datasetLimits,
  fetchR2Usage,
  type AnalyticsOptions,
  type DatasetLimits,
} from './analytics.ts'
import {
  compositionJob,
  compositionReason,
  finishComposition,
  recordComposition,
  requestComposition,
  startComposition,
  storedComposition,
  type Composition,
  type CompositionJob,
} from './composition.ts'
import {
  billingCycle,
  cycleCost,
  type BillingCycle,
  type CycleCost,
} from './cost.ts'
import {
  localUsage,
  thumbnailUsage,
  type LocalUsage,
  type ThumbnailUsage,
} from './local.ts'
import {
  r2Days,
  recordLocal,
  recordR2,
  snapshots,
  type SnapshotDay,
} from './snapshots.ts'
import {
  dueMonday,
  reportCycle,
  reportWeek,
  sendWeeklyReport,
  weeklyDue,
} from './weekly.ts'
import type { Database } from '#db/client.ts'
import type { Logger } from '#log.ts'
import type {
  CompositionInput,
  CompositionOutput,
} from './composition-worker.ts'

/** The analytics, the local figures and the alerts are read this often. */
export const REFRESH_INTERVAL = 15 * 60_000
/** A refresh asked for on the page waits at least this long after the last. */
const MANUAL_REFRESH = 60_000
/** After a failed reading the worker waits this long before its own next. */
const COMPOSE_RETRY = 10 * 60_000

export interface StorageUsageOptions {
  db: Database
  dataDir: string
  databasePath: string
  mediaDir: string
  /** Without it there are no R2 figures. */
  cloudflare?: { accountId: string; apiToken: string }
  /** Where media goes (config's MEDIA_STORE); local when not said. */
  mediaStore?: 'local' | 'r2'
  logger: Logger
  notify: (text: string) => void
  now?: () => number
  fetch?: typeof fetch
  apiBase?: string
  /** Tests replace the worker thread. */
  readComposition?: (input: CompositionInput) => Promise<CompositionOutput>
  /**
   * Whether the composition may be read now on the worker's own account
   * (daily, or after a change); it is put off while this says no (the worker
   * passes whether it is idle). A reading the page asks for is not.
   */
  composeWhen?: () => boolean
}

/** One bucket now: its latest storage reading and the cycle's operations. */
export interface BucketUsage {
  name: string
  /** The newest day with a storage reading. */
  day: string | null
  bytes: number | null
  objects: number | null
  class_a: number
  class_b: number
}

export interface StorageReport {
  /** Null when the analytics are not configured or the last read failed. */
  r2: { fetched_at: string; buckets: BucketUsage[] } | null
  cost: CycleCost | null
  /** The billing cycle now, and the day it is counted from (null: unset). */
  billing: { anchor: string | null; cycle: BillingCycle }
  /** This machine's own: its disk, the database, the deploy's backups. */
  local: LocalUsage
  /** Where media goes: with R2, thumbnails are there once uploaded. */
  media_store: 'local' | 'r2'
  thumbnails: ThumbnailUsage
  composition: Composition | null
  /** A reading the page asked for that the worker has not finished. */
  composition_job: CompositionJob | null
  /** Every day recorded, oldest first. */
  history: SnapshotDay[]
  alerts: AlertThresholds
}

/**
 * Storage usage: R2 from Cloudflare's analytics, the server's own disk, the
 * database's composition, a daily history and the alerts on them. `tick`
 * runs from the server's minute timer and does its work every 15 minutes;
 * the composition is read in a worker thread: once a day, soon after a
 * change (see `compositionReason`), and when the page asks.
 */
export class StorageUsage {
  readonly #options: StorageUsageOptions
  readonly #now: () => number
  #limits: DatasetLimits | undefined
  #lastTick = -Infinity
  #lastAttempt = -Infinity
  /** When the analytics last answered; undefined after a failure. */
  #fetchedAt: number | undefined
  #refreshing: Promise<void> | undefined
  #composing: Promise<void> | undefined
  /** After a failed reading the worker's own readings wait until then. */
  #composeRetry = -Infinity

  constructor(options: StorageUsageOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  get db(): Database {
    return this.#options.db
  }

  get #analytics(): AnalyticsOptions | undefined {
    const { cloudflare } = this.#options
    return cloudflare
      ? {
          accountId: cloudflare.accountId,
          token: cloudflare.apiToken,
          fetch: this.#options.fetch,
          apiBase: this.#options.apiBase,
        }
      : undefined
  }

  /** The datasets' limits; unknown after a failure, tried again next time. */
  async #readLimits(
    analytics: AnalyticsOptions,
  ): Promise<DatasetLimits | undefined> {
    try {
      return await datasetLimits(analytics)
    } catch (error) {
      this.#options.logger.warn(
        { reason: error instanceof Error ? error.message : String(error) },
        'storage analytics limits unavailable; assuming 31 days',
      )
    }
  }

  /** Read the analytics into the history; a failure is logged and kept. */
  refreshR2(): Promise<void> {
    const analytics = this.#analytics
    if (!analytics) return Promise.resolve()
    this.#refreshing ??= (async () => {
      const now = this.#now()
      this.#lastAttempt = now
      try {
        this.#limits ??= await this.#readLimits(analytics)
        const usage = await fetchR2Usage(
          analytics,
          this.#limits ?? {
            maxRange: 31 * 86_400_000,
            retention: 31 * 86_400_000,
          },
          now,
        )
        recordR2(this.#options.db, usage.days, now)
        this.#fetchedAt = now
      } catch (error) {
        this.#fetchedAt = undefined
        this.#options.logger.warn(
          { reason: error instanceof Error ? error.message : String(error) },
          'storage analytics unavailable',
        )
      }
    })().finally(() => (this.#refreshing = undefined))
    return this.#refreshing
  }

  /** The billing cycle now: the anchor's, or the calendar month. */
  #cycle(): BillingCycle {
    return billingCycle(this.#now(), billingAnchor(this.#options.db))
  }

  /** The cycle's R2 bill so far, from the history; null without R2. */
  #cost(
    history: readonly SnapshotDay[],
    cycle: BillingCycle,
  ): CycleCost | null {
    if (this.#fetchedAt === undefined) return null
    return cycleCost(r2Days(history), cycle)
  }

  /** Every 15 minutes: analytics, local figures, alerts. */
  async tick(): Promise<void> {
    const now = this.#now()
    // Not awaited: it takes long, in a worker thread, and logs its failures.
    if (!this.poll() && now >= this.#composeRetry) {
      const reason = compositionReason(
        this.#options.db,
        now,
        this.#options.databasePath,
      )
      if (reason && (this.#options.composeWhen?.() ?? true))
        this.compose(reason).catch(() => {})
    }
    // Due on the minute, not with the 15-minute pace: the analytics are
    // read afresh for it, and a report that finds them unavailable says so.
    const reporting = weeklyDue(this.#options.db, now)
    if (!reporting && now - this.#lastTick < REFRESH_INTERVAL) return
    this.#lastTick = now
    await this.refreshR2()
    const { db } = this.#options
    const local = await this.#local()
    recordLocal(db, local, thumbnailUsage(db), now)
    const cycle = this.#cycle()
    const cost = this.#cost(snapshots(db, cycle.start), cycle)
    checkAlerts(
      db,
      {
        cycle: cycle.start,
        freeBytes: local.disk.free_bytes,
        dbBytes: local.database.bytes,
        ...(cost
          ? {
              r2: {
                usd: cost.usd,
                classA: cost.class_a.used,
                classB: cost.class_b.used,
              },
            }
          : {}),
      },
      this.#options.notify,
    )
    if (!reporting) return
    const monday = dueMonday(now)
    const anchor = billingAnchor(db)
    const since = [
      reportWeek(monday).before,
      reportCycle(monday, anchor).start,
    ].toSorted()[0]
    sendWeeklyReport(
      db,
      {
        now,
        history: snapshots(db, since),
        anchor,
        r2: cost !== null,
        dbBytes: local.database.bytes,
      },
      this.#options.notify,
    )
  }

  /**
   * Take up the page's request for a reading, if there is one; true when a
   * reading is under way for it or any other. Cheap: the worker calls it
   * every few seconds so the page's button does not wait for the minute.
   */
  poll(): boolean {
    if (this.#composing) return true
    const job = compositionJob(this.#options.db, this.#now())
    // One still marked running when nothing here is reading was left by a
    // worker that stopped: it is taken up again.
    if (!job) return false
    this.compose('requested', job).catch(() => {})
    return true
  }

  /** Ask for a reading now; the web process only writes this request. */
  requestComposition(): CompositionJob {
    return requestComposition(this.#options.db, this.#now())
  }

  /** Read the database's composition, unless a reading is under way. */
  compose(reason = 'requested', job?: CompositionJob): Promise<void> {
    const { db, databasePath, mediaDir, logger } = this.#options
    this.#composing ??= (async () => {
      const started = this.#now()
      if (job) startComposition(db, job)
      try {
        const composition = await recordComposition(
          db,
          { databasePath, mediaDir },
          this.#now,
          this.#options.readComposition,
        )
        logger.info(
          {
            reason,
            seconds: composition.seconds,
            ms: this.#now() - started,
            bytes: composition.total_bytes,
          },
          'database composition read',
        )
      } catch (error) {
        this.#composeRetry = this.#now() + COMPOSE_RETRY
        logger.warn({ err: error, reason }, 'database composition failed')
      } finally {
        finishComposition(db, started)
      }
    })().finally(() => (this.#composing = undefined))
    return this.#composing
  }

  #local(): Promise<LocalUsage> {
    const { db, dataDir, databasePath } = this.#options
    return localUsage({ db, dataDir, databasePath })
  }

  /**
   * Everything the page shows. The analytics are read first when they never
   * were, or when `refresh` asks and the last read is a minute old.
   */
  async report(refresh = false): Promise<StorageReport> {
    const now = this.#now()
    if (
      this.#analytics &&
      (this.#lastAttempt === -Infinity ||
        (refresh && now - this.#lastAttempt >= MANUAL_REFRESH))
    )
      await this.refreshR2()
    const { db } = this.#options
    const history = snapshots(db)
    const cycle = this.#cycle()
    const cost = this.#cost(history, cycle)
    return {
      r2:
        this.#fetchedAt === undefined
          ? null
          : {
              fetched_at: new Date(this.#fetchedAt).toISOString(),
              buckets: buckets(history, cycle),
            },
      cost,
      billing: { anchor: billingAnchor(db), cycle },
      local: await this.#local(),
      media_store: this.#options.mediaStore ?? 'local',
      thumbnails: thumbnailUsage(db),
      composition: storedComposition(db) ?? null,
      composition_job: compositionJob(db, now),
      history,
      alerts: alertThresholds(db),
    }
  }
}

/** Each bucket's latest storage reading and its operations this cycle. */
function buckets(
  history: readonly SnapshotDay[],
  cycle: BillingCycle,
): BucketUsage[] {
  const found = new Map<string, BucketUsage>()
  for (const { day, r2 } of history) {
    for (const [name, figures] of Object.entries(r2 ?? {})) {
      let bucket = found.get(name)
      if (!bucket) {
        bucket = {
          name,
          day: null,
          bytes: null,
          objects: null,
          class_a: 0,
          class_b: 0,
        }
        found.set(name, bucket)
      }
      if (figures.bytes !== null) {
        bucket.day = day
        bucket.bytes = figures.bytes
        bucket.objects = figures.objects
      }
      if (day >= cycle.start && day < cycle.end) {
        bucket.class_a += figures.class_a
        bucket.class_b += figures.class_b
      }
    }
  }
  return [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name))
}
