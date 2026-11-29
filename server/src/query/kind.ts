// Posts or accounts (`type:post`, `type:profile`): a folder holds both and
// never keeps which, and the web's 帖子/账号 tab says it instead of the
// query. Plain tree work, so the web reads queries the same way.
import type { QueryNode } from './ast.ts'

/** What one list shows: posts or accounts. */
export type QueryKind = 'post' | 'profile'

const isKind = (node: QueryNode) => node.type === 'atom' && node.key === 'type'

const hasKind = (node: QueryNode): boolean =>
  node.type === 'and' || node.type === 'or'
    ? node.items.some(hasKind)
    : node.type === 'not'
      ? hasKind(node.item)
      : isKind(node)

/** The tree without `type:` terms; null when nothing is left. */
function drop(node: QueryNode): QueryNode | null {
  switch (node.type) {
    case 'and':
    case 'or': {
      // A group left with one term is that term, and one of the same
      // operator joins its parent, as reading the printed query would.
      const items = node.items.flatMap((item) => {
        const kept = drop(item)
        return kept ? (kept.type === node.type ? kept.items : [kept]) : []
      })
      if (!items.length) return null
      return items.length === 1 ? items[0]! : { ...node, items }
    }
    case 'not': {
      const item = drop(node.item)
      return item ? { ...node, item } : null
    }
    default:
      return isKind(node) ? null : node
  }
}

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
