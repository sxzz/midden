import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import * as v from 'valibot'
import { adminId } from '#users/users.ts'
import {
  login,
  loginOptions,
  NAME_MAX,
  register,
  registrationOptions,
  type PasskeyStore,
  type PasskeyView,
} from './passkeys.ts'
import { SESSION_COOKIE, startSession, type SessionStart } from './sessions.ts'
import { json, type Env } from './validate.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'

export interface PasskeyOptions {
  ctx: AccountsContext
  store: PasskeyStore
  /** The origins the web app is served on now; a passkey is made on one. */
  origins: () => string[]
  /** Tell the owner a passkey came or went. */
  notify?: (text: string) => void
  now: () => number
}

export const TOKEN = v.pipe(v.string(), v.regex(/^[\w-]{43}$/))
export const NAME = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(NAME_MAX),
)

// The library checks the fields in depth; this only keeps junk out.
const credential = (value: unknown) =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'string' &&
  (value as { id: string }).id.length <= 1024 &&
  typeof (value as { response?: unknown }).response === 'object'
export const Registration = v.custom<RegistrationResponseJSON>(credential)
const Authentication = v.custom<AuthenticationResponseJSON>(credential)

/** The request's origin when it is one of the app's; refused otherwise. */
export function originOf(c: Context, origins: string[]): string {
  const origin = c.req.header('Origin')
  if (!origin || !origins.includes(origin))
    throw new HTTPException(403, { message: '请求来源无效' })
  return origin
}

/** A passkey as the bot names it to the admin. */
export const describePasskey = (p: PasskeyView) => `${p.name}（${p.rp_id}）`

/** A session signed in with a passkey on `origin`. */
const passkeySession = (c: Context, origin: string): SessionStart => ({
  method: 'passkey',
  origin,
  userAgent: c.req.header('User-Agent'),
})

/**
 * The signed-in caller: its session cookie, or on a development server the
 * admin's read and write token standing in for their session.
 */
export const callerOf = (c: Context) =>
  createHash('sha256')
    .update(c.req.header('Authorization') ?? getCookie(c, SESSION_COOKIE) ?? '')
    .digest('hex')

/**
 * Signing in with a passkey, and making one from a /passkey link; both
 * work without a session.
 */
export function passkeyAuthRoutes(o: PasskeyOptions) {
  const { ctx, store } = o
  return new Hono<Env>()
    .post('/options', async (c) =>
      c.json(await loginOptions(store, originOf(c, o.origins()), o.now())),
    )
    .post(
      '/',
      json(v.strictObject({ response: Authentication })),
      async (c) => {
        const origin = originOf(c, o.origins())
        const user = await login(
          store,
          origin,
          c.req.valid('json').response,
          o.now(),
        )
        startSession(c, ctx.db, user, passkeySession(c, origin), o.now())
        return c.body(null, 204)
      },
    )
    .post(
      '/register/options',
      json(v.strictObject({ token: TOKEN })),
      async (c) =>
        c.json(
          await registrationOptions(
            store,
            originOf(c, o.origins()),
            c.req.valid('json'),
            o.now(),
          ),
        ),
    )
    .post(
      '/register',
      json(
        v.strictObject({ token: TOKEN, name: NAME, response: Registration }),
      ),
      async (c) => {
        const origin = originOf(c, o.origins())
        const { passkey, user } = await register(
          store,
          origin,
          c.req.valid('json'),
          o.now(),
        )
        // The bot tells the admin of their own passkeys only.
        if (user === adminId(ctx.db))
          o.notify?.(`已添加通行密钥：${describePasskey(passkey)}`)
        // Whose the link was is now signed in.
        startSession(c, ctx.db, user, passkeySession(c, origin), o.now())
        return c.json(passkey)
      },
    )
}
