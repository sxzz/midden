import { bothExtras } from '#agent/query.ts'
import { AppError } from '#errors.ts'
import { OWNER_LIMITS } from '#query/ast.ts'
import { compileQuery } from '#query/compile.ts'
import { PUBLIC } from '#users/principal.ts'
import { listProfileChanges, type ProfileChanges } from './changes.ts'
import { narrowedCounts, selectionCounts, type Selection } from './counts.ts'
import { collectionFilter, type FilterParams } from './filter-query.ts'
import {
  followGraph,
  type FollowGraph,
  type GraphQuery,
} from './follow-graph.ts'
import {
  followCounts,
  listFollowChanges,
  type FollowChanges,
  type FollowCounts,
} from './follows.ts'
import { accountsOnly, ignoredOf, withoutPostOnly } from './kind-filter.ts'
import {
  listAuthors,
  listCollections,
  type Author,
  type AuthorFilter,
  type CollectionFilter,
  type FilterCounts,
  type Narrowing,
  type QueryExtra,
} from './list.ts'
import {
  getCollection,
  getHistoryPoint,
  listCounts,
  listHistory,
  type CountsSeries,
  type HistoryPoint,
} from './read.ts'
import { openShare, type OpenShare, type ShareTarget } from './shares.ts'
import { suggestWithin, type Suggestion, type SuggestKind } from './suggest.ts'
import type { PostOnly } from '#query/kind.ts'
import type { SortTerm } from '#query/sort.ts'
import type {
  CollectionView,
  EntityVersionView,
  EntityView,
  IncomingRelation,
  Page,
  ReadContext,
} from './views.ts'
import type { Contradiction } from '@midden/shared'

/**
 * Public reads (shares). Every read opens the share and checks that what it
 * asks for is inside the share's scope as it is now; anything else is
 * `not_found`, the same answer as for what does not exist. What comes back
 * is the private view with the owner's own records taken out, and links
 * only to collections inside the scope.
 */

/** What a public address opens. */
export interface PublicShare {
  /**
   * The slug as stored: the address asked for may spell it otherwise (case,
   * NFC, emoji variation selectors), and the web app moves to this one.
   */
  slug: string
  target: ShareTarget
  /** For a shared collection: the collection. */
  collection_id?: string
  /** For a shared folder: its name and how much of each kind it holds. */
  name?: string
  posts?: number
  profiles?: number
}

/**
 * A public list: a shared folder's, or the attached posts of a profile the
 * share shows. A visitor filters and orders it as the private list, except
 * by tag, which would name the owner's tags, by save date or size, which
 * public views leave out, and by follows (relations), whose accounts reach
 * beyond the share. Their `q` is a query of the query language, read in
 * a share's sight (`PUBLIC`): what reaches beyond the share is refused.
 */
export interface PublicListQuery extends Omit<
  FilterParams,
  | 'tag'
  | 'tag_mode'
  | 'not_tag'
  | 'rel_of'
  | 'rel'
  | 'rel_min'
  | 'related_to'
  | 'saved_from'
  | 'saved_before'
  | 'saved_within'
  | 'sort'
> {
  sort?: '' | 'relevance' | 'published' | 'updated' | 'followers' | 'following'
  /** A profile's attached posts instead of the folder's own list. */
  related_to?: string
  cursor?: string
}

/**
 * A public list without a chosen order shows the newest posts first, or
 * the visitor's search results by relevance. An account has no post time
 * and counts as published when last updated.
 */
const PUBLIC_SORT = 'published'

function folderSelectionOf(share: OpenShare): Selection {
  if (share.target !== 'folder') throw new AppError('not_found')
  return share.selection!
}

/** The share behind a slug, its folder's query read with the platforms'. */
const open = (ctx: ReadContext, slug: string) =>
  openShare(ctx.db, slug, ctx.platforms.types())

export function getPublicShare(ctx: ReadContext, slug: string): PublicShare {
  const share = open(ctx, slug)
  if (share.target === 'collection')
    return {
      slug: share.slug,
      target: 'collection',
      collection_id: share.target_id,
    }
  // The same cached counts the folder list shows, by root type.
  const { types } = selectionCounts(ctx.db, folderSelectionOf(share))
  const count = (kind: 'post' | 'profile') =>
    Object.entries(types)
      .filter(([type]) => type.endsWith(`.${kind}`))
      .reduce((sum, [, n]) => sum + n, 0)
  return {
    slug: share.slug,
    target: 'folder',
    name: share.name!,
    posts: count('post'),
    profiles: count('profile'),
  }
}

/** Keep a link to a saved collection only where the share reaches it. */
function linkWithin(entity: EntityView, linkable: Set<string>): void {
  delete entity.id
  delete entity.version_id
  if (entity.saved_collection_id && !linkable.has(entity.saved_collection_id)) {
    delete entity.saved_collection_id
    // The language of a saved text shown anyway stays; an account's, read
    // from a bio the share does not show, goes.
    if (!entity.saved_text) delete entity.saved_lang
  }
  if (entity.current) delete (entity.current as Partial<EntityVersionView>).id
  if (entity.saved_author) linkWithin(entity.saved_author, linkable)
  for (const mention of entity.saved_mentions ?? [])
    linkWithin(mention, linkable)
  for (const tagged of entity.saved_photo_tags ?? [])
    linkWithin(tagged, linkable)
  if (entity.saved_reference)
    linkWithin(entity.saved_reference.entity, linkable)
}

function savedLinks(view: CollectionView): string[] {
  const ids: string[] = []
  const add = (entity?: EntityView) => {
    if (!entity) return
    if (entity.saved_collection_id) ids.push(entity.saved_collection_id)
    add(entity.saved_author)
    for (const mention of entity.saved_mentions ?? []) add(mention)
    for (const tagged of entity.saved_photo_tags ?? []) add(tagged)
    add(entity.saved_reference?.entity)
  }
  for (const entity of view.graph?.entities ?? []) add(entity)
  for (const relation of view.incoming_relations ?? []) {
    add(relation.entity)
    add(relation.author)
  }
  add(view.linked_account)
  return ids
}

/**
 * Who reposted or quoted this, as far as the share reaches. An account
 * outside it keeps only its name and avatar, linking to the platform; a
 * post outside it is left out.
 */
function incomingWithin(
  relations: IncomingRelation[],
  linkable: Set<string>,
): IncomingRelation[] {
  const kept: IncomingRelation[] = []
  for (const relation of relations) {
    const saved = relation.entity.saved_collection_id
    if (saved && linkable.has(saved)) kept.push(relation)
    else if (relation.entity.type.endsWith('.profile')) {
      const { name, username } = relation.entity.data
      kept.push({
        type: relation.type,
        entity: {
          key: relation.entity.key,
          type: relation.entity.type,
          external_id: relation.entity.external_id,
          data: { name, username },
          assets: relation.entity.assets?.filter((a) => a.purpose === 'avatar'),
        },
      })
    }
  }
  for (const relation of kept) {
    linkWithin(relation.entity, linkable)
    if (relation.author) linkWithin(relation.author, linkable)
  }
  return kept
}

/** The private view without the owner's records or links out of scope. */
function publicViews(
  share: OpenShare,
  views: CollectionView[],
): CollectionView[] {
  const linkable = share.scope.contains([
    ...new Set(views.flatMap((view) => savedLinks(view))),
  ])
  for (const view of views) {
    delete view.saved_at
    delete view.storage_bytes
    for (const entity of view.graph?.entities ?? [])
      linkWithin(entity, linkable)
    if (view.linked_account) linkWithin(view.linked_account, linkable)
    if (view.incoming_relations) {
      const kept = incomingWithin(view.incoming_relations, linkable)
      if (kept.length) view.incoming_relations = kept
      else delete view.incoming_relations
    }
  }
  return views
}

/** The share, if it reaches this collection. */
function within(ctx: ReadContext, slug: string, id: string): OpenShare {
  const share = open(ctx, slug)
  if (!share.scope.contains([id]).has(id)) throw new AppError('not_found')
  return share
}

/**
 * What a public list starts from: a profile's attached posts when the share
 * shows that profile, else the shared folder's filter.
 */
function listedBy(share: OpenShare, relatedTo: string | undefined): Selection {
  if (!relatedTo) return folderSelectionOf(share)
  const posts = share.scope.profilePosts(relatedTo)
  if (!posts) throw new AppError('not_found')
  return { filter: posts }
}

/**
 * What a visitor's filters may say: only what narrows a list, on what a
 * public view shows (the source state is public on the platform too).
 */
const NARROWING = [
  'q',
  'entityType',
  'mediaType',
  'visibility',
  'authors',
  'sensitive',
  'postType',
  'sourceState',
] as const

const said = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && value !== ''

/**
 * The visitor's filters and query as a narrowing, and the query's SQL
 * besides. The query is compiled in a share's sight; whatever it says in
 * the filter's terms beyond a narrowing is refused, never dropped, as
 * dropping it would select more.
 */
function visitorNarrowing(
  ctx: ReadContext,
  params: Omit<PublicListQuery, 'related_to' | 'cursor'>,
): {
  narrow: Narrowing
  extra?: QueryExtra
  ignored: PostOnly[]
  sort?: SortTerm
} {
  const given = collectionFilter(params)
  // On the accounts tab what only posts have is left out, the visitor's
  // own conditions alone: the share's are its reach, never widened.
  const accounts = accountsOnly(given.entityType)
  const { filter: visitor, ignored } = accounts
    ? withoutPostOnly(given)
    : { filter: given, ignored: [] }
  const own: Narrowing = {}
  for (const key of NARROWING)
    if (key !== 'q' && said(visitor[key]))
      Object.assign(own, { [key]: visitor[key] })
  const q = visitor.q?.trim()
  const compiled = q
    ? compileQuery(q, {
        db: ctx.db,
        types: ctx.platforms.types(),
        principal: PUBLIC,
        kind: 'all',
        filter: own,
        // The share is what it starts from.
        scoped: true,
        limits: OWNER_LIMITS,
        prefix: 'visitor',
        ignorePostTerms: accounts,
        ...(visitor.timeZone ? { timeZone: visitor.timeZone } : {}),
      })
    : undefined
  // The query's `sort:` orders the list, as the visitor's own order would.
  const {
    sort: _sort,
    order: _order,
    ...filter
  }: CollectionFilter = compiled?.filter ?? own
  const narrow: Narrowing = {}
  for (const [key, value] of Object.entries(filter)) {
    if (!said(value)) continue
    if (!(NARROWING as readonly string[]).includes(key))
      throw new AppError('invalid_filter')
    Object.assign(narrow, { [key]: value })
  }
  return {
    narrow,
    ...(compiled?.extra ? { extra: compiled.extra } : {}),
    ignored: ignoredOf(ignored, compiled?.ignored),
    ...(compiled?.sort ? { sort: compiled.sort } : {}),
  }
}

/**
 * What a public list selects, and from where its page goes on: the shared
 * folder's filter, or a profile's attached posts, narrowed by the visitor's
 * filters and query, which are added to it, never in place of it. The
 * visitor's order replaces the folder's; without one, the newest posts
 * come first, or what their words find best.
 */
function publicSelection(
  ctx: ReadContext,
  share: OpenShare,
  query: PublicListQuery,
) {
  const { related_to: relatedTo, cursor, ...params } = query
  const { filter: base, extra } = listedBy(share, relatedTo || undefined)
  const visitor = visitorNarrowing(ctx, params)
  // Only the visitor's own terms are named: the share's query is not theirs.
  const contradiction = visitor.extra?.contradiction
  return {
    ...(contradiction ? { contradiction } : {}),
    base: {
      ...base,
      // The query's `sort:` first, then the visitor's order.
      sort:
        visitor.sort?.sort ||
        params.sort ||
        (visitor.narrow.q?.trim() ? 'relevance' : PUBLIC_SORT),
      order: visitor.sort
        ? (visitor.sort.order ?? 'desc')
        : params.order || 'desc',
    },
    narrow: visitor.narrow,
    extra: bothExtras(extra, visitor.extra),
    cursor: cursor || undefined,
    ignored: visitor.ignored,
  }
}

/** A shared folder's list, or the attached posts of a profile the share shows. */
export function listPublicCollections(
  ctx: ReadContext,
  slug: string,
  query: PublicListQuery,
): Page<CollectionView> & { contradiction?: Contradiction } {
  const share = open(ctx, slug)
  const { base, narrow, extra, cursor, contradiction } = publicSelection(
    ctx,
    share,
    query,
  )
  const page = listCollections(ctx, base, cursor, narrow, undefined, extra)
  return {
    items: publicViews(share, page.items),
    ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
    ...(contradiction ? { contradiction } : {}),
  }
}

/** How much a public list holds over all its pages, by root type. */
export function countPublicCollections(
  ctx: ReadContext,
  slug: string,
  query: PublicListQuery,
): FilterCounts & { ignored?: PostOnly[]; contradiction?: Contradiction } {
  const share = open(ctx, slug)
  const { base, narrow, extra, ignored, contradiction } = publicSelection(
    ctx,
    share,
    query,
  )
  return {
    ...narrowedCounts(ctx.db, base, narrow, extra),
    ...(ignored.length ? { ignored } : {}),
    ...(contradiction ? { contradiction } : {}),
  }
}

/**
 * The authors of what a public list starts from, counted within it: the
 * author picker of a shared folder or profile, which names no one else.
 */
export function listPublicAuthors(
  ctx: ReadContext,
  slug: string,
  input: AuthorFilter & { related_to?: string },
): Page<Author> {
  const share = open(ctx, slug)
  const { related_to: relatedTo, ...filter } = input
  const listed = listedBy(share, relatedTo || undefined)
  return listAuthors(ctx, filter, listed.filter, listed.extra)
}

/**
 * What the query box offers a visitor: from what the share lists alone (a
 * profile's attached posts when it shows that profile), counted within it.
 */
export function suggestPublic(
  ctx: ReadContext,
  slug: string,
  kind: SuggestKind,
  prefix?: string,
  relatedTo?: string,
): Suggestion[] {
  const share = open(ctx, slug)
  return suggestWithin(ctx.db, listedBy(share, relatedTo), kind, prefix)
}

export function getPublicCollection(
  ctx: ReadContext,
  slug: string,
  id: string,
): CollectionView {
  const share = within(ctx, slug, id)
  return publicViews(share, [getCollection(ctx, id)])[0]!
}

export function listPublicHistory(
  ctx: ReadContext,
  slug: string,
  id: string,
  cursor?: string,
): Page<HistoryPoint> {
  within(ctx, slug, id)
  return listHistory(ctx, id, cursor)
}

export function getPublicHistoryPoint(
  ctx: ReadContext,
  slug: string,
  id: string,
  captureId: string,
): CollectionView {
  const share = within(ctx, slug, id)
  return publicViews(share, [getHistoryPoint(ctx, id, captureId)])[0]!
}

export function listPublicCounts(
  ctx: ReadContext,
  slug: string,
  id: string,
  limit?: number,
): CountsSeries {
  within(ctx, slug, id)
  return listCounts(ctx, id, limit)
}

export function listPublicProfileChanges(
  ctx: ReadContext,
  slug: string,
  id: string,
  limit?: number,
): ProfileChanges {
  const share = within(ctx, slug, id)
  const changes = listProfileChanges(ctx, id, limit)
  // A pinned post the share does not reach is only its address on the
  // platform, as an unsaved one is.
  const posts = changes.items.flatMap((item) =>
    item.fields.flatMap((f) =>
      f.field === 'pinned' ? [...f.before, ...f.after] : [],
    ),
  )
  const linkable = share.scope.contains([
    ...new Set(posts.flatMap((post) => post.collection_id ?? [])),
  ])
  for (const post of posts)
    if (post.collection_id && !linkable.has(post.collection_id)) {
      delete post.collection_id
      delete post.text
      delete post.lang
    }
  return changes
}

export function getPublicFollowCounts(
  ctx: ReadContext,
  slug: string,
  id: string,
): FollowCounts {
  within(ctx, slug, id)
  return followCounts(ctx, id)
}

/**
 * A shared profile's follow changes. Every account keeps its name and
 * avatar; only those the share reaches link to their saved profile.
 */
export function listPublicFollowChanges(
  ctx: ReadContext,
  slug: string,
  id: string,
  limit?: number,
): FollowChanges {
  const share = within(ctx, slug, id)
  const changes = listFollowChanges(ctx, id, limit)
  const linkable = share.scope.contains([
    ...new Set(
      changes.items.flatMap((item) =>
        item.account.collection_id ? [item.account.collection_id] : [],
      ),
    ),
  ])
  for (const { account } of changes.items)
    if (account.collection_id && !linkable.has(account.collection_id)) {
      delete account.collection_id
      // Its name stays; the language of a bio the share does not show goes.
      delete account.lang
    }
  return changes
}

/**
 * A shared profile's follow graph, under the rule of its follow changes:
 * every account keeps its name and avatar, only those the share reaches
 * link to their saved profile.
 */
export function getPublicFollowGraph(
  ctx: ReadContext,
  slug: string,
  id: string,
  query?: GraphQuery,
): FollowGraph {
  const share = within(ctx, slug, id)
  // Whose follows mark the nodes is the owner's to see.
  const graph = followGraph(ctx, id, {
    kinds: query?.kinds,
    limit: query?.limit,
  })
  const linkable = share.scope.contains([
    ...new Set(
      graph.nodes.flatMap((node) =>
        node.collection_id ? [node.collection_id] : [],
      ),
    ),
  ])
  for (const node of graph.nodes)
    if (node.collection_id && !linkable.has(node.collection_id)) {
      delete node.collection_id
      delete node.lang
    }
  return graph
}
