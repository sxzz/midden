// `sort:` in the query box: the list's order said as a term. The box shows
// the sort control's order as one when it is not the list's default; a
// submitted one moves to the control (the address's `sort` and `order`),
// so the address's `q` never carries it. An order the list cannot take
// is left for its default, and the box says why (`sortNote`).
import {
  applySort,
  readSort,
  SORTS,
  sortValue,
  type SortIgnored,
  type SortTerm,
} from '@midden/server/query'

export type { SortTerm } from '@midden/server/query'

/** The orders' names, as the sort control shows them. */
export const SORT_NAMES: Record<string, string> = {
  relevance: '相关度',
  published: '发布时间',
  saved: '添加时间',
  updated: '更新时间',
  storage: '存储空间',
  followers: '粉丝数',
  following: '关注数',
}

/** How the two directions of an order read. */
export function orderNames(sort: string): { desc: string; asc: string } {
  if (sort === 'storage') return { desc: '从大到小', asc: '从小到大' }
  if (sort === 'followers' || sort === 'following')
    return { desc: '从多到少', asc: '从少到多' }
  return { desc: '从新到旧', asc: '从旧到新' }
}

/**
 * The term the box shows for the sort control: none at the list's default
 * order (`byDefault`) unless the order was named (`named`: written as
 * `sort:`, or chosen with the control), which then stays, default or not.
 */
export function sortTerm(
  sort: string,
  order: string,
  byDefault: string,
  named = false,
) {
  if (
    !named &&
    (sort === 'relevance' || (sort === byDefault && order !== 'asc'))
  )
    return ''
  const term = readSort(order === 'asc' ? `${sort}-asc` : sort)
  return term ? `sort:${sortValue(term)}` : ''
}

/** List type, words and share: what decides the orders a list can take. */
type SortedList = {
  kind: 'post' | 'profile'
  searching: boolean
  shared: boolean
}

/**
 * The `sort:` values a list takes, its default among them, each order
 * then its other direction (relevance has none): what the box completes.
 */
export function sortValues(list: SortedList): string[] {
  return SORTS.filter((sort) => {
    const taken = applySort({ sort }, list)
    return taken.sort && !taken.ignored
  }).flatMap((sort) => (sort === 'relevance' ? [sort] : [sort, `${sort}-asc`]))
}

/** Why a list leaves an order for its default, in the box's words. */
const IGNORED: Record<SortIgnored, (sort: string) => string> = {
  accounts_only: (sort) => `${SORT_NAMES[sort]}排序只适用于账号，已忽略`,
  posts_only: (sort) => `${SORT_NAMES[sort]}排序只适用于动态，已忽略`,
  not_public: (sort) => `公开页不能按${SORT_NAMES[sort]}排序，已忽略`,
  no_words: () => '没有搜索词时不能按相关度排序，已忽略',
  no_direction: () => '相关度排序没有方向，已忽略方向',
}

/**
 * The order a submitted `sort:` gives a list of posts or accounts: the
 * control's `sort` and `order`, none for the list's default; and why it
 * was left out, if it was.
 */
export function submittedSort(
  term: SortTerm | undefined,
  list: SortedList,
): { sort?: string; order?: string; note: string } {
  if (!term) return { note: '' }
  const { sort, ignored } = applySort(term, list)
  return {
    ...(sort ? { sort: sort.sort, order: sort.order ?? 'desc' } : {}),
    note: ignored ? IGNORED[ignored](term.sort) : '',
  }
}

/**
 * An address with the order a submitted `sort:` gave, on the tab it
 * opened: named, so kept even when it is the tab's default; none for the
 * default unnamed.
 */
export function withOrder(
  query: string,
  order: { sort?: string; order?: string },
): string {
  const q = new URLSearchParams(query)
  q.delete('sort')
  q.delete('order')
  if (!order.sort) return q.toString()
  q.set('sort', order.sort)
  if (order.order === 'asc' && order.sort !== 'relevance') q.set('order', 'asc')
  return q.toString()
}
