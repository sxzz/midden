// Conditions that can never hold together: two values of a key each item
// has exactly one of (its platform and kind, post type, sensitive media,
// visibility, platform state), or a term and its own negation. A
// conjunction holding such a pair selects nothing, so the list says why
// instead of reading the library for it. Only pairs count: three
// conditions that exclude each other only all together still run.

import { printQuery } from './print.ts'
import type { CollectionFilter } from '#library/list.ts'
import type { QueryNode } from './ast.ts'
import type { Types } from './compile.ts'
import type { Contradiction } from '@midden/shared'

/** A condition on one domain: the values it allows, or excludes. */
export interface Condition {
  domain: string
  values: ReadonlySet<string>
  negated: boolean
  /** How the query language writes it. */
  term: string
}

type Constant = { type: 'all' | 'none'; start: number; end: number }
type Tree = QueryNode | Constant

/** Keys whose values exclude each other; `platform:` and `type:` are one. */
const EXCLUSIVE = new Set(['is', 'sensitive', 'protected', 'state'])
/**
 * Not compared: `note:` is a plain word for anyone but the admin, and a
 * word's search has a fuzzy tier its negation lacks; `folder:` is read as
 * what it says before this.
 */
const UNSTABLE = new Set(['note', 'folder'])

const typesOfPlatform = (types: Types, platform: string) => {
  const of = [...types.posts, ...types.accounts].filter((t) =>
    t.startsWith(`${platform}.`),
  )
  return of.length || !types.open
    ? of
    : [`${platform}.post`, `${platform}.profile`]
}

const kindOf = (types: Types, type: string) =>
  types.accounts.includes(type) || type.endsWith('.profile')
    ? 'profile'
    : 'post'

const anyOf = (terms: string[]) =>
  terms.length > 1 ? `(${terms.join(' OR ')})` : terms[0]!

/** A leaf or a negated leaf as a condition, if it is one. */
export function conditionOf(
  node: QueryNode,
  types: Types,
): Condition | undefined {
  const negated = node.type === 'not'
  const leaf = negated ? node.item : node
  const term = printQuery(node)
  if (leaf.type === 'hashtag')
    return {
      domain: `#${leaf.value}`,
      values: new Set([leaf.value]),
      negated,
      term,
    }
  if (leaf.type !== 'atom' || UNSTABLE.has(leaf.key)) return undefined
  const { key, value } = leaf
  if (key === 'platform') {
    if (!types.platforms.includes(value) && !types.open) return undefined
    return {
      domain: 'kind',
      values: new Set(typesOfPlatform(types, value)),
      negated,
      term,
    }
  }
  if (key === 'type')
    return {
      domain: 'kind',
      values: new Set(value === 'profile' ? types.accounts : types.posts),
      negated,
      term,
    }
  return {
    // Other keys' values may hold together: only a term and its negation.
    domain: EXCLUSIVE.has(key) ? key : `${key}:${value}`,
    values: new Set([value]),
    negated,
    term,
  }
}

/** The list filter's own conditions, as the query language writes them. */
export function filterConditions(
  filter: CollectionFilter,
  types: Types,
): Condition[] {
  const out: Condition[] = []
  const list = (raw?: string) => (raw ? raw.split(',').filter(Boolean) : [])
  const named = list(filter.entityType)
  if (named.length) {
    const platforms = [...new Set(named.map((t) => t.slice(0, t.indexOf('.'))))]
    const kinds = [...new Set(named.map((t) => kindOf(types, t)))]
    const all = [...new Set([...types.posts, ...types.accounts, ...named])]
    // The web's tabs and platform filter name every kind of some platforms:
    // said as `platform:` and `type:`, each where it narrows.
    const product = named.length === platforms.length * kinds.length
    if (product) {
      if (types.platforms.some((p) => !platforms.includes(p)))
        out.push({
          domain: 'kind',
          values: new Set(platforms.flatMap((p) => typesOfPlatform(types, p))),
          negated: false,
          term: anyOf(platforms.map((p) => `platform:${p}`)),
        })
      if (kinds.length === 1)
        out.push({
          domain: 'kind',
          values: new Set(all.filter((t) => kindOf(types, t) === kinds[0])),
          negated: false,
          term: `type:${kinds[0]}`,
        })
    } else {
      out.push({
        domain: 'kind',
        values: new Set(named),
        negated: false,
        term: anyOf(
          named.map(
            (t) =>
              `platform:${t.slice(0, t.indexOf('.'))} type:${kindOf(types, t)}`,
          ),
        ),
      })
    }
  }
  // Among a collection's related ones a repost is one of it, which `is:`
  // does not read.
  const postTypes = filter.relatedTo ? [] : [...new Set(list(filter.postType))]
  if (postTypes.length && postTypes.length < 3)
    out.push({
      domain: 'is',
      values: new Set(postTypes),
      negated: false,
      term: anyOf(postTypes.map((t) => `is:${t === 'post' ? 'original' : t}`)),
    })
  const one = (domain: string, value: string | undefined) => {
    if (value)
      out.push({
        domain,
        values: new Set([value]),
        negated: false,
        term: `${domain}:${value}`,
      })
  }
  one(
    'sensitive',
    filter.sensitive && (filter.sensitive === 'contains' ? 'yes' : 'no'),
  )
  one(
    'protected',
    filter.visibility && (filter.visibility === 'private' ? 'yes' : 'no'),
  )
  one('state', filter.sourceState)
  return out
}

/** Whether no item can meet both. */
function excludes(a: Condition, b: Condition): boolean {
  if (a.domain !== b.domain || (a.negated && b.negated)) return false
  if (!a.negated && !b.negated)
    return [...a.values].every((v) => !b.values.has(v))
  const [wanted, excluded] = a.negated ? [b, a] : [a, b]
  return [...wanted.values].every((v) => excluded.values.has(v))
}

export interface Checked {
  node: Tree
  /** Set when `node` selects nothing because of it. */
  contradiction?: Contradiction
}

/**
 * The tree with what selects nothing taken out: an AND holding a pair
 * that excludes each other (with `context`, the conditions around it),
 * an OR's branch that does, and the whole of an OR all of whose branches
 * do. Nothing else changes; a `-` is left as it is.
 */
export function withoutContradictions(
  node: Tree,
  context: readonly Condition[],
  types: Types,
): Checked {
  const none = (contradiction: Contradiction): Checked => ({
    node: { type: 'none', start: node.start, end: node.end },
    contradiction,
  })
  const clash = (seen: readonly Condition[], c: Condition) => {
    const other = seen.find((s) => excludes(s, c))
    return other && none({ terms: [other.term, c.term] })
  }
  const condition = (n: Tree) =>
    n.type === 'all' || n.type === 'none'
      ? undefined
      : conditionOf(n as QueryNode, types)
  switch (node.type) {
    case 'and': {
      const seen = [...context]
      for (const item of node.items) {
        const c = condition(item)
        if (!c) continue
        const found = clash(seen, c)
        if (found) return found
        seen.push(c)
      }
      let changed = false
      const items: QueryNode[] = []
      for (const item of node.items) {
        if (item.type !== 'or') {
          items.push(item)
          continue
        }
        const checked = withoutContradictions(item, seen, types)
        if (checked.node.type === 'none') return checked
        changed ||= checked.node !== item
        const kept = checked.node as QueryNode
        if (kept.type === 'and') items.push(...kept.items)
        else items.push(kept)
      }
      return { node: changed ? { ...node, items } : node }
    }
    case 'or': {
      const branches = node.items.map((item) =>
        withoutContradictions(item, context, types),
      )
      const kept = branches.filter((b) => b.node.type !== 'none')
      if (!kept.length) return none(branches[0]!.contradiction!)
      if (branches.every((b, i) => b.node === node.items[i])) return { node }
      const items = kept.flatMap((b) => {
        const n = b.node as QueryNode
        return n.type === 'or' ? n.items : [n]
      })
      return { node: items.length === 1 ? items[0]! : { ...node, items } }
    }
    case 'all':
    case 'none':
      return { node }
    default: {
      const c = condition(node)
      return (c && clash(context, c)) || { node }
    }
  }
}
