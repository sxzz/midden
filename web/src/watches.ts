import { optionsSummary } from './capture-options'
import { profileHandle, stateStatus, type RecordStatus } from './captures'
import { shortTime } from './time'
import type { IntervalUnit, Watch, WatchEvery } from './api'

/** Scheduled update interval units, in the order the menu lists them. */
export const units: { value: IntervalUnit; label: string }[] = [
  { value: 'minute', label: '分钟' },
  { value: 'hour', label: '小时' },
  { value: 'day', label: '天' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' },
]

export const DEFAULT_EVERY: WatchEvery = { count: 1, unit: 'day' }
/**
 * The server's limits: at most this many of a unit, at least 5 minutes;
 * a user other than the admin at least an hour (`USER_MIN_MINUTES`).
 */
export const MAX_COUNT = 1000
export const MIN_MINUTES = 5
export const USER_MIN_MINUTES = 60

/** Singular interval labels (hourly, daily, monthly, etc.). */
const single: Record<IntervalUnit, string> = {
  minute: '每分钟',
  hour: '每小时',
  day: '每天',
  week: '每周',
  month: '每月',
  year: '每年',
}
/** Plural interval unit labels (every N hours, weeks, months, etc.). */
const several: Record<IntervalUnit, string> = {
  minute: '分钟',
  hour: '小时',
  day: '天',
  week: '周',
  month: '个月',
  year: '年',
}

/** Human-readable interval summary (e.g. daily, every 6 hours, every 2 months). */
export function everyText(e: WatchEvery) {
  return e.count === 1 ? single[e.unit] : `每${e.count}${several[e.unit]}`
}

/**
 * A count the server takes for the unit: 1–1000, minutes from 5 (from 60
 * for a user other than the admin, `minMinutes`).
 */
export function fitCount(
  count: number,
  unit: IntervalUnit,
  minMinutes = MIN_MINUTES,
) {
  const whole = Number.isFinite(count) ? Math.round(count) : 1
  const min = unit === 'minute' ? minMinutes : 1
  return Math.min(Math.max(whole, min), MAX_COUNT)
}

/** What a watch updates (e.g. "@foo" or a folder name). */
export function watchTitle(w: Watch) {
  // Another user's folder has no name here: it is theirs alone.
  if (w.target === 'folder') return w.name ? `收藏夹「${w.name}」` : '收藏夹'
  return w.url ? profileHandle(w.url, w.handle) : (w.handle ?? '')
}

/** Summary of schedule interval and capture options in one line. */
export function watchSummary(w: Watch) {
  return [
    everyText(w.every),
    optionsSummary(w.options, {
      profiles: true,
      posts: w.target === 'folder',
    }),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** How its last run went, as the record list says it. */
export function lastRunStatus(
  run: NonNullable<Watch['last_run']>,
): RecordStatus {
  if (!run.done && run.paused) return { label: '已暂停', tone: 'warn' }
  if (!run.done) return { label: '正在更新', tone: 'active' }
  if (run.stopped) return { label: '已中止', tone: 'warn' }
  return stateStatus(run.state as never)
}

/** Summary of the next scheduled run time, or why there is none. */
export function nextRunText(w: Watch, now = new Date()) {
  if (!w.enabled) return '已关闭'
  return `下次${shortTime(w.next_run_at, { now })}`
}
