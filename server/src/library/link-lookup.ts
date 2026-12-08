import { and, eq } from 'drizzle-orm'
import { HANDLE, knownAccount } from '#capture/identity.ts'
import { collectionIdentityAliases, collections, library } from '#db/schema.ts'
import { isAppError } from '#errors.ts'
import { openShare } from '#library/shares.ts'
import { sees, type Principal } from '#users/principal.ts'
import type { Executor } from '#db/client.ts'
import type { ResolveResponse } from '#platforms/protocol.ts'
import type { Platforms } from '#platforms/registry.ts'

// The saved collection a pasted link names: a midden link, or a post's or
// account's link on its platform, read as a capture reads it. One resolver
// for the web app's search box (`GET /v1/collections/by-link`) and the
// bot's inline mode, so a link finds the same thing in both.

/** Where a link is looked up: the library, and what links are midden's. */
export interface LinkLookup {
  db: Executor
  platforms: Platforms
  /** The web app's origins (`allowedOrigins`). */
  origins: readonly string[]
  /** The bot's username, for its Mini App links. */
  bot?: string
}

/** A text that is one link and nothing else. */
const LINK = /^https?:\/\/\S+$/i

export const isLink = (text: string): boolean => LINK.test(text.trim())

/**
 * The saved collection a text that is one link names, for `principal`:
 * a midden link's as the asker may see it (`linkedCollection`), else a
 * platform link's (`platformCollection`). None for any other text, or a
 * link to nothing saved.
 */
export function collectionOfLink(
  l: LinkLookup,
  principal: Principal,
  text: string,
): string | undefined {
  const raw = text.trim()
  if (!isLink(raw)) return undefined
  const link = middenLink(raw, l.origins, l.bot)
  return link
    ? linkedCollection(l.db, link, principal)
    : platformCollection(l, raw)
}

/** A link to midden: a collection's page, or a public link (`/s/<slug>`). */
export type MiddenLink =
  { collection: string } | { slug: string; collection?: string }

const UUID = String.raw`[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}`
// The page's own path or one under it (`/history`), after the app's base.
// The slug is any one segment, percent-encoded as in `URL.pathname`.
const SHARE_PATH = new RegExp(
  String.raw`/s/([^/]+)(?:/collection/(${UUID}))?(?:/[\w/-]*)?$`,
  'i',
)
const COLLECTION_PATH = new RegExp(
  String.raw`/collection/(${UUID})(?:/[\w/-]*)?$`,
  'i',
)
const START = new RegExp(`^c_(${UUID})$`, 'i')

/**
 * What a link names in midden: under one of the web app's origins (as
 * Settings -> Domains lists them), or the bot's Mini App link to a
 * collection (`t.me/<bot>?startapp=c_<id>`).
 */
export function middenLink(
  raw: string,
  origins: readonly string[],
  bot?: string,
): MiddenLink | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (
    bot &&
    url.hostname.toLowerCase() === 't.me' &&
    url.pathname.toLowerCase() === `/${bot.toLowerCase()}`
  ) {
    const id = START.exec(url.searchParams.get('startapp') ?? '')?.[1]
    return id ? { collection: id.toLowerCase() } : undefined
  }
  if (!origins.includes(url.origin)) return undefined
  const share = SHARE_PATH.exec(url.pathname)
  const slug = share && decodeSegment(share[1]!)
  if (slug)
    return {
      slug,
      ...(share[2] ? { collection: share[2].toLowerCase() } : {}),
    }
  if (share) return undefined
  const id = COLLECTION_PATH.exec(url.pathname)?.[1]
  return id ? { collection: id.toLowerCase() } : undefined
}

/** A path segment as written, or undefined when its escapes are broken. */
function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment)
  } catch {
    return undefined
  }
}

/**
 * The saved collection a midden link shows, if `principal` may see it:
 * any link that is live and public, or a collection's page for someone
 * who sees the whole library (the web app's own rule).
 */
export function linkedCollection(
  db: Executor,
  link: MiddenLink,
  principal: Principal,
): string | undefined {
  if ('slug' in link) {
    let share: ReturnType<typeof openShare>
    try {
      share = openShare(db, link.slug)
    } catch (error) {
      if (isAppError(error)) return undefined
      throw error
    }
    if (link.collection)
      return share.scope.contains([link.collection]).size
        ? link.collection
        : undefined
    return share.target === 'collection' ? share.target_id : undefined
  }
  if (!sees(principal).wholeLibrary) return undefined
  return db
    .select({ id: library.collectionId })
    .from(library)
    .where(eq(library.collectionId, link.collection))
    .get()?.id
}

/**
 * The saved collection a platform's link is, as a capture of it would
 * find it, asking no platform: the link resolved as a capture resolves it
 * (`Platforms.resolve`: hosts, mirrors, tracking parameters), then the
 * collection under that identity, or one an earlier capture moved it to.
 * A handle the platform identifies is the account the library knows by it
 * (`knownAccount`), as `submit` takes it; one kept as `handle:` that no
 * capture moved is looked up the same way, as its account's id.
 */
export function platformCollection(
  l: Pick<LinkLookup, 'db' | 'platforms'>,
  raw: string,
): string | undefined {
  const { db, platforms } = l
  let resolved: ReturnType<typeof platforms.resolve>
  try {
    resolved = platforms.resolve(raw)
  } catch (error) {
    if (isAppError(error)) return undefined
    throw error
  }
  const { platform } = resolved
  let { target } = resolved
  const adapterId = platform.description.adapterId
  if (!target.externalId) {
    const known = knownAccount(db, adapterId, target.handle!)
    if (!known || !platform.identity) return undefined
    target = platform.identity.target(known)
  }
  const saved = savedAs(db, target, target.externalId)
  if (saved || !target.externalId.startsWith(HANDLE)) return saved
  // `handle:<name>` is the account, `handle:<name>:<rest>` something of
  // it (a Telegram channel's post): saved from elsewhere (a timeline, a
  // list), it is under the account's id, never the handle.
  const [handle, ...rest] = target.externalId.slice(HANDLE.length).split(':')
  const account = handle ? knownAccount(db, adapterId, handle) : ''
  return account ? savedAs(db, target, [account, ...rest].join(':')) : undefined
}

/** The saved collection under this identity, or the one it moved to. */
function savedAs(
  db: Executor,
  target: Pick<ResolveResponse, 'platform' | 'kind' | 'objectScope'>,
  externalId: string,
): string | undefined {
  const own = db
    .select({ id: collections.id })
    .from(collections)
    .innerJoin(library, eq(library.collectionId, collections.id))
    .where(
      and(
        eq(collections.platform, target.platform),
        eq(collections.kind, target.kind),
        eq(collections.objectScope, target.objectScope),
        eq(collections.externalId, externalId),
      ),
    )
    .get()?.id
  if (own) return own
  return db
    .select({ id: library.collectionId })
    .from(collectionIdentityAliases)
    .innerJoin(
      library,
      eq(library.collectionId, collectionIdentityAliases.collectionId),
    )
    .where(
      and(
        eq(collectionIdentityAliases.platform, target.platform),
        eq(collectionIdentityAliases.kind, target.kind),
        eq(collectionIdentityAliases.objectScope, target.objectScope),
        eq(collectionIdentityAliases.externalId, externalId),
      ),
    )
    .get()?.id
}
