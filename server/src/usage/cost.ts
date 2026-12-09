/**
 * R2 Standard prices and the free tier per billing cycle, from
 * https://developers.cloudflare.com/r2/pricing/ (read 2026-11-26). Egress is
 * free. A GB is 10^9 bytes, as in Cloudflare's R2 pricing calculator; the
 * pricing page does not say.
 *
 * Storage is priced per UTC day, in USD per GB-month: each rate applies from
 * its day until the next one's. The 2027 rise reaches subscriptions started
 * before 2027 on 2027-03-15 (newer ones pay it from the start); this
 * deployment's is such a subscription, so the date is fixed here.
 */
export const R2_PRICES = {
  storage: {
    rates: [
      { from: '0000-01-01', usdPerUnit: 0.015 },
      { from: '2027-03-15', usdPerUnit: 0.0185 },
    ],
    free: 10,
  },
  classA: { usdPerMillion: 4.5, free: 1_000_000 },
  classB: { usdPerMillion: 0.36, free: 10_000_000 },
  bytesPerGB: 1e9,
} as const

// Operation classes as the pricing page lists them, by the `actionType` the
// analytics report.
const CLASS_A = new Set([
  'ListBuckets',
  'PutBucket',
  'ListObjects',
  'PutObject',
  'CopyObject',
  'CompleteMultipartUpload',
  'CreateMultipartUpload',
  'LifecycleStorageTierTransition',
  'ListMultipartUploads',
  'UploadPart',
  'UploadPartCopy',
  'ListParts',
  'PutBucketEncryption',
  'PutBucketCors',
  'PutBucketLifecycleConfiguration',
])
const CLASS_B = new Set([
  'HeadBucket',
  'HeadObject',
  'GetObject',
  'UsageSummary',
  'GetBucketEncryption',
  'GetBucketLocation',
  'GetBucketCors',
  'GetBucketLifecycleConfiguration',
])
const FREE = new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload'])
// Names the page does not list follow its pattern: reads and heads are
// Class B, deletes and aborts are free, anything else that changes or lists
// is Class A, so nothing billable goes uncounted.
const B_PATTERN = /^(?:Get|Head)/
const FREE_PATTERN = /^(?:Delete|Abort)/

export type OperationClass = 'a' | 'b' | 'free'

export function operationClass(actionType: string): OperationClass {
  if (CLASS_A.has(actionType)) return 'a'
  if (CLASS_B.has(actionType)) return 'b'
  if (FREE.has(actionType)) return 'free'
  if (B_PATTERN.test(actionType)) return 'b'
  if (FREE_PATTERN.test(actionType)) return 'free'
  return 'a'
}

/** One item of the bill: how much was used, the free part, and the rest. */
export interface CostItem {
  used: number
  free: number
  billable: number
  usd: number
}

export interface CycleCost {
  /** First day of the billing cycle, YYYY-MM-DD, UTC. */
  start: string
  /** The day the next cycle starts (this one's last day is the day before). */
  end: string
  /** Days of the cycle with R2 figures. */
  days: number
  /** In GB-months. */
  storage: CostItem
  class_a: CostItem
  class_b: CostItem
  usd: number
}

/** A day's R2 figures across every bucket. */
export interface R2Day {
  /** YYYY-MM-DD, UTC. */
  day: string
  /** Peak storage that day, in bytes. */
  bytes: number
  classA: number
  classB: number
}

const DAY = 86_400_000
/** R2 bills in consecutive periods of this many days from the subscription. */
export const CYCLE_DAYS = 30

/** A billing period of whole UTC days: `start` through the day before `end`. */
export interface BillingCycle {
  start: string
  end: string
  /** The cycle's length in days; storage is averaged over it. */
  length: number
  /** Whether it follows the set anchor; otherwise it is a calendar month. */
  anchored: boolean
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY
const dayOf = (number: number) =>
  new Date(number * DAY).toISOString().slice(0, 10)

/**
 * The billing cycle `now` falls in. With an anchor (a day a cycle started,
 * in the past or the future) cycles are consecutive periods of 30 days
 * counted from it, half-open: one that starts on 11-21 runs through 12-20
 * and the next starts on 12-21, which is how Cloudflare shows "November 21 –
 * December 21". Without one the calendar month stands in, so the figures
 * are only right for an account whose cycle happens to be the month.
 */
export function billingCycle(
  now: number,
  anchor?: string | null,
): BillingCycle {
  const today = Math.floor(now / DAY)
  if (anchor) {
    const first =
      dayNumber(anchor) +
      Math.floor((today - dayNumber(anchor)) / CYCLE_DAYS) * CYCLE_DAYS
    return {
      start: dayOf(first),
      end: dayOf(first + CYCLE_DAYS),
      length: CYCLE_DAYS,
      anchored: true,
    }
  }
  const at = new Date(today * DAY)
  const start = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)
  const end = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)
  return {
    start: dayOf(start / DAY),
    end: dayOf(end / DAY),
    length: (end - start) / DAY,
    anchored: false,
  }
}

/** The storage rate on a day (YYYY-MM-DD, UTC), in USD per GB-month. */
export function storageRate(day: string): number {
  return R2_PRICES.storage.rates.findLast((rate) => rate.from <= day)!
    .usdPerUnit
}

/**
 * The storage line of the bill, charged in proportion to what is used, each
 * day's GB-months at that day's rate. The free tier comes off the earliest
 * days first, so in a cycle that spans a price change it covers the days at
 * the older rate.
 */
function storageItem(days: readonly R2Day[], length: number): CostItem {
  const { free } = R2_PRICES.storage
  let used = 0
  let usd = 0
  for (const { day, bytes } of days.toSorted((a, b) =>
    a.day.localeCompare(b.day),
  )) {
    const gbMonths = bytes / R2_PRICES.bytesPerGB / length
    const billable = Math.max(0, Math.min(gbMonths, used + gbMonths - free))
    used += gbMonths
    usd += billable * storageRate(day)
  }
  return { used, free, billable: Math.max(0, used - free), usd }
}

/**
 * Operations are charged per million started, so a billable count of 1
 * costs the whole million (the bill shows 17.53k billable Class A as $4.50).
 */

function operations(used: number, free: number, usdPerMillion: number) {
  const billable = Math.max(0, used - free)
  return {
    used,
    free,
    billable,
    usd: Math.ceil(billable / 1e6) * usdPerMillion,
  }
}

/**
 * The cycle's R2 bill so far. Storage is billed in GB-months, the average
 * of each day's peak over the cycle: a day adds its peak divided by the
 * cycle's length, so the amount grows through the cycle and reaches the
 * average on its last day (the bill's 41.91 GB-months is such an average,
 * 32 of them billable at $0.015). Each day is priced at its own rate (see
 * `storageItem`); the free tier is the cycle's, taken off what has accrued.
 * Days outside the cycle are ignored.
 */
export function cycleCost(
  days: readonly R2Day[],
  cycle: BillingCycle,
): CycleCost {
  const own = days.filter((d) => d.day >= cycle.start && d.day < cycle.end)
  const classA = own.reduce((sum, d) => sum + d.classA, 0)
  const classB = own.reduce((sum, d) => sum + d.classB, 0)
  const storage = storageItem(own, cycle.length)
  const a = operations(
    classA,
    R2_PRICES.classA.free,
    R2_PRICES.classA.usdPerMillion,
  )
  const b = operations(
    classB,
    R2_PRICES.classB.free,
    R2_PRICES.classB.usdPerMillion,
  )
  return {
    start: cycle.start,
    end: cycle.end,
    days: own.length,
    storage,
    class_a: a,
    class_b: b,
    usd: storage.usd + a.usd + b.usd,
  }
}
