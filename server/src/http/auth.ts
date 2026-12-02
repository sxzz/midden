import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { matchedRoutes } from 'hono/route'
import { AppError } from '#errors.ts'
import { routeHas } from './markers.ts'
import type { Principal } from '#users/principal.ts'
import type { TelegramUser } from '#users/telegram.ts'
import type { Env } from './validate.ts'
import type { Context, MiddlewareHandler } from 'hono'

const INIT_DATA_MAX_AGE = 300
const CLOCK_SKEW = 30
const HEX_HASH = /^[\da-f]{64}$/i

function signatureMatches(expected: Buffer, hash: string | undefined): boolean {
  if (!hash || !HEX_HASH.test(hash)) return false
  return timingSafeEqual(expected, Buffer.from(hash, 'hex'))
}

function fresh(authDate: string | undefined, maxAge: number, now: number) {
  const ts = Number(authDate)
  const seconds = Math.floor(now / 1000)
  return (
    Number.isSafeInteger(ts) &&
    ts <= seconds + CLOCK_SKEW &&
    ts >= seconds - maxAge
  )
}

/** The user in Mini App initData, if Telegram signed it recently. */
export function initDataUser(
  raw: string,
  token: string,
  now = Date.now(),
): TelegramUser | undefined {
  const params = new URLSearchParams(raw)
  const keys = [...new Set(params.keys())]
  if (keys.some((key) => params.getAll(key).length !== 1)) return undefined
  const check = keys
    .filter((key) => key !== 'hash')
    .toSorted()
    .map((key) => `${key}=${params.get(key)}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const expected = createHmac('sha256', secret).update(check).digest()
  if (!signatureMatches(expected, params.get('hash') ?? undefined))
    return undefined
  if (!fresh(params.get('auth_date') ?? undefined, INIT_DATA_MAX_AGE, now))
    return undefined
  let user: Record<string, unknown> | null
  try {
    user = JSON.parse(params.get('user') ?? '')
  } catch {
    return undefined
  }
  const id = user?.id
  if (!user || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    return undefined
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim().slice(0, NAME_MAX) : ''
  const username = text(user.username)
  return {
    id: String(id),
    name: [text(user.first_name), text(user.last_name)]
      .filter(Boolean)
      .join(' '),
    ...(username ? { username } : {}),
  }
}

/** Telegram's names are at most 64 characters each. */
const NAME_MAX = 64

const SIGNED_IN = '只能在网页中登录后进行此操作'

/**
 * Routes that delete from the pool (collections, media, all videos), add
 * or remove a domain, or manage users and invites: the admin's web session
 * only, never an API token, whatever its permission. `createApi` decides
 * what is a session. Deleting one's own organisation (tags, folders,
 * watches) is any user's session's (`sessionOnly`).
 */
export const adminSession: MiddlewareHandler<Env> = async (c, next) => {
  const { role, via } = c.get('principal')
  if (role !== 'admin' || via !== 'session')
    return c.json({ error: SIGNED_IN }, 403)
  await next()
}

/**
 * Routes that make or change a way in (API tokens, web sessions, passkeys),
 * or delete one's own tags, folders and watches: any user's web session,
 * for their own rows only; never a token, so a token cannot turn itself
 * into a session, nor delete.
 */
export const sessionOnly: MiddlewareHandler<Env> = async (c, next) => {
  if (c.get('principal').via !== 'session')
    return c.json({ error: SIGNED_IN }, 403)
  await next()
}

/**
 * Marks a route a user who is not the admin may call too
 * (`.get('/collections', members, …)`), as `inline` and `readOnly` mark
 * theirs. Every other route refuses them (`openToMembers`), so a new route
 * nobody classified leaks nothing; the routes that say it are listed in
 * `members.test.ts`. What such a route reads or changes is the asker's own
 * or the shared pool, filtered at its source by the principal
 * (`ReadContext`).
 */
export const members: MiddlewareHandler = (_c, next) => next()

/**
 * Whether the request may go on: its principal is the admin, or its route
 * says `members`. `/v1` and the agent API both ask.
 */
export function openToMembers(c: Context): boolean {
  const { role } = c.get('principal') as Principal
  if (role === 'admin' || routeHas(c, members)) return true
  // No route at all: the request goes on to be not found.
  return matchedRoutes(c).every((r) => r.method === 'ALL')
}

/** What a user gets from a route not open to them. */
export const NOT_FOR_MEMBERS = '没有权限进行此操作'

/**
 * The admin's own view of the whole site (`?scope=all` on the captures
 * page and the watch list, docs/design/multi-user.md §10.5, Q147): anyone
 * else asking for it is refused, not given their own.
 */
export function siteWide(c: Context<Env>, scope: string | undefined): boolean {
  if (scope !== 'all') return false
  if (c.get('principal').role !== 'admin') throw new AppError('forbidden')
  return true
}

/**
 * A read's context for this request: the process's, and whom it is for.
 * Library reads that differ by who asks take this, never the bare context.
 */
export function readCtx<T extends object>(
  ctx: T,
  c: Context<Env>,
): T & { principal: Principal } {
  return { ...ctx, principal: c.get('principal') }
}

/**
 * The route a request reached, as usage counts name it: the method and the
 * pattern (`GET /v1/collections/:id`), not the path with its ids.
 */
export function endpointOf(c: Context): string {
  const route = matchedRoutes(c).findLast(
    (r) => r.method !== 'ALL' && !r.path.endsWith('*'),
  )
  return `${c.req.method} ${route?.path ?? c.req.path}`
}
