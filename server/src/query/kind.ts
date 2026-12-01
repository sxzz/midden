// Posts or accounts (`type:post`, `type:profile`): a folder holds both and
// never keeps which, and the web's posts/accounts tab says it instead of the
// query. Plain tree work, so the web reads queries the same way.
import type { QueryNode } from './ast.ts'

/** What one list shows: posts or accounts. */
export type QueryKind = 'post' | 'profile'

const isKind = (node: QueryNode) => node.type === 'atom' && node.key === 'type'

/**
 * What only posts have, by the name a list reports ignoring it under: an
 * account has no author, media, post type or sensitive media, and quotes
 * and reposts nothing. Its bio has hashtags, mentions, links and a
 * language, and its creation is its date, so those apply to both.
 */
export type PostOnly =
  | 'author'
  | 'media'
  | 'post_type'
  | 'sensitive'
  | 'quotes'
  | 'reposts'
  | 'reposted_by'

export const POST_ONLY: readonly PostOnly[] = [
  'author',
  'media',
  'post_type',
  'sensitive',
  'quotes',
  'reposts',
  'reposted_by',
]

const POST_ONLY_KEYS: Partial<Record<string, PostOnly>> = {
  from: 'author',
  has: 'media',
  is: 'post_type',
  sensitive: 'sensitive',
  quotes: 'quotes',
  reposts: 'reposts',
  'reposted-by': 'reposted_by',
}

/** What a term says only of posts, if it does; `has:link` is a bio's too. */
export function postOnly(node: Tree & { key?: string; value?: string }) {
  if (node.type !== 'atom' || !node.key) return
  if (node.key === 'has' && node.value === 'link') return
  return POST_ONLY_KEYS[node.key]
}

/** In the order a list names them. */
export const orderPostOnly = (found: Iterable<PostOnly>): PostOnly[] => {
  const set = new Set(found)
  return POST_ONLY.filter((name) => set.has(name))
}

/** A query tree, or the compiler's, which has constants besides. */
interface Tree {
  type: string
  items?: Tree[]
  item?: Tree
}

/**
 * A tree without the terms `drop` picks, dropped from their AND, OR and
 * `-` as a deleted tag is: a group left with one term is that term, an
 * empty one goes. Null when nothing is left.
 */
export function dropTerms<T extends Tree>(
  node: T,
  drop: (node: T) => boolean,
): T | null {
  if (node.type === 'and' || node.type === 'or') {
    const items = (node.items as T[]).flatMap((item) => {
      const kept = dropTerms(item, drop)
      if (!kept) return []
      return kept.type === node.type ? (kept.items as T[]) : [kept]
    })
    if (!items.length) return null
    return items.length === 1 ? items[0]! : { ...node, items }
  }
  if (node.type === 'not') {
    const item = dropTerms(node.item as T, drop)
    return item ? { ...node, item } : null
  }
  return drop(node) ? null : node
}

const hasKind = (node: QueryNode): boolean =>
  node.type === 'and' || node.type === 'or'
    ? node.items.some(hasKind)
    : node.type === 'not'
      ? hasKind(node.item)
      : isKind(node)

/** The tree without `type:` terms; null when nothing is left. */
const drop = (node: QueryNode) => dropTerms(node, isKind)

/**
 * A query without its `type:` terms, dropped from their AND, OR and `-`
 * as a deleted tag is, and the kind its top-level terms ask for, if any:
 * `type:profile` or `-type:post` accounts, the last one saying it when
 * several do. One inside an OR or a group says no kind.
 */
export function withoutKind(node: QueryNode | undefined): {
  node: QueryNode | undefined
  kind?: QueryKind
  /** Whether it had any `type:` term. */
  changed: boolean
} {
  if (!node || !hasKind(node)) return { node, changed: false }
  let kind: QueryKind | undefined
  for (const item of node.type === 'and' ? node.items : [node]) {
    const atom = item.type === 'not' ? item.item : item
    if (!isKind(atom) || atom.type !== 'atom') continue
    const named = atom.value === 'profile' ? 'profile' : 'post'
    kind = item.type === 'not' ? (named === 'post' ? 'profile' : 'post') : named
  }
  return {
    node: drop(node) ?? undefined,
    ...(kind ? { kind } : {}),
    changed: true,
  }
}
