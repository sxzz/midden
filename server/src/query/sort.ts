import { dropTerms } from './kind.ts'
import type { QueryNode } from './ast.ts'

// `sort:` in the query language: the list's order, not a condition. One
// term, at the top level, as `sort:published` (the order's default
// direction: newest, largest, most first), `sort:published-asc` or
// `sort:published-desc`. Plain values, no database: the web reads them
// with the same code (`language.ts`), to move the term to its sort control
// and to say when a list cannot take it.

/** The list's orders, as `GET /v1/collections` names them. */
export const SORTS = [
  'relevance',
  'published',
  'saved',
  'updated',
  'storage',
  'followers',
  'following',
] as const
export type Sort = (typeof SORTS)[number]

const SORT_VALUE = new RegExp(`^(${SORTS.join('|')})(?:-(asc|desc))?$`)

/** A `sort:` value read: the order and the direction it names, if any. */
export interface SortTerm {
  sort: Sort
  /** As written; none for the order's default direction. */
  order?: 'asc' | 'desc'
}

/** A `sort:` value, any letter case; undefined when it names no order. */
export function readSort(value: string): SortTerm | undefined {
  const [, sort, order] = SORT_VALUE.exec(value.trim().toLowerCase()) ?? []
  if (!sort) return undefined
  return { sort: sort as Sort, ...(order ? { order: order as 'asc' } : {}) }
}

/**
 * The canonical value: the direction only where it is not the default
 * (`published-asc`); `-desc`, every order's default, goes. Relevance has
 * no direction, so one written on it stays, to be said it is ignored.
 */
export function sortValue({ sort, order }: SortTerm): string {
  if (sort === 'relevance') return order ? `relevance-${order}` : 'relevance'
  return order === 'asc' ? `${sort}-asc` : sort
}

/** What a list is, for which orders it takes. */
export interface SortedList {
  /** Posts only, accounts only, or both. */
  kind: 'post' | 'profile' | 'all'
  /** Whether it searches for words (relevance needs them). */
  searching: boolean
  /** Behind a share: the owner's save dates and sizes stay hidden. */
  shared: boolean
}

/**
 * Why a list does not take an order, which it then leaves for its own
 * default (for `no_direction` only the direction goes): accounts' counts
 * on a list with posts, posts' publication on accounts alone, save dates
 * and sizes behind a share, relevance without words or with a direction.
 */
export type SortIgnored =
  'accounts_only' | 'posts_only' | 'not_public' | 'no_words' | 'no_direction'

/**
 * The order a list takes of a `sort:` term (none: its default), and why
 * it ignored it or its direction, if it did.
 */
export function applySort(
  term: SortTerm,
  list: SortedList,
): { sort?: SortTerm; ignored?: SortIgnored } {
  const { sort, order } = term
  switch (sort) {
    case 'relevance':
      if (!list.searching) return { ignored: 'no_words' }
      return order
        ? { sort: { sort }, ignored: 'no_direction' }
        : { sort: { sort } }
    case 'followers':
    case 'following':
      if (list.kind !== 'profile') return { ignored: 'accounts_only' }
      break
    case 'published':
      // The web offers it on posts alone: an account's is its creation.
      if (list.kind === 'profile') return { ignored: 'posts_only' }
      break
    case 'saved':
    case 'storage':
      if (list.shared) return { ignored: 'not_public' }
      break
    case 'updated':
      break
  }
  return { sort: { sort, ...(order === 'asc' ? { order } : {}) } }
}

/**
 * A query without its `sort:` term, and the order it named: a folder keeps
 * its order apart from its query (`folders.sort`, `order`), and the web
 * moves the term to its sort control. Null when nothing else is left.
 */
export function withoutSort(node: QueryNode | undefined): {
  node: QueryNode | undefined
  sort?: SortTerm
} {
  const top = node ? (node.type === 'and' ? node.items : [node]) : []
  const found = top.find((n) => n.type === 'atom' && n.key === 'sort')
  if (!found || found.type !== 'atom') return { node }
  return {
    node: dropTerms(node!, (n) => n === found) ?? undefined,
    sort: readSort(found.value)!,
  }
}
