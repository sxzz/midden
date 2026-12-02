// A post's poll. Its choices and end time are content, kept in the post's
// data (`poll`); the votes and whether X calls them final are observations,
// kept as flat counts beside the post's other counts (`poll_votes_1`…,
// `poll_final`), since a count's JSON pointer cannot index an array.
//
// The account's response carries the poll as X's card, read here from the
// raw node: Atmosphere's `renderCard` keys the choices by their labels, so
// two choices with the same label merge into one and numeric labels sort
// ahead of the others. FxTwitter's poll comes out of that same code and is
// taken as given, with no way to recover what it merged or reordered.

import type { Poll } from '@midden/shared'

/** X allows two to four choices. */
export const MAX_CHOICES = 4

export interface ParsedPoll {
  /** None when the poll could not be read; its warning says so. */
  poll?: Poll
  /** Each choice's votes, by the choice's position from 1 (`poll_votes_1`). */
  counts: Record<string, number>
  /** X's `counts_are_final`; only the account's responses say it. */
  final?: boolean
  warnings: string[]
}

const invalid = (): ParsedPoll => ({
  counts: {},
  warnings: ['投票数据无效。'],
})

export const votesKey = (position: number) => `poll_votes_${position}`

function isoTime(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function voteCount(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return
  return Number(value)
}

interface BindingValue {
  string_value?: unknown
  boolean_value?: unknown
}

/** A card's binding values by key; X sends them as `[{ key, value }]`. */
function bindings(card: any): Map<string, BindingValue> | undefined {
  const list = card?.legacy?.binding_values
  if (!Array.isArray(list)) return
  const map = new Map<string, BindingValue>()
  for (const item of list)
    if (typeof item?.key === 'string' && item.value && !map.has(item.key))
      map.set(item.key, item.value)
  return map
}

function cardName(card: any): string {
  const name = card?.legacy?.name ?? card?.name
  return typeof name === 'string' ? name : ''
}

/**
 * The poll of an account's raw post node (`TweetWithVisibilityResults` or
 * the tweet itself), read from its own card only: a quoted post's poll is
 * that post's, captured with it.
 */
export function rawPoll(raw: any): ParsedPoll | undefined {
  const card = (raw?.tweet ?? raw)?.card
  const values = bindings(card)
  if (!values) return
  const name = cardName(card)
  const text = (key: string) => {
    const value = values.get(key)?.string_value
    return typeof value === 'string' ? value : undefined
  }
  if (!/^poll\dchoice/.test(name) && text('choice1_label') === undefined) return
  const choices: Poll['choices'] = []
  const counts: Record<string, number> = {}
  for (let i = 1; i <= MAX_CHOICES; i++) {
    const label = text(`choice${i}_label`)
    if (label === undefined) break
    choices.push({ label })
    const count = voteCount(text(`choice${i}_count`))
    if (count !== undefined) counts[votesKey(i)] = count
  }
  if (choices.length < 2) return invalid()
  const warnings: string[] = []
  // Image and video polls carry their media in fields not seen yet in any
  // response; their choices and votes are read as for a text poll.
  if (/^poll\dchoice_(?!text_only$)/.test(name))
    warnings.push('不支持投票中的图片或视频。')
  const endsAt = isoTime(text('end_datetime_utc'))
  const final = values.get('counts_are_final')?.boolean_value
  return {
    poll: { choices, ...(endsAt ? { ends_at: endsAt } : {}) },
    counts,
    ...(typeof final === 'boolean' ? { final } : {}),
    warnings,
  }
}

/** The poll as FxTwitter (or Atmosphere) gives it: `{ choices, ends_at }`. */
export function apiPoll(value: any): ParsedPoll | undefined {
  if (!value || typeof value !== 'object') return
  const list = Array.isArray(value.choices) ? value.choices : []
  const choices: Poll['choices'] = []
  const counts: Record<string, number> = {}
  for (const item of list.slice(0, MAX_CHOICES)) {
    if (typeof item?.label !== 'string') break
    choices.push({ label: item.label })
    const count = voteCount(item.count)
    if (count !== undefined) counts[votesKey(choices.length)] = count
  }
  if (choices.length < 2) return invalid()
  const endsAt = isoTime(value.ends_at)
  return {
    poll: { choices, ...(endsAt ? { ends_at: endsAt } : {}) },
    counts,
    warnings: [],
  }
}

/** The post's poll: from its raw card when there is one, else the API's. */
export function postPoll(post: any, raw?: any): ParsedPoll | undefined {
  return rawPoll(raw) ?? apiPoll(post?.poll)
}
