// A list of accounts leaves out what only posts have (folders and the
// posts/accounts tabs in docs/architecture.md): the web's posts and accounts are one set of
// filters on two tabs, and a condition an account cannot meet (an author,
// media, a post type) would otherwise make the accounts tab empty. The
// list's own parameters are left out here, the query's terms by the
// compiler (`ignorePostTerms`); both are reported, so the page says so.
import { orderPostOnly, type PostOnly } from '#query/kind.ts'
import type { Types } from '#query/compile.ts'
import type { CollectionFilter, FilterCounts } from './list.ts'

const PARAMS: [keyof CollectionFilter, PostOnly][] = [
  ['authors', 'author'],
  ['mediaType', 'media'],
  ['postType', 'post_type'],
  ['sensitive', 'sensitive'],
]

const typeList = (types?: string) => (types ?? '').split(',').filter(Boolean)
const isAccount = (type: string) => type.endsWith('.profile')

/** Whether entity types name accounts alone. */
export function accountsOnly(types?: string): boolean {
  const list = typeList(types)
  return list.length > 0 && list.every(isAccount)
}

const said = (value: unknown) =>
  Array.isArray(value) ? value.toSorted().join(',') : String(value ?? '')

/**
 * A list of accounts' filter without what only posts have, and what went.
 * What equals the folder's own (`saved`, the folder the list started
 * from, as it saved it) stays: a folder's conditions apply as saved.
 */
export function withoutPostOnly(
  filter: CollectionFilter,
  saved?: CollectionFilter,
): { filter: CollectionFilter; ignored: PostOnly[] } {
  const kept = { ...filter }
  const ignored: PostOnly[] = []
  for (const [field, name] of PARAMS) {
    const value = kept[field]
    if (Array.isArray(value) ? !value.length : !value) continue
    if (saved && said(value) === said(saved[field])) continue
    delete kept[field]
    ignored.push(name)
  }
  return { filter: kept, ignored }
}

/**
 * The entity types of one kind among those a request names (all the
 * archive's when it names none), comma-separated; empty when it names
 * none of that kind.
 */
export function typesOfKind(
  named: string | undefined,
  kind: 'post' | 'profile',
  types: Types,
): string {
  const list = typeList(named)
  const all = list.length ? list : [...types.posts, ...types.accounts]
  const accounts = kind === 'profile'
  return all.filter((type) => isAccount(type) === accounts).join(',')
}

/** Counts of two selections that share nothing, as one. */
export function addCounts(a: FilterCounts, b: FilterCounts): FilterCounts {
  const types = { ...a.types }
  for (const [type, n] of Object.entries(b.types))
    types[type] = (types[type] ?? 0) + n
  return { count: a.count + b.count, types }
}

/** What both left out, in a list's order. */
export const ignoredOf = (...lists: (readonly PostOnly[] | undefined)[]) =>
  orderPostOnly(lists.flatMap((list) => list ?? []))
