import { isPostEntity } from './relations'
import { duration, toDate } from './time'
import type { Collection } from './api'

// A post's poll as the page shows it. The saved data has the choices and
// the end time (`poll`), each choice's votes as last read (`poll_votes_1`…
// by position) and, from the account's responses, whether X called them
// final (`poll_final`); the total and the shares are worked out here.

export interface PollChoiceView {
  label: string
  /** Absent when the source gave no count for this choice. */
  votes?: number
  /** Of all votes, 0 to 1; 0 when there are none. */
  share: number
  /** Among the most voted, once the poll has ended. */
  leading: boolean
}

export interface PollView {
  choices: PollChoiceView[]
  /** Every choice's votes added up; absent unless every choice has a count. */
  total?: number
  ended: boolean
  /** While open: what is left, e.g. 「剩余2天3小时」. */
  remaining?: string
  /**
   * Whether the votes are the result: `final` when X said so, `partial` when
   * they were read before the poll ended or X said they are not final yet,
   * absent when nothing says either way.
   */
  result?: 'final' | 'partial'
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/**
 * The poll of a collection's post, as read when the collection was last
 * observed (`observed_at`, the time of the counts it carries).
 */
export function pollOf(
  collection: Collection,
  now = Date.now(),
): PollView | undefined {
  const graph = collection.graph
  const root = graph?.entities.find((e) => e.key === graph.root)
  if (!isPostEntity(root)) return
  return pollView(root.data, collection.observed_at, now)
}

export function pollView(
  data: Record<string, unknown>,
  readAt?: string,
  now = Date.now(),
): PollView | undefined {
  const poll = record(data.poll)
  if (!Array.isArray(poll.choices) || !poll.choices.length) return
  const votes = poll.choices.map((_, i) => data[`poll_votes_${i + 1}`])
  const counted = votes.every(isCount)
  const total = counted ? votes.reduce((sum, n) => sum + n, 0) : undefined
  const endsAt = toDate(poll.ends_at as string)?.getTime()
  const final =
    typeof data.poll_final === 'boolean' ? data.poll_final : undefined
  const ended = final === true || (endsAt !== undefined && endsAt <= now)
  const read = toDate(readAt)?.getTime()
  const most = counted ? Math.max(...votes) : 0
  return {
    choices: poll.choices.map((choice, i) => {
      const n = votes[i]
      const label = record(choice).label
      return {
        label: typeof label === 'string' ? label : '',
        ...(isCount(n) ? { votes: n } : {}),
        share: total && isCount(n) ? n / total : 0,
        leading: ended && !!total && n === most,
      }
    }),
    ...(total === undefined ? {} : { total }),
    ended,
    ...(!ended && endsAt !== undefined
      ? { remaining: `剩余${duration(endsAt - now)}` }
      : {}),
    ...(final
      ? { result: 'final' as const }
      : ended &&
          (final === false ||
            (endsAt !== undefined && read !== undefined && read < endsAt))
        ? { result: 'partial' as const }
        : {}),
  }
}

const shares = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
})
const counts = new Intl.NumberFormat('zh-CN')

/** A choice's share as X writes it: 62.5%, 0%. */
export const formatShare = (share: number) => shares.format(share)
export const formatVotes = (votes: number) => `${counts.format(votes)} 票`

/** The line under the choices: 「120 票 · 已结束 · 最终结果」. */
export function pollSummary(poll: PollView): string {
  return [
    poll.total === undefined ? '' : formatVotes(poll.total),
    poll.ended ? '已结束' : (poll.remaining ?? ''),
    poll.result === 'final'
      ? '最终结果'
      : poll.result === 'partial'
        ? '非最终结果'
        : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
