import { readSetting, writeSetting } from '#settings.ts'
import { gb, usd } from './alerts.ts'
import { billingCycle, cycleCost } from './cost.ts'
import { r2Days, type SnapshotDay } from './snapshots.ts'
import type { Database } from '#db/client.ts'

/** The Monday (YYYY-MM-DD, JST) of the last week reported, across restarts. */
const STATE_KEY = 'storage_weekly_report_sent'

const DAY = 86_400_000
const JST = 9 * 3_600_000
/** Monday, at this hour JST, the report for the week before is due. */
const SEND_HOUR = 14
const WEEK = 7

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY
const dayOf = (number: number) =>
  new Date(number * DAY).toISOString().slice(0, 10)
const monthDay = (day: string) => day.slice(5)

/**
 * The Monday (JST) of the week whose report is due at `now`: the latest
 * Monday that has reached 14:00 JST. From Monday 14:00 until the next one
 * the same week stays due, so a worker that was down at 14:00 reports when
 * it is back, and a week missed entirely is not made up.
 */
export function dueMonday(now: number): string {
  const local = now + JST
  const today = Math.floor(local / DAY)
  const sinceMonday = (new Date(today * DAY).getUTCDay() + 6) % 7
  const early = local - today * DAY < SEND_HOUR * 3_600_000
  return dayOf(today - sinceMonday - (sinceMonday === 0 && early ? WEEK : 0))
}

/**
 * The week a report sent on `monday` covers: the seven UTC days before it,
 * Monday through Sunday by the date. Snapshots are whole UTC days, so the
 * week cannot be cut at midnight JST; the days are the JST date's own
 * labels, and the 14:00 JST send time is after the last of them has ended
 * in UTC. `before` is the day whose peak the growth is measured from.
 */
export function reportWeek(monday: string) {
  const first = dayNumber(monday) - WEEK
  return {
    first: dayOf(first),
    last: dayOf(first + WEEK - 1),
    before: dayOf(first - 1),
  }
}

/** Counts in 万 with one decimal: 0.3 万次, 33.4 万次, 1234.5 万次. */
const wan = (value: number) => `${(value / 10_000).toFixed(1)} 万次`
/** A free tier is a round number of 万, written without the decimal. */
const free = (value: number) => `免费 ${value / 10_000} 万`

/**
 * The billing cycle the report's figures belong to: the one the week's last
 * day (Sunday) falls in, which is the previous cycle when the Monday it is
 * sent on starts a new one.
 */
export function reportCycle(monday: string, anchor: string | null) {
  return billingCycle(
    (dayNumber(reportWeek(monday).last) + 1) * DAY - 1,
    anchor,
  )
}

export interface WeeklyFacts {
  /** The JST Monday the report is sent on. */
  monday: string
  /** The time of sending, to see which Monday is due. */
  now: number
  /** From the earlier of the cycle's start and the day before the week. */
  history: readonly SnapshotDay[]
  /** The billing anchor, as `billingAnchor` reads it. */
  anchor: string | null
  /** False when the R2 analytics are unavailable. */
  r2: boolean
  dbBytes: number
}

/**
 * Class A or B for the week and the cycle, as the message words them. The
 * daily average is over the days of the week that have data, not always
 * seven, so a history that starts mid-week is not diluted; with none, the
 * average is left out.
 */
function operations(
  label: string,
  week: number,
  known: number,
  used: number,
  limit: number,
  cycleLine: string,
): string[] {
  return [
    label,
    `本周 ${wan(week)}${known ? `，日均 ${wan(week / known)}` : ''}`,
    `${cycleLine}${cycleLine.endsWith('）') ? '' : ' '}${wan(used)} / ${free(limit)}`,
  ]
}

export function weeklyReport(facts: WeeklyFacts): string {
  const { first, last, before } = reportWeek(facts.monday)
  const lines = [`存储用量周报（${monthDay(first)} – ${monthDay(last)}）`]
  if (!facts.r2)
    return [
      ...lines,
      '',
      'R2 的数据暂时读不到，下面只有本机的。',
      '',
      '存储',
      `数据库 ${gb(facts.dbBytes)}`,
    ].join('\n')

  // The cycle's figures stop at the same day as the week: the last day the
  // report's data covers, so "第 N 天" and the totals agree.
  const cycle = reportCycle(facts.monday, facts.anchor)
  const days = r2Days(facts.history)
  const cost = cycleCost(
    days.filter((d) => d.day <= last),
    cycle,
  )
  const inWeek = days.filter((d) => d.day >= first && d.day <= last)
  const sum = (key: 'classA' | 'classB') =>
    inWeek.reduce((total, d) => total + d[key], 0)
  const period = cycle.anchored ? '本期' : '本月'
  const span = cycle.anchored
    ? `本期（${monthDay(cycle.start)} – ${monthDay(cycle.end)}，第 ${dayNumber(last) - dayNumber(cycle.start) + 1} 天）`
    : `本月（${Number(cycle.start.slice(5, 7))} 月）`

  const storage = [
    `现在 ${days.length ? gb(days.at(-1)!.bytes) : '无数据'}，其中数据库 ${gb(facts.dbBytes)}`,
  ]
  const measured = days.filter((d) => d.day >= before && d.day <= last)
  const start = measured[0]
  const end = measured.at(-1)
  const length = start && end ? dayNumber(end.day) - dayNumber(start.day) : 0
  if (start && end && length > 0) {
    const change = end.bytes - start.bytes
    storage.push(
      `本周${change < 0 ? '减少' : '新增'} ${gb(Math.abs(change))}，日均 ${gb(Math.abs(change) / length)}`,
    )
  }

  const parts = (
    [
      ['Class A', cost.class_a.usd],
      ['Class B', cost.class_b.usd],
      ['存储', cost.storage.usd],
    ] as const
  )
    .filter(([, amount]) => amount > 0)
    .map(([name, amount]) => `${name} ${usd(amount)}`)
  const total = `${period}费用 ${usd(cost.usd)}`

  return [
    ...lines,
    '',
    ...operations(
      'R2 Class A',
      sum('classA'),
      inWeek.length,
      cost.class_a.used,
      cost.class_a.free,
      span,
    ),
    '',
    ...operations(
      'R2 Class B',
      sum('classB'),
      inWeek.length,
      cost.class_b.used,
      cost.class_b.free,
      period,
    ),
    '',
    '存储',
    ...storage,
    '',
    parts.length ? `${total}：${parts.join('，')}` : total,
  ].join('\n')
}

/** Whether this week's report has not gone out yet. */
export function weeklyDue(db: Database, now: number): boolean {
  return (readSetting(db, STATE_KEY) ?? '') < dueMonday(now)
}

/**
 * Send the weekly report if this week's is due and not yet sent. The week is
 * marked sent before the message goes out: a lost message is better than a
 * second one after a restart.
 */
export function sendWeeklyReport(
  db: Database,
  facts: Omit<WeeklyFacts, 'monday'>,
  notify: (text: string) => void,
): boolean {
  if (!weeklyDue(db, facts.now)) return false
  const monday = dueMonday(facts.now)
  const text = weeklyReport({ ...facts, monday })
  writeSetting(db, STATE_KEY, monday)
  notify(text)
  return true
}
