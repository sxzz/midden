/**
 * R2 Standard prices and the free tier per billing cycle, from
 * https://developers.cloudflare.com/r2/pricing/ (read 2026-11-26). Egress is
 * free. A GB is 10^9 bytes, as in Cloudflare's R2 pricing calculator; the
 * pricing page does not say.
 */
export const R2_PRICES = {
  storage: { usdPerUnit: 0.015, free: 10 },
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

/**
 * One line of the bill. Storage is charged in proportion to what is used;
 * operations are charged per million started, so a billable count of 1 costs
 * the whole million (the bill shows 17.53k billable Class A as $4.50).
 */
function item(used: number, free: number, usdPerUnit: number): CostItem {
  const billable = Math.max(0, used - free)
  return { used, free, billable, usd: billable * usdPerUnit }
}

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
 * 32 of them billable at $0.015). The free tier is the cycle's, taken off
 * what has accrued. Days outside the cycle are ignored.
 */
export function cycleCost(
  days: readonly R2Day[],
  cycle: BillingCycle,
): CycleCost {
  const own = days.filter((d) => d.day >= cycle.start && d.day < cycle.end)
  const gbMonths =
    own.reduce((sum, d) => sum + d.bytes, 0) /
    R2_PRICES.bytesPerGB /
    cycle.length
  const classA = own.reduce((sum, d) => sum + d.classA, 0)
  const classB = own.reduce((sum, d) => sum + d.classB, 0)
  const storage = item(
    gbMonths,
    R2_PRICES.storage.free,
    R2_PRICES.storage.usdPerUnit,
  )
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
