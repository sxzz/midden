import { eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import * as v from 'valibot'
import { bothExtras } from '#agent/query.ts'
import { postLink } from '#capture/article-links.ts'
import { initiators, type Initiator } from '#capture/owners.ts'
import { captures, library } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { ownTagFilter } from '#library/annotations.ts'
import { authorTerms } from '#library/author-terms.ts'
import { CHANGES_WINDOW, listProfileChanges } from '#library/changes.ts'
import { compareRelations, compareSides } from '#library/compare.ts'
import { selectionCounts, type Selection } from '#library/counts.ts'
import { getEntity } from '#library/entities.ts'
import { collectionFilter, FilterQuery } from '#library/filter-query.ts'
import { folderPostTerms } from '#library/folder-query.ts'
import { visibleFolder } from '#library/folders.ts'
import {
  accountGraph,
  followGraph,
  GRAPH_MAX,
  graphKinds,
  type GraphKind,
} from '#library/follow-graph.ts'
import {
  FOLLOW_CHANGES_LIMIT,
  followCounts,
  listFollowChanges,
} from '#library/follows.ts'
import {
  accountsOnly,
  addCounts,
  ignoredOf,
  typesOfKind,
  withoutPostOnly,
} from '#library/kind-filter.ts'
import { collectionOfLink } from '#library/link-lookup.ts'
import {
  listAuthors,
  listCollections,
  type FilterCounts,
} from '#library/list.ts'
import { listPerspectives } from '#library/perspectives.ts'
import {
  COUNTS_LIMIT,
  getCollection,
  getHistoryPoint,
  listCounts,
  listHistory,
} from '#library/read.ts'
import { suggest, SUGGEST_KINDS } from '#library/suggest.ts'
import { OWNER_LIMITS } from '#query/ast.ts'
import { compileQuery } from '#query/compile.ts'
import { sees } from '#users/principal.ts'
import { members, readCtx } from './auth.ts'
import { inline } from './offload.ts'
import { Cursor, query, type Env } from './validate.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Executor } from '#db/client.ts'
import type { ReadContext } from '#library/views.ts'
import type { PostOnly } from '#query/kind.ts'
import type { Contradiction } from '@midden/shared'

const text = v.optional(v.string())

/** The list's filters, and a folder it starts from (`folder=<id>`). */
const ListFilters = v.object({
  ...FilterQuery.entries,
  folder: text,
  /**
   * The folder the owner's list started from, its saved filter in the
   * other parameters as they may have changed it: on the accounts tab what
   * it saved applies as saved, only what was added is left out.
   */
  from_folder: text,
})
/** ... and the page to read. */
const Filters = v.object({ ...ListFilters.entries, cursor: text })

const AuthorFilters = v.object({
  q: text,
  cursor: text,
  author: v.optional(v.union([v.string(), v.array(v.string())])),
})

const PerspectiveFilters = v.object({
  q: text,
  cursor: text,
  rel_of: v.optional(v.union([v.string(), v.array(v.string())])),
})

/** How many of the newest readings to return, at most COUNTS_LIMIT. */
export const CountsQuery = v.object({
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,4}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(COUNTS_LIMIT),
    ),
  ),
})

/** How many of the newest profile changes to return. */
export const ChangesQuery = v.object({
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,4}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(CHANGES_WINDOW),
    ),
  ),
})

/** How many of the newest follow changes to return. */
export const FollowChangesQuery = v.object({
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,4}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(FOLLOW_CHANGES_LIMIT),
    ),
  ),
})

/**
 * Which kinds of accounts a follow graph shows, comma-separated (all when
 * absent), and how many of them at most.
 */
export const GraphQuery = v.object({
  kinds: v.optional(
    v.pipe(
      v.string(),
      v.transform((value) => (value ? value.split(',') : [])),
      v.array(v.picklist(graphKinds)),
      v.transform((kinds): GraphKind[] => [...new Set(kinds)]),
    ),
  ),
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,5}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(GRAPH_MAX),
    ),
  ),
})

/** The owner's graph may be seen from an account (`viewer`). */
const OwnGraphQuery = v.object({ ...GraphQuery.entries, viewer: text })
/** The graph of any account with relation data, by its key (`of`). */
const AccountGraphQuery = v.object({
  ...OwnGraphQuery.entries,
  of: v.pipe(v.string(), v.nonEmpty()),
})

const count = (max: number, digits: number) =>
  v.pipe(
    v.string(),
    v.regex(new RegExp(String.raw`^[1-9]\d{0,${digits - 1}}$`)),
    v.transform(Number),
    v.maxValue(max),
  )

/**
 * The accounts to compare (`rel_of`, repeated, in the order shown), the
 * side (`rel`), how many of them an account must relate to (`rel_min`),
 * an exact subset as indexes (`only`, comma-separated) and how many
 * accounts to return.
 */
export const CompareQuery = v.object({
  rel_of: v.pipe(
    v.union([v.string(), v.array(v.string())]),
    v.transform((value) => (typeof value === 'string' ? [value] : value)),
  ),
  rel: v.optional(v.picklist(compareSides)),
  rel_min: v.optional(count(1_000_000, 7)),
  only: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^(?:0|[1-9]\d{0,6})(?:,(?:0|[1-9]\d{0,6}))*$/),
      v.transform((value) => value.split(',').map(Number)),
    ),
  ),
  limit: v.optional(count(GRAPH_MAX, 5)),
  viewer: text,
})

/**
 * What a list request selects: its filters, a folder it starts from
 * (`folder=<id>`: the folder's query holds and the rest only narrows it,
 * as the agent API's `folder`), and its `q`, a query of the query
 * language (the owner's limits) adding to them. Read in the sight of who
 * asks: their own tags and folders, anyone else's answering as one that
 * does not exist; a folder's own query is its user's, compiled as theirs.
 */
function listQuery(
  r: ReadContext,
  input: v.InferOutput<typeof ListFilters>,
): Selection & { ignored: PostOnly[] } {
  if (!sees(r.principal).tags && (input.tag || input.tag_mode || input.not_tag))
    throw new AppError('invalid_filter')
  // Tags are the asker's own: anyone else's answers as an unknown one.
  const given = ownTagFilter(
    r.db,
    r.principal.userId,
    collectionFilter({ ...input, q: undefined }),
  )
  const types = r.platforms.types()
  // A list of accounts leaves out what only posts have (kind-filter.ts),
  // but for what a folder saved, which applies as saved: the folder it
  // starts from (`folder`) whole, the one its parameters are (`from_folder`)
  // where they still say the same.
  const accounts = accountsOnly(given.entityType)
  const started =
    accounts && input.from_folder
      ? visibleFolder(r, input.from_folder)
      : undefined
  const saved = started ? folderPostTerms(r.db, types, started) : undefined
  const { filter: own, ignored } = accounts
    ? withoutPostOnly(given, saved?.filter)
    : { filter: given, ignored: [] }
  const timeZone = own.timeZone ? { timeZone: own.timeZone } : {}
  const folder = input.folder ? visibleFolder(r, input.folder) : undefined
  if (input.folder && !folder) throw new AppError('not_found', '收藏夹不存在')
  const inFolder = folder
    ? compileQuery(`folder:${folder.id}`, {
        db: r.db,
        types,
        principal: r.principal,
        kind: 'all',
        filter: own,
        scoped: true,
        limits: OWNER_LIMITS,
        prefix: 'folder',
        ...timeZone,
      })
    : undefined
  const base = inFolder?.filter ?? own
  const compiled = input.q?.trim()
    ? compileQuery(input.q, {
        db: r.db,
        types,
        principal: r.principal,
        kind: 'all',
        filter: base,
        scoped: true,
        limits: OWNER_LIMITS,
        ignorePostTerms: accounts,
        ...(saved ? { keepPostTerms: saved.terms } : {}),
        ...timeZone,
      })
    : undefined
  const extra = bothExtras(inFolder?.extra, compiled?.extra)
  const ordered = !!compiled?.sort
  return {
    ignored: ignoredOf(ignored, compiled?.ignored),
    filter: {
      ...(compiled?.filter ?? base),
      // The folder's order unless the request or the query's `sort:` gives
      // one.
      ...(folder && !ordered && !own.sort && folder.sort
        ? { sort: folder.sort }
        : {}),
      ...(folder && !ordered && !own.order && folder.order
        ? { order: folder.order }
        : {}),
    },
    ...(extra ? { extra } : {}),
  }
}

/**
 * A list's counts, and what a list of accounts left out. Asked of both
 * kinds at once (a folder's tabs), the accounts among them are counted as
 * their own tab lists them, without what only posts have.
 */
function selectionTotals(
  r: ReadContext,
  input: v.InferOutput<typeof ListFilters>,
): FilterCounts & { ignored?: PostOnly[]; contradiction?: Contradiction } {
  const selection = listQuery(r, input)
  const { ignored } = selection
  if (ignored.length)
    return {
      ...selectionCounts(r.db, selection),
      ignored,
      ...noted(selection),
    }
  const types = r.platforms.types()
  const posts = typesOfKind(input.entity_type, 'post', types)
  const accounts = typesOfKind(input.entity_type, 'profile', types)
  if (posts && accounts) {
    const asAccounts = listQuery(r, { ...input, entity_type: accounts })
    if (asAccounts.ignored.length) {
      const asPosts = listQuery(r, { ...input, entity_type: posts })
      return {
        ...addCounts(
          selectionCounts(r.db, asPosts),
          selectionCounts(r.db, asAccounts),
        ),
        // Empty only when both are.
        ...(noted(asAccounts).contradiction ? noted(asPosts) : {}),
      }
    }
  }
  return { ...selectionCounts(r.db, selection), ...noted(selection) }
}

/** Why a selection is empty without being read, if it is. */
const noted = (selection: Selection): { contradiction?: Contradiction } => {
  const contradiction = selection.extra?.contradiction
  return contradiction ? { contradiction } : {}
}

/** Reading the library: collections, their history, and entities. */
/** Who captured each of these captures (`captures.user_id`), by capture id. */
function captureUsers(db: Executor, ids: string[]): Map<string, string | null> {
  if (!ids.length) return new Map()
  return new Map(
    db
      .select({ id: captures.id, userId: captures.userId })
      .from(captures)
      .where(inArray(captures.id, ids))
      .all()
      .map((row) => [row.id, row.userId]),
  )
}

/** What links are midden's own, for a pasted link (`by-link`). */
export interface OwnLinks {
  /** The web app's origins (`allowedOrigins`). */
  origins: () => readonly string[]
  /** The running bot's username, for its Mini App links. */
  bot?: () => string | undefined
}

export function libraryRoutes(ctx: AccountsContext, links: OwnLinks) {
  return (
    new Hono<Env>()
      .get('/collections', members, query(Filters), (c) => {
        const input = c.req.valid('query')
        const selection = listQuery(readCtx(ctx, c), input)
        return c.json({
          ...listCollections(
            ctx,
            selection.filter,
            input.cursor || undefined,
            undefined,
            undefined,
            selection.extra,
          ),
          ...noted(selection),
        })
      })

      // Cached like the folders' counts; the web asks before splitting a
      // folder into post and account tabs.
      .get('/collections/count', members, query(ListFilters), (c) =>
        c.json(selectionTotals(readCtx(ctx, c), c.req.valid('query'))),
      )

      // The saved collection a pasted link names, as inline mode finds it
      // (link-lookup.ts); `null` for any other text. Here, not on a read
      // thread: the bot, whose Mini App links count, runs in this process,
      // and the lookup is a few seeks.
      .get(
        '/collections/by-link',
        inline,
        members,
        query(v.object({ q: text })),
        async (c) => {
          const bot = links.bot?.()
          const q = c.req.valid('query').q ?? ''
          const id = collectionOfLink(
            {
              db: ctx.db,
              platforms: ctx.platforms,
              origins: links.origins(),
              ...(bot ? { bot } : {}),
            },
            c.get('principal'),
            // An article's own link, as its post (`postLink`).
            await postLink(ctx, q),
          )
          return c.json({ id: id ?? null })
        },
      )

      // What the query box offers for the value being typed.
      .get(
        '/query/suggest',
        members,
        query(v.object({ kind: v.picklist(SUGGEST_KINDS), prefix: text })),
        (c) => {
          const { kind, prefix } = c.req.valid('query')
          return c.json({ items: suggest(readCtx(ctx, c), kind, prefix) })
        },
      )

      // Each with the term the query box writes for it (`from:@alice`)
      // when one names it alone.
      .get('/collections/authors', members, query(AuthorFilters), (c) => {
        const input = c.req.valid('query')
        const author = input.author ?? []
        const page = listAuthors(ctx, {
          q: input.q || undefined,
          cursor: input.cursor || undefined,
          authors: typeof author === 'string' ? [author] : author,
        })
        const terms = authorTerms(
          ctx.db,
          ctx.platforms.types(),
          page.items.map((a) => a.id),
        )
        return c.json({
          ...page,
          items: page.items.map((a) => ({ ...a, term: terms.get(a.id) })),
        })
      })

      // Accounts the relations filter can look from; signed in only, since it
      // names accounts no share reaches.
      .get(
        '/collections/perspectives',
        members,
        query(PerspectiveFilters),
        (c) => {
          const input = c.req.valid('query')
          return c.json(
            listPerspectives(readCtx(ctx, c), {
              q: input.q || undefined,
              cursor: input.cursor || undefined,
              relOf:
                typeof input.rel_of === 'string'
                  ? [input.rel_of]
                  : input.rel_of,
            }),
          )
        },
      )

      // Several accounts' follows side by side; owner only, like the
      // perspectives it compares.
      .get('/collections/compare', members, query(CompareQuery), (c) => {
        const input = c.req.valid('query')
        return c.json(
          compareRelations(readCtx(ctx, c), {
            relOf: input.rel_of,
            rel: input.rel,
            min: input.rel_min,
            only: input.only,
            limit: input.limit,
            viewer: input.viewer || undefined,
          }),
        )
      })

      // Relations opens on an account, saved or not; owner only, like the
      // perspectives it is picked from.
      .get('/collections/graph', members, query(AccountGraphQuery), (c) => {
        const { of, viewer, ...input } = c.req.valid('query')
        return c.json(
          accountGraph(readCtx(ctx, c), of, {
            ...input,
            viewer: viewer || undefined,
          }),
        )
      })

      // With who brought it into the pool (Q129), for the signed in.
      .get('/collections/:id', members, (c) => {
        const id = c.req.param('id')
        const view = getCollection(ctx, id)
        const by =
          ctx.db
            .select({ userId: library.addedBy })
            .from(library)
            .where(eq(library.collectionId, id))
            .get()?.userId ?? null
        // Optional in the type: a share's view of it has none.
        const added: { added_by?: Initiator } = {
          added_by: initiators(ctx.db, [by])(by),
        }
        return c.json({ ...view, ...added })
      })

      // Each version with who captured it (Q129): a user by their nickname
      // now, `null` for maintenance. Signed-in readers only: a share's
      // history names nobody.
      .get('/collections/:id/history', members, query(Cursor), (c) => {
        const page = listHistory(
          ctx,
          c.req.param('id'),
          c.req.valid('query').cursor || undefined,
        )
        const users = captureUsers(
          ctx.db,
          page.items.map((p) => p.capture_id),
        )
        const named = initiators(ctx.db, [...users.values()])
        return c.json({
          ...page,
          items: page.items.map((p) => {
            const by: { by?: Initiator } = {
              by: named(users.get(p.capture_id) ?? null),
            }
            return { ...p, ...by }
          }),
        })
      })

      .get('/collections/:id/counts', members, query(CountsQuery), (c) =>
        c.json(listCounts(ctx, c.req.param('id'), c.req.valid('query').limit)),
      )

      .get(
        '/collections/:id/profile-changes',
        members,
        query(ChangesQuery),
        (c) =>
          c.json(
            listProfileChanges(
              ctx,
              c.req.param('id'),
              c.req.valid('query').limit,
            ),
          ),
      )

      .get('/collections/:id/follows', members, (c) =>
        c.json(followCounts(ctx, c.req.param('id'))),
      )

      .get(
        '/collections/:id/follow-changes',
        members,
        query(FollowChangesQuery),
        (c) =>
          c.json(
            listFollowChanges(
              ctx,
              c.req.param('id'),
              c.req.valid('query').limit,
            ),
          ),
      )

      .get('/collections/:id/graph', members, query(OwnGraphQuery), (c) =>
        c.json(
          followGraph(readCtx(ctx, c), c.req.param('id'), {
            ...c.req.valid('query'),
            viewer: c.req.valid('query').viewer || undefined,
          }),
        ),
      )

      .get('/collections/:id/history/:capture', members, (c) =>
        c.json(getHistoryPoint(ctx, c.req.param('id'), c.req.param('capture'))),
      )

      .get('/entities/:id', members, (c) =>
        c.json(getEntity(ctx, c.req.param('id'))),
      )
  )
}
