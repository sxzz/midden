// The relations filter: accounts (`rel_of`, keyed like authors, repeated),
// which of their current follows to take (`rel`), and with several, how
// many of them an account must relate to (`rel_min`, two by default). Only
// the owner's lists offer it; a share refuses all three parameters.
import { ENTITY_TYPES, platformIdOf } from './platforms'
import { shortTime } from './time'
import type { Perspective } from './api'

export type Rel =
  'following' | 'followers' | 'mutual' | 'following-only' | 'followers-only'

export const RELS: { value: Rel; label: string }[] = [
  { value: 'following', label: '他关注的' },
  { value: 'followers', label: '关注他的' },
  { value: 'mutual', label: '互关' },
  // One way: he follows and they do not follow back, or the reverse.
  { value: 'following-only', label: '单向关注' },
  { value: 'followers-only', label: '单向粉丝' },
]

/** The parameters of the filter; a share's list drops them. */
export const RELATION_KEYS = ['rel_of', 'rel', 'rel_min'] as const

export const isRel = (value: string | null): value is Rel =>
  RELS.some((rel) => rel.value === value)

/** How many perspectives an account must relate to, unless said: 2 of several. */
export const defaultRelMin = (perspectives: number) =>
  Math.min(2, Math.max(1, perspectives))

/**
 * The threshold an address gives, kept within 1 and the number of
 * perspectives; the default when it gives none or nonsense.
 */
export function relMinOf(raw: string | null, perspectives: number): number {
  const value = Number(raw)
  return raw && Number.isInteger(value) && value >= 1 && value <= perspectives
    ? value
    : defaultRelMin(perspectives)
}

/**
 * An account's key, as the server writes an author's: platform, entity type
 * and the platform's id, each escaped.
 */
export function accountKey(account: { type: string; external_id: string }) {
  return [platformIdOf(account.type), account.type, account.external_id]
    .map((part) => encodeURIComponent(part))
    .join('/')
}

/** The platform's id in a key, for an account known by nothing else. */
export function keyExternalId(key: string): string {
  try {
    return decodeURIComponent(key.split('/', 3)[2] ?? '')
  } catch {
    return ''
  }
}

/** An account as a chip names it: @handle, else its name, else its id. */
export function perspectiveName(
  key: string,
  account?: Pick<Perspective, 'name' | 'username'>,
): string {
  if (account?.username) return `@${account.username}`
  return account?.name || keyExternalId(key) || key
}

/**
 * Localized summary of the relation filter: following/followers/mutual/one way for
 * one account, or matching at least N of several selected accounts.
 */
export function relationChip(
  rel: Rel,
  names: string | string[],
  min = 1,
): string {
  const list = typeof names === 'string' ? [names] : names
  if (list.length === 1) {
    const name = list[0]!
    if (rel === 'following') return `${name} 关注的`
    if (rel === 'followers') return `关注 ${name} 的`
    if (rel === 'following-only') return `${name} 单向关注的`
    if (rel === 'followers-only') return `单向关注 ${name} 的`
    return `${name} 互关`
  }
  const who = `${list.join('、')} 中至少${min}人`
  if (rel === 'following') return `${who}关注的`
  if (rel === 'followers') return `关注 ${who}的`
  if (rel === 'following-only') return `${who}单向关注的`
  if (rel === 'followers-only') return `单向关注 ${who}的`
  return `与 ${who}互关`
}

/** When a list was read, formatted as a short timestamp for the freshness note. */
const day = (value: string, now: Date) => shortTime(value, { now })

const LIST_NAMES = { following: '关注名单', followers: '粉丝名单' } as const

/**
 * The lists a mode reads: whom they follow, who follows them, or both (a
 * follow back, there or not, is in the other list).
 */
const listsOf = (rel: Rel) =>
  rel === 'following' || rel === 'followers'
    ? ([rel] as const)
    : (['following', 'followers'] as const)

/**
 * How far the lists behind a mode were read (complete, partial, or unfetched
 * per list). A list never read is only known from other accounts'
 * lists, which is what the note owns up to.
 */
export function fetchNote(
  perspective: Pick<Perspective, 'following' | 'followers'>,
  rel: Rel,
  now = new Date(),
): string {
  return listsOf(rel)
    .map((list) => {
      const name = LIST_NAMES[list]
      const fetch = perspective[list]
      if (fetch.complete_at)
        return `${name}${day(fetch.complete_at, now)}完整抓取`
      if (fetch.partial_at)
        return `${name}${day(fetch.partial_at, now)}部分抓取`
      return `${name}未抓取`
    })
    .join(' · ')
}

const SHORT_NAMES = { following: '关注', followers: '粉丝' } as const

/**
 * Compact freshness summary for one of several perspectives (complete,
 * partial, or unfetched per list).
 */
export function briefFetchNote(
  name: string,
  perspective: Pick<Perspective, 'following' | 'followers'>,
  rel: Rel,
  now = new Date(),
): string {
  const parts = listsOf(rel).map((list) => {
    const label = SHORT_NAMES[list]
    const fetch = perspective[list]
    if (fetch.complete_at) return `${label}${day(fetch.complete_at, now)}完整`
    if (fetch.partial_at) return `${label}${day(fetch.partial_at, now)}部分`
    return `${label}未抓取`
  })
  return `${name} ${parts.join('、')}`
}

/**
 * The library's account tab with the filter set, where a profile's follow
 * counts lead and a comparison sends its accounts.
 */
export function relationQuery(
  keys: string | string[],
  rel: Rel,
  min?: number,
): Record<string, string | string[]> {
  const list = typeof keys === 'string' ? [keys] : keys
  return {
    // The whole account tab, as the tab bar opens it: naming only the
    // platforms with follow lists would read as a platform filter.
    entity_type: ENTITY_TYPES.profile.join(','),
    rel_of: list.length === 1 ? list[0]! : list,
    rel,
    ...(min !== undefined && min !== defaultRelMin(list.length)
      ? { rel_min: String(min) }
      : {}),
  }
}
