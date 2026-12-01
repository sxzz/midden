// How the web app writes times, in the browser's time zone. One place so every
// page reads the same: the clock alone today, yesterday or MM-DD with the clock,
// relative minutes, full date and time.
// Durations (elapsed or remaining) are a separate thing: `duration`.

/** A time as the API gives it (ISO), as epoch ms, or a Date. */
export type TimeValue = string | number | Date | null | undefined

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Within this far, past or future, a time reads as relative (e.g. 3 minutes ago). */
export const RELATIVE_WITHIN = 10 * MINUTE

// A bare calendar day, as day buckets are written: no time, so no zone.
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** The value as a Date, or nothing when it is missing or unreadable. */
export function toDate(value: TimeValue): Date | undefined {
  if (value == null || value === '') return
  if (typeof value === 'string') {
    const day = CALENDAR_DAY.exec(value)
    // `new Date('2026-11-27')` is UTC midnight, the day before west of UTC.
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
  }
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d : undefined
}

// An ISO time that names its zone, as the API sends them (…Z, …+09:00).
const ZONED_ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/

/**
 * The value for `<time datetime>`: a zoned ISO time or a calendar day as
 * given, anything else as its UTC ISO time.
 */
export function isoTime(value: TimeValue): string {
  if (
    typeof value === 'string' &&
    (CALENDAR_DAY.test(value) || ZONED_ISO.test(value)) &&
    toDate(value)
  )
    return value
  return toDate(value)?.toISOString() ?? ''
}

const pad = (n: number) => String(n).padStart(2, '0')
const startOfDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** Calendar days from today to the value's day: -1 yesterday, 1 tomorrow. */
function dayOffset(d: Date, now: Date) {
  return Math.round((startOfDay(d) - startOfDay(now)) / DAY)
}

const NEAR_DAYS: Record<number, string> = { [-1]: '昨天', 0: '今天', 1: '明天' }

/**
 * The day alone: today, yesterday, tomorrow, MM-DD, or YYYY-MM-DD in another
 * year. Standing alone it names today; with a clock (`shortTime`) today goes
 * without saying.
 */
export function shortDay(value: TimeValue, now: Date = new Date()): string {
  const d = toDate(value)
  if (!d) return ''
  const near = NEAR_DAYS[dayOffset(d, now)]
  if (near) return near
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`
}

/** The clock alone, 24-hour: 03:29, or 03:29:12 with seconds. */
export function clockTime(value: TimeValue, seconds = false): string {
  const d = toDate(value)
  if (!d) return ''
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return seconds ? `${time}:${pad(d.getSeconds())}` : time
}

/**
 * How near the value is, within ten minutes either way (seconds or minutes ago/from now).
 * Nothing further out, where the clock reads better.
 */
export function relativeTime(
  value: TimeValue,
  now: Date = new Date(),
): string | undefined {
  const d = toDate(value)
  if (!d) return
  const diff = +d - +now
  const distance = Math.abs(diff)
  if (distance >= RELATIVE_WITHIN) return
  const side = diff > 0 ? '后' : '前'
  if (distance < MINUTE)
    return `${Math.max(1, Math.round(distance / SECOND))}秒${side}`
  return `${Math.floor(distance / MINUTE)}分钟${side}`
}

export interface ShortTimeOptions {
  now?: Date
  /** HH:mm:ss, where the second matters: capture records, jobs, logs. */
  seconds?: boolean
  /** The clock without its day, for a row under a heading that names it. */
  day?: boolean
}

const ENDS_IN_DIGIT = /\d$/

/**
 * A compact time: relative within ten minutes, else HH:MM alone today,
 * yesterday/tomorrow with HH:MM, MM-DD HH:MM, or YYYY-MM-DD HH:MM. Only two
 * numeric parts get a space between them; the browser spaces Chinese from
 * digits.
 */
export function shortTime(
  value: TimeValue,
  { now = new Date(), seconds = false, day = true }: ShortTimeOptions = {},
): string {
  const d = toDate(value)
  if (!d) return ''
  const relative = relativeTime(d, now)
  if (relative) return relative
  const clock = clockTime(d, seconds)
  if (!day || dayOffset(d, now) === 0) return clock
  const date = shortDay(d, now)
  return ENDS_IN_DIGIT.test(date) ? `${date} ${clock}` : `${date}${clock}`
}

const longDayFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
})
const longTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
const zoneFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZoneName: 'shortOffset',
})

/** A full localized date, for detail pages. */
export function longDay(value: TimeValue): string {
  const d = toDate(value)
  return d ? longDayFormat.format(d) : ''
}

/** A full localized date and time, for detail pages. */
export function longTime(value: TimeValue): string {
  const d = toDate(value)
  return d ? longTimeFormat.format(d) : ''
}

/** The browser's zone at that time as an offset: GMT+9. */
export function zoneName(value: TimeValue): string {
  const d = toDate(value)
  if (!d) return ''
  return (
    zoneFormat.formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ??
    ''
  )
}

/**
 * What a time shows on hover: full localized date and time with zone (e.g.
 * GMT+9). A calendar day has no zone.
 */
export function timeTitle(value: TimeValue, dayOnly = false): string {
  const d = toDate(value)
  if (!d) return ''
  if (dayOnly) return longDay(d)
  return `${longTime(d)} ${zoneName(d)}`
}

/**
 * How long something takes or has left, in its two largest units (e.g. 6d 23h,
 * 2h 5m, 5m; with seconds, 3m 12s and 45s). Rounds down; under the smallest
 * unit it reports less than one minute or less than one second.
 */
export function duration(ms: number, seconds = false): string {
  if (!(ms > 0)) ms = 0
  const days = Math.floor(ms / DAY)
  const hours = Math.floor((ms % DAY) / HOUR)
  if (days) return hours ? `${days}天${hours}小时` : `${days}天`
  const minutes = Math.floor((ms % HOUR) / MINUTE)
  if (hours) return minutes ? `${hours}小时${minutes}分钟` : `${hours}小时`
  if (!seconds) return minutes ? `${minutes}分钟` : '不到1分钟'
  const secs = Math.floor((ms % MINUTE) / SECOND)
  if (minutes) return secs ? `${minutes}分${secs}秒` : `${minutes}分钟`
  return secs ? `${secs}秒` : '不到1秒'
}
