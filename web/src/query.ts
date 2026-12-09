// The query language in the web app: the list's `q` is a query (`docs/agent.md`
// section 6), read here with the server's own parser for instant feedback,
// and split into what the filter controls show and the rest. The search box
// shows both as one query; the address keeps the controls' part as their
// parameters and the rest as `q`, so a query and the controls it can be
// shown by are one list either way.
import {
  leaves,
  OWNER_LIMITS,
  parseQuery,
  printQuery,
  QueryError,
  SORTS,
  withoutKind,
  withoutSort,
  wordTerm,
  type Leaf,
  type QueryKind,
  type QueryNode,
  type SortTerm,
} from '@midden/server/query'
import { isPlatformId, PLATFORM_IDS, platformIdOf } from './platforms'
import { queryErrorText } from './query-errors'

export {
  KEYS,
  printQuery,
  SHARE_KEYS,
  withoutSort,
  type QueryNode,
} from '@midden/server/query'

export interface ReadQuery {
  node?: QueryNode
  /** The query in canonical form. */
  parsed: string
  error?: { message: string; position: number }
}

/**
 * A query as the server reads it, with the owner's limits; why it cannot
 * be read in the app's words (`query-errors.ts`).
 */
export function readQuery(text: string): ReadQuery {
  try {
    const node = parseQuery(text, OWNER_LIMITS)
    return { ...(node ? { node } : {}), parsed: printQuery(node) }
  } catch (error) {
    if (error instanceof QueryError)
      return {
        parsed: '',
        error: {
          message: queryErrorText(error.kind, error.detail, error.message),
          position: error.position,
        },
      }
    throw error
  }
}

const conjuncts = (node: QueryNode | undefined): QueryNode[] =>
  node ? (node.type === 'and' ? node.items : [node]) : []

const leavesOf = (node: QueryNode): Leaf[] =>
  leaves(node).map(({ leaf }) => leaf)

/**
 * The one platform a list holds, when its filter says so: its entity types
 * are one platform's, or its query requires `platform:` (a term every
 * result must meet), alone or together with the types. Otherwise (no
 * filter, several platforms, `platform:x OR platform:telegram`) none, and
 * its rows show each author's platform.
 */
export function listPlatform(
  query: string | URLSearchParams,
): string | undefined {
  const q = new URLSearchParams(query)
  const typed = (q.get('entity_type') || '').split(',').filter(Boolean)
  let platforms = typed.length
    ? new Set(typed.map(platformIdOf))
    : new Set<string>(PLATFORM_IDS)
  for (const n of conjuncts(readQuery(q.get('q') || '').node)) {
    if (n.type !== 'atom' || n.key !== 'platform') continue
    platforms = new Set(
      isPlatformId(n.value) && platforms.has(n.value) ? [n.value] : [],
    )
  }
  return platforms.size === 1 ? [...platforms][0] : undefined
}

/** Keys whose days are counted in a time zone. */
const DATED = new Set([
  'since',
  'until',
  'within',
  'saved',
  'saved-since',
  'saved-until',
])

/** Whether a query has dates: the list then needs the browser's zone. */
export function hasDates(text: string | null | undefined): boolean {
  if (!text?.trim()) return false
  const { node } = readQuery(text)
  return (
    !!node && leavesOf(node).some((l) => l.type === 'atom' && DATED.has(l.key))
  )
}

/**
 * Whether a query searches for words (and so ranks by relevance): its
 * top-level words and phrases, as the server's keyword search takes them.
 */
export function searchesWords(text: string | null | undefined): boolean {
  if (!text?.trim()) return false
  const { node, error } = readQuery(text)
  if (error) return true
  return conjuncts(node).some((n) => n.type === 'word' || n.type === 'phrase')
}

/**
 * The words a query searches for, to mark in what it finds: those of its
 * words and phrases not excluded, as typed when it does not read.
 */
export function wordsOf(text: string | null | undefined): string[] {
  if (!text?.trim()) return []
  const { node, error } = readQuery(text)
  if (error) return text.split(SPACES).filter(Boolean)
  const out: string[] = []
  const walk = (n: QueryNode) => {
    if (n.type === 'and' || n.type === 'or') n.items.forEach(walk)
    else if (n.type === 'word' || n.type === 'phrase') out.push(n.value)
  }
  if (node) walk(node)
  return out
}

/** Whether a query says more than words: what no control shows. */
export function hasTerms(text: string | null | undefined): boolean {
  if (!text?.trim()) return false
  const { node, error } = readQuery(text)
  if (error || !node) return !!error
  return conjuncts(node).some((n) => n.type !== 'word' && n.type !== 'phrase')
}

// --- Words only ---------------------------------------------------------------
// The basic mode's box searches words and reads no syntax: what it is given
// goes into `q` with anything the language would read otherwise quoted, so
// `is:repost` there finds the word, not reposts.

const SPACE = /\s/
const typed = (text: string) => text.trim().split(SPACES).filter(Boolean)

/** Words typed in the basic box as a query that finds those words. */
export function wordsQuery(text: string): string {
  return typed(text).map(wordTerm).join(' ')
}

/** Whether the language would read some of these words as syntax. */
export function looksLikeSyntax(text: string): boolean {
  return typed(text).some((word) => wordTerm(word) !== word)
}

/**
 * The words a query is, as the basic box shows them: only when it is
 * nothing but words, which `wordsQuery` writes back as the same query
 * (a phrase of several words, `-x` or `OR` are not); else undefined.
 */
export function plainWords(q: string): string | undefined {
  if (!q.trim()) return ''
  const { node, error, parsed } = readQuery(q)
  if (error || !node) return undefined
  const items = conjuncts(node)
  const words: string[] = []
  for (const item of items) {
    if (item.type !== 'word' && item.type !== 'phrase') return undefined
    if (SPACE.test(item.value)) return undefined
    words.push(item.value)
  }
  const text = words.join(' ')
  return readQuery(wordsQuery(text)).parsed === parsed ? text : undefined
}

// --- The controls' part -----------------------------------------------------

/** What the filter controls hold, in the address's own terms. */
export interface Controls {
  /** Platforms it may be on, any of them; none for any platform. */
  platforms: string[]
  tag: string[]
  tagMode: string
  notTag: string[]
  relOf: string[]
  rel: string
  /** 0 for the default. */
  relMin: number
  /** Post types it may be, any of them; none for any type. */
  postTypes: string[]
  authors: string[]
  media: string[]
  /** Media types it may not be. */
  notMedia: string[]
  visibility: string
  sensitive: string
  sourceState: string
  /**
   * Who brought it into the pool: `me` (`by:me`, 「我采集的」) or `not_me`
   * (`-by:me`). The address has no parameter for it: it rides in `q`.
   */
  addedBy: string
  /** Local days, as the date fields write them. */
  from: string
  to: string
  within: string
}

/** A value that would not read back as one bare value. */
const NEEDS_QUOTES = /[\s()"]/u
export const quoteValue = (raw: string) =>
  NEEDS_QUOTES.test(raw) || !raw ? `"${raw.replaceAll('"', '""')}"` : raw

const anyOf = (terms: string[]) =>
  terms.length > 1 ? `(${terms.join(' OR ')})` : (terms[0] ?? '')

const MEDIA_TERMS: Record<string, string> = {
  image: 'has:image',
  video: 'has:video',
  text: '-has:media',
  // Content a post carries beside its media, chosen with them.
  article: 'has:article',
  poll: 'has:poll',
}
const POST_TYPE_TERMS: Record<string, string> = {
  post: 'is:original',
  quote: 'is:quote',
  repost: 'is:repost',
}
/** `has:` values that are a media chip's own term. */
const HAS_MEDIA = new Set(['image', 'video', 'article', 'poll'])
/** The post types, in the order the chips list them. */
export const POST_TYPES = Object.keys(POST_TYPE_TERMS)
/** Each term's opposite: what an excluded choice writes. */
const NOT_MEDIA_TERMS: Record<string, string> = {
  image: '-has:image',
  video: '-has:video',
  text: 'has:media',
  article: '-has:article',
  poll: '-has:poll',
}
/** In the order the chips list them, so one set is always written one way. */
const ordered = (values: string[], terms: Record<string, string>) =>
  Object.keys(terms)
    .filter((value) => values.includes(value))
    .map((value) => terms[value]!)

/** What each `addedBy` writes. */
const ADDED_BY_TERMS: Record<string, string> = {
  me: 'by:me',
  not_me: '-by:me',
}

/** The choices that ride in `q` as terms: excluded media, then who added it. */
export const exclusionTerms = (
  c: Pick<Controls, 'notMedia' | 'addedBy'>,
): string[] => [
  ...ordered(c.notMedia, NOT_MEDIA_TERMS),
  ...(ADDED_BY_TERMS[c.addedBy] ? [ADDED_BY_TERMS[c.addedBy]!] : []),
]

/**
 * What wanted and excluded values of a choice that covers everything
 * (post types, platforms: each item is one of `all`, and one only) leave
 * selected, in `all`'s order: none when that is all of them, which is no
 * filter; undefined when it is none of them, which no selection says.
 * Excluding a value is selecting the others, so `-is:original` is quotes
 * and reposts.
 */
export function selection(
  all: readonly string[],
  wanted: readonly string[],
  excluded: readonly string[],
): string[] | undefined {
  const left = all.filter(
    (value) =>
      (!wanted.length || wanted.includes(value)) && !excluded.includes(value),
  )
  if (!left.length) return undefined
  return left.length === all.length ? [] : left
}

/** `by:me` or `-by:me` as the choice it says. */
function addedByOf(n: QueryNode): string | undefined {
  if (n.type === 'atom' && n.key === 'by' && n.value === 'me') return 'me'
  if (
    n.type === 'not' &&
    n.item.type === 'atom' &&
    n.item.key === 'by' &&
    n.item.value === 'me'
  )
    return 'not_me'
  return undefined
}

/** The post type each `is:` value says. */
const POST_TYPE_OF: Record<string, string> = {
  original: 'post',
  quote: 'quote',
  repost: 'repost',
}

/**
 * A term that excludes a media or post type, as the chip it excludes:
 * `-has:video` is video excluded, `has:media` text-only excluded.
 */
function exclusionOf(
  n: QueryNode,
): { media: string } | { postType: string } | { platform: string } | undefined {
  if (n.type === 'atom' && n.key === 'has' && n.value === 'media')
    return { media: 'text' }
  if (n.type !== 'not' || n.item.type !== 'atom') return undefined
  const { key, value } = n.item
  if (key === 'has' && HAS_MEDIA.has(value)) return { media: value }
  // Only its own values: not `constructor` and the like.
  const postType = key === 'is' ? POST_TYPE_OF[value] : undefined
  if (typeof postType === 'string') return { postType }
  if (key === 'platform' && isPlatformId(value)) return { platform: value }
  return undefined
}

/**
 * A list's `q` without the terms that say posts or accounts (`type:post`,
 * `-type:profile`, wherever they are), and the kind its top-level ones ask
 * for: the list's posts/accounts tab says that, never the query. Undefined when
 * it has none, or cannot be read.
 */
export function takeKind(
  text: string,
): { kind?: QueryKind; q: string } | undefined {
  const { node, error } = readQuery(text)
  if (error) return undefined
  const taken = withoutKind(node)
  if (!taken.changed) return undefined
  return {
    ...(taken.kind ? { kind: taken.kind } : {}),
    q: printQuery(taken.node),
  }
}

/** Terms after a query's own, which an OR there would otherwise swallow. */
export function joinQuery(q: string, terms: string[]): string {
  const own = q.trim()
  if (!terms.length) return own
  const { node, error } = readQuery(own)
  const first = !error && node?.type === 'or' ? `(${own})` : own
  return [first, ...terms].filter(Boolean).join(' ')
}

/**
 * The excluded media and post types a list's `q` says, and the rest of it.
 * The address has no parameters for them, so they ride in `q`. Excluded
 * post types come back as the types they leave beside `postTypes`, those
 * the address wants (the chips have no excluded state); when they leave
 * none, they stay in `q`, which says what no chip can. A query without
 * them comes back as it was.
 */
export function takeExclusions(
  text: string,
  postTypes: readonly string[] = [],
): {
  notMedia: string[]
  postTypes: string[]
  addedBy: string
  q: string
} {
  const none = { notMedia: [], postTypes: [...postTypes], addedBy: '', q: text }
  const { node, error } = readQuery(text)
  if (error || !node) return none
  const notMedia: string[] = []
  const notPostType: string[] = []
  let addedBy = ''
  const rest: QueryNode[] = []
  const typeTerms: QueryNode[] = []
  for (const n of conjuncts(node)) {
    const by = addedByOf(n)
    if (by && !addedBy) {
      addedBy = by
      continue
    }
    const found = exclusionOf(n)
    if (!found || 'platform' in found) rest.push(n)
    else if ('media' in found) {
      if (!notMedia.includes(found.media)) notMedia.push(found.media)
    } else {
      typeTerms.push(n)
      if (!notPostType.includes(found.postType))
        notPostType.push(found.postType)
    }
  }
  const types = notPostType.length
    ? selection(POST_TYPES, postTypes, notPostType)
    : [...postTypes]
  if (!types) rest.push(...typeTerms)
  if (!notMedia.length && (!notPostType.length || !types) && !addedBy)
    return none
  return {
    notMedia,
    postTypes: types ?? [...postTypes],
    addedBy,
    q: printQuery(
      rest.length > 1
        ? { type: 'and', items: rest, start: 0, end: 0 }
        : rest[0],
    ),
  }
}

/** A local day `days` after this one. */
function addDays(day: string, days: number) {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

/** How the box names tags and authors: by name and handle where known. */
export interface Names {
  tagName: (id: string) => string | undefined
  /** `@alice` for an author key, where that names it alone. */
  authorTerm?: (key: string) => string | undefined
}

/** The controls as query terms; tags by name, authors by handle, if known. */
export function controlTerms(
  c: Controls,
  { tagName, authorTerm }: Names,
): string[] {
  const tag = (id: string) => `tag:${quoteValue(tagName(id) ?? id)}`
  const terms: string[] = []
  if (c.platforms.length)
    terms.push(anyOf(ordered(c.platforms, PLATFORM_TERMS)))
  if (c.authors.length)
    terms.push(
      anyOf(
        c.authors.toSorted().map((key) => `from:${authorTerm?.(key) ?? key}`),
      ),
    )
  if (c.media.length)
    terms.push(anyOf(c.media.map((m) => MEDIA_TERMS[m] ?? `has:${m}`)))
  terms.push(...ordered(c.notMedia, NOT_MEDIA_TERMS))
  if (c.postTypes.length)
    terms.push(anyOf(ordered(c.postTypes, POST_TYPE_TERMS)))
  if (c.tag.length)
    if (c.tagMode === 'all') terms.push(...c.tag.map(tag))
    else terms.push(anyOf(c.tag.map(tag)))
  for (const id of c.notTag) terms.push(`-${tag(id)}`)
  if (c.rel && c.relOf.length) {
    const keys = [...new Set(c.relOf)].toSorted().join(',')
    terms.push(
      c.relMin ? `rel:${c.rel}:${c.relMin}:${keys}` : `rel:${c.rel}:${keys}`,
    )
  }
  if (c.visibility)
    terms.push(`protected:${c.visibility === 'private' ? 'yes' : 'no'}`)
  if (c.sensitive)
    terms.push(`sensitive:${c.sensitive === 'contains' ? 'yes' : 'no'}`)
  if (c.sourceState) terms.push(`state:${c.sourceState}`)
  if (ADDED_BY_TERMS[c.addedBy]) terms.push(ADDED_BY_TERMS[c.addedBy]!)
  if (c.within) terms.push(`saved:${c.within}`)
  else if (c.from && c.from === c.to) terms.push(`saved:${c.from}`)
  else {
    if (c.from) terms.push(`saved-since:${c.from}`)
    // The field names the last day; the term the day after it.
    if (c.to) terms.push(`saved-until:${addDays(c.to, 1)}`)
  }
  return terms.filter(Boolean)
}

/**
 * The whole query the box shows: the search's own part, then the
 * controls', then `after` (the order, `sort-term.ts`).
 */
export function composeQuery(
  q: string,
  c: Controls,
  names: Names,
  after: string[] = [],
): string {
  // An OR keeps its parentheses even alone (the parser echoes it without):
  // words typed after it would otherwise join its last side.
  return joinQuery(q, [...controlTerms(c, names), ...after].filter(Boolean))
}

const PLATFORM_TERMS: Record<string, string> = Object.fromEntries(
  PLATFORM_IDS.map((id) => [id, `platform:${id}`]),
)

const ACCOUNT_KEY = /^[^/\s:@]+\/[^/\s]+\/[^/\s]+$/
const WITHIN = /^\d+d$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const REL =
  /^(following|followers|mutual|following-only|followers-only):(?:(\d+):)?(.+)$/

const atomOf = (n: QueryNode, key: string) =>
  n.type === 'atom' && n.key === key ? n : undefined

/**
 * Split a query into what the controls show and the rest (`q`): each
 * top-level term a control says exactly, once, goes to it, and `sort:` to
 * the sort control (`sort`). `tagId` knows the tags by name or id;
 * `authorKey` the authors by the terms the box wrote for them (a key is
 * one already).
 */
export function splitQuery(
  whole: QueryNode | undefined,
  tagId: (ref: string) => string | undefined,
  authorKey: (term: string) => string | undefined = () => undefined,
): { controls: Partial<Controls>; q: string; sort?: SortTerm } {
  const { node, sort } = withoutSort(whole)
  const c: Partial<Controls> = {}
  const rest: QueryNode[] = []
  const tagsAnd: string[] = []
  // Excluded post types and platforms, said by the chips as the others
  // once every term is read, and their terms, kept if they cannot be.
  const notPostType: string[] = []
  const notPlatform: string[] = []
  const excludedTerms = {
    postType: [] as QueryNode[],
    platform: [] as QueryNode[],
  }
  for (const n of conjuncts(node)) {
    const atom = n.type === 'atom' ? n : undefined
    const items = n.type === 'or' ? n.items : [n]
    const v = atom?.value ?? ''
    // Media: one kind, or several as alternatives.
    const media = items.map((i) => {
      const has = atomOf(i, 'has')?.value ?? ''
      if (HAS_MEDIA.has(has)) return has
      return i.type === 'not' && atomOf(i.item, 'has')?.value === 'media'
        ? 'text'
        : ''
    })
    if (
      !c.media &&
      media.every(Boolean) &&
      new Set(media).size === media.length
    ) {
      c.media = media
      continue
    }
    // Authors by key, the author control's own values, or by the handle
    // the box wrote for one.
    const authors = items.map((i) => {
      const value = atomOf(i, 'from')?.value ?? ''
      return ACCOUNT_KEY.test(value) ? value : authorKey(value)
    })
    if (!c.authors && authors.every(Boolean)) {
      c.authors = [...new Set(authors as string[])]
      continue
    }
    // Tags: all of several, or any of them, not both.
    const anyTags = items.map((i) => {
      const t = atomOf(i, 'tag')
      return t ? tagId(t.value) : undefined
    })
    if (
      n.type === 'or' &&
      !c.tag &&
      !tagsAnd.length &&
      anyTags.every(Boolean)
    ) {
      c.tag = [...new Set(anyTags as string[])]
      c.tagMode = ''
      continue
    }
    if (atom?.key === 'tag' && !c.tag && tagId(v)) {
      tagsAnd.push(tagId(v)!)
      continue
    }
    if (n.type === 'not' && atomOf(n.item, 'tag')) {
      const id = tagId((n.item as Leaf).value)
      if (id) {
        c.notTag = [...new Set([...(c.notTag ?? []), id])]
        continue
      }
    }
    // Platforms: one, or several as alternatives.
    const platforms = items.map((i) => {
      const value = atomOf(i, 'platform')?.value
      return value && isPlatformId(value) ? value : undefined
    })
    if (
      !c.platforms &&
      platforms.every(Boolean) &&
      new Set(platforms).size === platforms.length
    ) {
      c.platforms = PLATFORM_IDS.filter((id) => platforms.includes(id))
      continue
    }
    const excluded = exclusionOf(n)
    if (excluded && 'media' in excluded) {
      c.notMedia = [...new Set([...(c.notMedia ?? []), excluded.media])]
      continue
    }
    if (excluded && 'postType' in excluded) {
      notPostType.push(excluded.postType)
      excludedTerms.postType.push(n)
      continue
    }
    if (excluded && 'platform' in excluded) {
      notPlatform.push(excluded.platform)
      excludedTerms.platform.push(n)
      continue
    }
    // Post types: one, or several as alternatives.
    const postTypes = items.map((i) => {
      const value = atomOf(i, 'is')?.value
      return value ? POST_TYPE_OF[value] : undefined
    })
    if (
      !c.postTypes &&
      postTypes.every((t) => typeof t === 'string') &&
      new Set(postTypes).size === postTypes.length
    ) {
      // In the chips' order, as the address keeps them.
      c.postTypes = Object.keys(POST_TYPE_TERMS).filter((t) =>
        postTypes.includes(t),
      )
      continue
    }
    if (atom?.key === 'protected' && !c.visibility) {
      c.visibility = v === 'yes' ? 'private' : 'public'
      continue
    }
    if (atom?.key === 'sensitive' && !c.sensitive) {
      c.sensitive = v === 'yes' ? 'contains' : 'not_contains'
      continue
    }
    if (atom?.key === 'state' && !c.sourceState) {
      c.sourceState = v
      continue
    }
    const by = addedByOf(n)
    if (by && !c.addedBy) {
      c.addedBy = by
      continue
    }
    if (atom?.key === 'rel' && !c.rel) {
      const [, set, min, accounts] = REL.exec(v) ?? []
      const keys = accounts?.split(',') ?? []
      if (set && keys.every((k) => ACCOUNT_KEY.test(k))) {
        c.rel = set
        c.relOf = keys
        c.relMin = min ? Number(min) : 0
        continue
      }
    }
    const dated = !!(c.within || c.from || c.to)
    if (atom?.key === 'saved' && !dated) {
      if (WITHIN.test(v)) {
        c.within = v
        continue
      }
      if (DAY.test(v)) {
        c.from = v
        c.to = v
        continue
      }
    }
    if (atom?.key === 'saved-since' && !c.within && !c.from && DAY.test(v)) {
      c.from = v
      continue
    }
    if (atom?.key === 'saved-until' && !c.within && !c.to && DAY.test(v)) {
      c.to = addDays(v, -1)
      continue
    }
    rest.push(n)
  }
  // All of them is no filter; none of them stays the query's.
  if (c.postTypes || notPostType.length) {
    const types = selection(POST_TYPES, c.postTypes ?? [], notPostType)
    if (types) c.postTypes = types
    else rest.push(...excludedTerms.postType)
  }
  if (c.platforms || notPlatform.length) {
    const left = selection(PLATFORM_IDS, c.platforms ?? [], notPlatform)
    if (left) c.platforms = left
    else rest.push(...excludedTerms.platform)
  }
  if (tagsAnd.length) {
    c.tag = [...new Set(tagsAnd)]
    c.tagMode = c.tag.length > 1 ? 'all' : ''
  }
  // A tag wanted and excluded at once selects nothing; the list's own
  // filter refuses it, so the query keeps saying it.
  const both = (c.notTag ?? []).filter((id) => c.tag?.includes(id))
  if (both.length) {
    c.notTag = c.notTag!.filter((id) => !both.includes(id))
    for (const id of both)
      rest.push({
        type: 'not',
        item: { type: 'atom', key: 'tag', value: id, start: 0, end: 0 },
        start: 0,
        end: 0,
      })
  }
  const q = printQuery(
    rest.length > 1 ? { type: 'and', items: rest, start: 0, end: 0 } : rest[0],
  )
  return { controls: c, q, ...(sort ? { sort } : {}) }
}

// --- Highlighting -------------------------------------------------------------

/** A piece of a query as it is shown: what part of the grammar it is. */
export interface Token {
  text: string
  /** `key`: `from:`, `#`; `value`: what follows; `op`: OR, -, ( ) and quotes. */
  kind: 'key' | 'value' | 'op' | 'word' | 'space'
}

const OPERATOR = /^(?:OR\b|[-()])/
const SPACE_RUN = /^\s+/
const LEX =
  /(\s+)|(OR\b|[-()])|("(?:[^"]|"")*"?)|([#＃])([^\s()]*)|([a-z][a-z-]*:)("(?:[^"]|"")*"?|[^\s()]*)|([^\s()]+)/gy

/** Tokens by the shapes of the grammar, for text the parser cannot read. */
function lex(text: string): Token[] {
  const out: Token[] = []
  LEX.lastIndex = 0
  let m: RegExpExecArray | null
  while (LEX.lastIndex < text.length && (m = LEX.exec(text))) {
    if (m[1]) out.push({ text: m[1], kind: 'space' })
    else if (m[2]) out.push({ text: m[2], kind: 'op' })
    else if (m[3]) out.push({ text: m[3], kind: 'word' })
    else if (m[4]) {
      out.push({ text: m[4], kind: 'key' })
      if (m[5]) out.push({ text: m[5], kind: 'value' })
    } else if (m[6]) {
      out.push({ text: m[6], kind: 'key' })
      if (m[7]) out.push({ text: m[7], kind: 'value' })
    } else if (m[8]) out.push({ text: m[8], kind: 'word' })
  }
  if (LEX.lastIndex < text.length)
    out.push({ text: text.slice(LEX.lastIndex), kind: 'word' })
  return out
}

/**
 * A query in pieces to colour: by the parser's own terms where it reads
 * (each term's span, its key up to the colon), and by their shapes where
 * it does not (a term still being typed).
 */
export function highlight(text: string): Token[] {
  const { node, error } = readQuery(text)
  if (error || !node) return lex(text)
  const out: Token[] = []
  let at = 0
  /** What lies between terms: spaces and operators. */
  const between = (end: number) => {
    while (at < end) {
      const rest = text.slice(at, end)
      const space = SPACE_RUN.exec(rest)
      const op = OPERATOR.exec(rest)
      const piece = space?.[0] ?? op?.[0] ?? rest[0]!
      out.push({ text: piece, kind: space ? 'space' : 'op' })
      at += piece.length
    }
  }
  for (const leaf of leavesOf(node).toSorted((a, b) => a.start - b.start)) {
    between(leaf.start)
    const term = text.slice(leaf.start, leaf.end)
    switch (leaf.type) {
      case 'atom': {
        const colon = term.indexOf(':') + 1
        out.push({ text: term.slice(0, colon), kind: 'key' })
        if (term.length > colon)
          out.push({ text: term.slice(colon), kind: 'value' })

        break
      }
      case 'hashtag': {
        out.push(
          { text: term.slice(0, 1), kind: 'key' },
          { text: term.slice(1), kind: 'value' },
        )

        break
      }
      case 'phrase': {
        out.push({ text: term, kind: 'word' })

        break
      }
      default:
        out.push({ text: term, kind: 'word' })
    }
    at = leaf.end
  }
  between(text.length)
  return out
}

// --- Completion ---------------------------------------------------------------

/** Values a key takes from a short list, as the help lists them. */
export const KEY_VALUES: Partial<Record<string, string[]>> = {
  is: ['original', 'quote', 'repost'],
  has: ['image', 'video', 'media', 'link', 'article', 'poll'],
  type: ['post', 'profile'],
  state: ['deleted', 'suspended', 'author_deleted'],
  by: ['me'],
  sensitive: ['yes', 'no'],
  protected: ['yes', 'no'],
  platform: PLATFORM_IDS,
  lang: ['ja', 'zh', 'zh-Hans', 'zh-Hant', 'ko', 'en', 'es', 'fr', 'de', 'pt'],
  rel: [
    'following:',
    'followers:',
    'mutual:',
    'following-only:',
    'followers-only:',
  ],
  // Each order, then its other direction (relevance has none).
  sort: SORTS.flatMap((sort) =>
    sort === 'relevance' ? [sort] : [sort, `${sort}-asc`],
  ),
}

/** Keys whose value is an account. */
const HANDLE_KEYS = new Set([
  'from',
  'mentions',
  'reposted-by',
  'quotes',
  'reposts',
])

/** What the term at the caret is, and what completes it. */
export interface Completing {
  /** Where the replaced text starts and ends. */
  start: number
  end: number
  /** What is written before the value (`-from:`, `#`), kept. */
  lead: string
  /** The part of the value typed so far. */
  prefix: string
  /** Where the values come from. */
  source:
    | { kind: 'keys' }
    | { kind: 'values'; values: string[] }
    | {
        kind: 'remote'
        remote: 'handle' | 'tag' | 'folder' | 'hashtag' | 'domain'
      }
}

const TERM_START = /[\s(]/
const TERM_END = /[\s)]/
const QUOTE = /"/g
const KEY_LIKE = /^[a-z-]+$/i
const SPACES = /\s+/

/**
 * The term the caret is in or right after, and what can complete it;
 * undefined when nothing can (inside a phrase, a word with no key).
 * `valuesOf` may give a key's values for the query around the term
 * (`rest`), in place of `KEY_VALUES`: the orders a list can take.
 */
export function completing(
  text: string,
  caret: number,
  keys: readonly string[],
  valuesOf?: (key: string, rest: string) => string[] | undefined,
): Completing | undefined {
  const head = text.slice(0, caret)
  // In quotes: a value (`tag:"to r`) is completed, a phrase is not.
  const open = (head.match(QUOTE)?.length ?? 0) % 2 ? head.lastIndexOf('"') : -1
  if (open !== -1 && text[open - 1] !== ':') return undefined
  let start = open === -1 ? caret : open
  while (start > 0 && !TERM_START.test(text[start - 1]!)) start--
  let end = caret
  if (open === -1) while (end < text.length && !TERM_END.test(text[end]!)) end++
  else {
    const close = text.indexOf('"', caret)
    end = close === -1 ? text.length : close + 1
  }
  let term = text.slice(start, caret)
  let lead = ''
  if (term.startsWith('-')) {
    lead = '-'
    term = term.slice(1)
  }
  if (term.startsWith('#') || term.startsWith('＃'))
    return {
      start,
      end,
      lead: `${lead}#`,
      prefix: term.slice(1),
      source: { kind: 'remote', remote: 'hashtag' },
    }
  const colon = term.indexOf(':')
  if (colon === -1)
    return term &&
      KEY_LIKE.test(term) &&
      keys.some((k) => k.startsWith(term.toLowerCase()) && k !== term)
      ? { start, end, lead, prefix: term, source: { kind: 'keys' } }
      : undefined
  const key = term.slice(0, colon).toLowerCase()
  if (!keys.includes(key)) return undefined
  let value = term.slice(colon + 1)
  let keyLead = `${lead}${key}:`
  if (value.startsWith('"')) {
    keyLead += '"'
    value = value.slice(1)
  }
  if (key === 'rel') {
    // `rel:following:@a,@b`: the set, then accounts after `:` or `,`.
    const cut = Math.max(value.lastIndexOf(':'), value.lastIndexOf(','))
    if (cut === -1)
      return {
        start,
        end,
        lead: keyLead,
        prefix: value,
        source: { kind: 'values', values: KEY_VALUES.rel! },
      }
    return {
      start,
      end,
      lead: keyLead + value.slice(0, cut + 1),
      prefix: value.slice(cut + 1),
      source: { kind: 'remote', remote: 'handle' },
    }
  }
  if (HANDLE_KEYS.has(key)) {
    // `x:@al`: the platform stays, the handle is completed.
    const at = value.indexOf('@')
    return {
      start,
      end,
      lead: keyLead + (at > 0 ? value.slice(0, at) : ''),
      prefix: at > 0 ? value.slice(at) : value,
      source: { kind: 'remote', remote: 'handle' },
    }
  }
  if (key === 'tag' || key === 'folder' || key === 'domain')
    return {
      start,
      end,
      lead: keyLead,
      prefix: value,
      source: { kind: 'remote', remote: key },
    }
  const values =
    valuesOf?.(key, `${text.slice(0, start)}${text.slice(end)}`) ??
    KEY_VALUES[key]
  return values
    ? {
        start,
        end,
        lead: keyLead,
        prefix: value,
        source: { kind: 'values', values },
      }
    : undefined
}
