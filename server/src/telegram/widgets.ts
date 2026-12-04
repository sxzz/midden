import { Buffer } from 'node:buffer'
import { sql } from 'drizzle-orm'
import { readJobControl } from '#jobs/control.ts'
import { libraryStats } from '#library/stats.ts'
import { miniAppLink, startParam } from './links.ts'
import { formatBytes } from './text.ts'
import type { Executor } from '#db/client.ts'
import type { ProgressInput } from './presentation.ts'

// What the bot's widgets show (widget-html.ts): their chat data, and the
// answers to their requests, each JSON of at most 1024 bytes.

/** Telegram's limit for a widget's chat data and for an answer. */
export const WIDGET_DATA = 1024
/** A caption, the text of clients that show no widgets. */
export const CAPTION = 1024

const DAY = 86_400_000
const REASONS = 3
const REASON_LENGTH = 80
const URL_LENGTH = 200

const bytes = (value: string) => Buffer.byteLength(value)
const number = (n: number) => n.toLocaleString('en-US')

function cut(value: string, max: number): string {
  const chars = [...value]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value
}

/** A caption within Telegram's limit. */
export const caption = (text: string): string => cut(text, CAPTION - 1)

/**
 * JSON of `value` within 1024 bytes: `shrink` drops or cuts what matters
 * least, step by step, until it fits.
 */
function fitted<T>(value: T, shrink: (value: T) => T | undefined): string {
  let current: T | undefined = value
  while (current !== undefined) {
    const json = JSON.stringify(current)
    if (bytes(json) <= WIDGET_DATA) return json
    current = shrink(current)
  }
  throw new Error('widget data does not fit')
}

/** The progress panel's state (PROGRESS_HTML reads these keys). */
export interface ProgressData {
  /** Heading: 正在采集… / 采集完成 / … */
  h: string
  /** The link captured, and its platform's name for its button. */
  u: string
  n?: string
  /** Total, saved, partial, failed, known gone, running, rate-limited. */
  t: number
  c: number
  p: number
  f: number
  k: number
  r: number
  l?: number
  /** The step it is at (pages read, new and updated). */
  g?: string
  /** A failed first page's error, or a complete profile's note. */
  e?: string
  rs?: [string, number][]
  /** Still running: the stop button shows. */
  run?: 1
  /** Where 「打开」 goes once it ends: the Mini App, at the collection. */
  o?: string
}

/** Whether a profile capture's progress has ended, stopped or not. */
export const progressEnded = (p: ProgressInput): boolean =>
  p.rootState === 'failed' || p.done || p.stopped

export function progressData(
  p: ProgressInput,
  options: { miniApp?: string; platform?: string; pages?: number } = {},
): string {
  const failed = p.rootState === 'failed'
  const running = failed
    ? 0
    : Math.max(0, p.total - p.complete - p.partial - p.failed - p.known)
  const steps: string[] = []
  if (options.pages) steps.push(`已读取 ${options.pages} 页`)
  if (p.added !== undefined && p.added + (p.updated ?? 0) > 0)
    steps.push(`新增 ${p.added} · 更新 ${p.updated ?? 0}`)
  if (p.pageError) steps.push('部分页面获取失败')
  const data: ProgressData = {
    h: failed
      ? '动态列表获取失败'
      : p.stopped
        ? '采集已中止'
        : p.done
          ? '采集完成'
          : p.paused
            ? '已暂停'
            : '正在采集…',
    u: cut(p.url, URL_LENGTH),
    ...(options.platform ? { n: `在 ${options.platform} 查看` } : {}),
    t: p.total,
    c: p.complete,
    p: p.partial,
    f: p.failed,
    k: p.known,
    r: running,
    ...(p.limited && !progressEnded(p) ? { l: p.limited } : {}),
    ...(steps.length ? { g: steps.join(' · ') } : {}),
    ...(p.rootError ? { e: cut(p.rootError, 200) } : {}),
    ...(p.reasons.length
      ? {
          rs: p.reasons
            .slice(0, REASONS)
            .map(({ reason, count }): [string, number] => [
              cut(reason, REASON_LENGTH),
              count,
            ]),
        }
      : {}),
    ...(progressEnded(p) ? {} : { run: 1 as const }),
    ...(options.miniApp && progressEnded(p)
      ? {
          o: miniAppLink(
            options.miniApp,
            startParam.collection(p.collectionId),
          ),
        }
      : {}),
  }
  return fitted(data, (d) => {
    if (d.rs) {
      const { rs, ...rest } = d
      return rs.length > 1 ? { ...rest, rs: rs.slice(0, -1) } : rest
    }
    if (d.e && d.e.length > 40) return { ...d, e: cut(d.e, 40) }
    if (d.u.length > 60) return { ...d, u: cut(d.u, 60) }
    return
  })
}

// --- /usage --------------------------------------------------------------

/** The /usage dashboard's figures (USAGE_HTML reads these keys). */
export interface UsageData {
  /** Posts, accounts, with images, with videos: formatted, as in /usage. */
  p: string
  a: string
  i: string
  v: string
  /** Space used, formatted. */
  b: string
  /** The last seven days, oldest first: their label and captures. */
  d: [string, number][]
  /** Jobs running and waiting their turn now. */
  j: [number, number]
  /** All background work is paused. */
  ps?: 1
}

/** Minutes from UTC, as `Date#getTimezoneOffset` says them, or UTC. */
export function offsetOf(raw: string | undefined): number {
  const minutes = Number(raw)
  return Number.isInteger(minutes) && Math.abs(minutes) <= 14 * 60 ? minutes : 0
}

/**
 * The library's totals (the same as /usage's text), captures started on
 * each of the last seven days, in the reader's days (`offset`, minutes
 * behind UTC as `getTimezoneOffset` has them), and the jobs now.
 */
export function usageData(db: Executor, offset: number, now: number): string {
  const stats = libraryStats(db, {}, now)
  const shift = offset * 60_000
  const today = Math.floor((now - shift) / DAY)
  const from = (today - 6) * DAY + shift
  const counts = new Map(
    db
      .all<{ day: number; n: number }>(
        sql`SELECT CAST((created_at - ${shift}) / ${DAY} AS INTEGER) AS day,
            count(*) AS n
          FROM captures WHERE created_at >= ${from} GROUP BY day`,
      )
      .map((row) => [Number(row.day), Number(row.n)]),
  )
  const days = Array.from({ length: 7 }, (_, i): [string, number] => {
    const day = today - 6 + i
    // The day's own date: its UTC midnight is that local date.
    const date = new Date(day * DAY)
    return [
      `${date.getUTCMonth() + 1}/${date.getUTCDate()}`,
      counts.get(day) ?? 0,
    ]
  })
  const jobs = new Map(
    db
      .all<{
        state: string
        n: number
      }>(sql`SELECT state, count(*) AS n FROM jobs GROUP BY state`)
      .map((row) => [row.state, Number(row.n)]),
  )
  const data: UsageData = {
    p: number(stats.posts),
    a: number(stats.accounts),
    i: number(stats.with_images),
    v: number(stats.with_videos),
    b: formatBytes(stats.used_bytes),
    d: days,
    j: [jobs.get('running') ?? 0, jobs.get('available') ?? 0],
    ...(readJobControl(db).paused ? { ps: 1 as const } : {}),
  }
  return fitted(data, () => undefined)
}
