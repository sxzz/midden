import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import * as v from 'valibot'
import { inviteUser, openInvite, useInvite } from '#users/invites.ts'
import { bindAccount, telegramPrincipal } from '#users/telegram.ts'
import { createViewer, NAME_MAX, userView } from '#users/users.ts'
import { initDataUser } from './auth.ts'
import { NAME as PasskeyName, Registration, TOKEN } from './passkey-routes.ts'
import {
  creationOptions,
  keepPasskey,
  verifyCreation,
  type PasskeyStore,
} from './passkeys.ts'
import {
  checkSession,
  createSession,
  SESSION_COOKIE,
  setSessionCookie,
} from './sessions.ts'
import { InitData, launchAccount } from './telegram-routes.ts'
import { json, type Env } from './validate.ts'
import type { BotLink } from '#telegram/links.ts'

const GONE = '邀请链接已失效'

const Username = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(NAME_MAX),
)

const digestOf = (token: string) =>
  createHash('sha256').update(token).digest('hex')

/** What binds an invite's challenge: it answers for no other invite or link. */
const bindingOf = (digest: string) => `invite:${digest}`

/**
 * Registering with an invite (`/invite#<token>`), without a session:
 * the options, then the registration, which makes a viewer with the
 * invite's WebAuthn handle, keeps their passkey and signs them in, in one
 * transaction that uses the invite up. Only on WEB_APP_URL's origin, the one
 * domain viewers use. Whatever is wrong (expired, used, revoked, another
 * origin) is the same 403: nothing tells one from another. The bot says
 * nothing of it.
 */
export function inviteAuthRoutes(o: {
  store: PasskeyStore
  webAppUrl?: string
  /** The bot's token and the admin's account, for accepting in Telegram. */
  telegram?: { token: string; owner: string }
  bot?: BotLink
  now: () => number
}) {
  const { store, now } = o
  const { db } = store
  const originOf = (c: Context) => {
    const origin = c.req.header('Origin')
    if (!o.webAppUrl || origin !== new URL(o.webAppUrl).origin)
      throw new HTTPException(403, { message: GONE })
    return origin
  }
  /**
   * Who asks, as far as the request shows without the login check (this
   * runs before it): the user of its session cookie, and of the Mini App's
   * launch data, whose cookie may not have survived to this launch.
   */
  const callers = (c: Context, initData: string | undefined): string[] => {
    const found: string[] = []
    const cookie = getCookie(c, SESSION_COOKIE)
    const session = cookie && checkSession(db, cookie, now())
    if (session) found.push(session.userId)
    const account =
      initData && o.telegram
        ? initDataUser(initData, o.telegram.token, now())
        : undefined
    const principal =
      account && telegramPrincipal(db, account.id, o.telegram!.owner)
    if (principal) found.push(principal.userId)
    return found
  }
  return (
    new Hono<Env>()
      // Whether the link is still good, before anything is filled in. The
      // invite's label is the admin's note: nothing here says it. A used
      // link opened again by the user it made (`joined`) takes them home;
      // to anyone else it is as gone as any other, the same 403.
      .post(
        '/check',
        json(v.strictObject({ token: TOKEN, init_data: v.optional(InitData) })),
        (c) => {
          originOf(c)
          const input = c.req.valid('json')
          if (openInvite(db, input.token, now()))
            return c.json({ joined: false })
          const user = inviteUser(db, input.token)
          if (!user || !callers(c, input.init_data).includes(user))
            throw new HTTPException(403, { message: GONE })
          return c.json({ joined: true })
        },
      )
      // `name`: their nickname, which the account picker shows.
      .post(
        '/options',
        json(v.strictObject({ token: TOKEN, name: Username })),
        async (c) => {
          const origin = originOf(c)
          const input = c.req.valid('json')
          const invite = openInvite(db, input.token, now())
          if (!invite) throw new HTTPException(403, { message: GONE })
          return c.json(
            await creationOptions(
              store,
              origin,
              // Nobody yet, so nothing of theirs to exclude.
              {
                id: '',
                webauthnId: invite.webauthnId,
                name: input.name,
              },
              bindingOf(invite.digest),
              now(),
            ),
          )
        },
      )
      .post(
        '/',
        json(
          v.strictObject({
            token: TOKEN,
            name: Username,
            passkey_name: PasskeyName,
            response: Registration,
          }),
        ),
        async (c) => {
          const origin = originOf(c)
          const input = c.req.valid('json')
          const digest = digestOf(input.token)
          if (!openInvite(db, input.token, now()))
            throw new HTTPException(403, { message: GONE })
          const credential = await verifyCreation(
            store,
            origin,
            bindingOf(digest),
            input.response,
            now(),
          )
          const at = now()
          const { user, cookie } = db.transaction((tx) => {
            // Read again here: another registration may have used it.
            const invite = openInvite(tx, input.token, at)
            if (!invite) throw new HTTPException(403, { message: GONE })
            const id = createViewer(
              tx,
              {
                name: input.name,
                note: invite.label,
                webauthnId: invite.webauthnId,
              },
              at,
            )
            if (!useInvite(tx, digest, id, at))
              throw new HTTPException(403, { message: GONE })
            keepPasskey(
              tx,
              { user: id, origin, name: input.passkey_name, credential },
              at,
            )
            return {
              user: userView(tx, id),
              cookie: createSession(
                tx,
                id,
                {
                  method: 'passkey',
                  origin,
                  userAgent: c.req.header('User-Agent'),
                },
                at,
              ),
            }
          })
          setSessionCookie(c, cookie)
          return c.json({ user })
        },
      )
      // Accepted in the Mini App (`i_<token>`): the nickname alone. The
      // account opening it is bound to the new viewer, who is signed in by
      // it; a passkey they may add later. An account already someone's,
      // or the admin's, leaves the invite as it was.
      .post(
        '/telegram',
        json(
          v.strictObject({
            token: TOKEN,
            name: Username,
            init_data: InitData,
          }),
        ),
        (c) => {
          const input = c.req.valid('json')
          let origin = ''
          const { account, owner } = launchAccount(
            o,
            input.init_data,
            () => (origin = originOf(c)),
          )
          const digest = digestOf(input.token)
          const at = now()
          const { user, cookie } = db.transaction((tx) => {
            const invite = openInvite(tx, input.token, at)
            if (!invite) throw new HTTPException(403, { message: GONE })
            const id = createViewer(
              tx,
              {
                name: input.name,
                note: invite.label,
                webauthnId: invite.webauthnId,
              },
              at,
            )
            if (!useInvite(tx, digest, id, at))
              throw new HTTPException(403, { message: GONE })
            bindAccount(tx, id, account, owner, at)
            return {
              user: userView(tx, id),
              cookie: createSession(
                tx,
                id,
                {
                  method: 'telegram',
                  origin,
                  userAgent: c.req.header('User-Agent'),
                },
                at,
              ),
            }
          })
          o.bot?.accountChanged(account.id)
          setSessionCookie(c, cookie)
          return c.json({ user })
        },
      )
  )
}
