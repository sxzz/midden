// Telegram on the web (#users/telegram.ts): the Mini App signs in with the
// launch data Telegram signed, as the admin (OWNER_TELEGRAM_ID) or as the
// viewer whose account it is; a viewer binds their account from Settings -> Account
// with a one-time link the Mini App opens.
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import * as v from 'valibot'
import { miniAppLink, startParam, type BotLink } from '#telegram/links.ts'
import {
  bindingOf,
  createBindToken,
  pendingBind,
  renameAccount,
  telegramPrincipal,
  unbindAccount,
  useBindToken,
  type TelegramUser,
} from '#users/telegram.ts'
import { initDataUser, sessionOnly, viewers } from './auth.ts'
import { inline } from './offload.ts'
import { TOKEN } from './passkey-routes.ts'
import {
  replaceMiniAppSession,
  SESSION_COOKIE,
  setSessionCookie,
} from './sessions.ts'
import { json, type Env } from './validate.ts'
import type { Database } from '#db/client.ts'

export interface TelegramRouteOptions {
  db: Database
  /** The bot's token, which signs the launch data, and the admin's account. */
  telegram?: { token: string; owner: string }
  webAppUrl?: string
  /** Seals bind links' tokens; derived from SECRET_KEY. */
  bindKey: Uint8Array
  /** The running bot, for its username and each account's commands. */
  bot?: BotLink
  /** Whether an Origin is one of the web app's. */
  fromWeb: (origin: string | undefined) => boolean
  now: () => number
}

export const InitData = v.pipe(v.string(), v.maxLength(16_384))

/**
 * The bot's username when its Mini App links work: a bot running, and the
 * web app set up for the Mini App to sign in.
 */
export function miniAppBot(o: {
  telegram?: unknown
  webAppUrl?: string
  bot?: BotLink
}): string | undefined {
  if (!o.telegram || !o.webAppUrl) return undefined
  return o.bot?.username() || undefined
}

/**
 * The account in launch data Telegram signed for this bot recently, once
 * `checkOrigin` let the request in; 404 without a bot or the web app (no
 * Telegram sign-in at all), 401 for launch data not good.
 */
export function launchAccount(
  o: Pick<TelegramRouteOptions, 'telegram' | 'webAppUrl' | 'now'>,
  initData: string,
  checkOrigin: () => void,
): { account: TelegramUser; owner: string } {
  const { telegram } = o
  if (!telegram || !o.webAppUrl)
    throw new HTTPException(404, { message: '服务器未配置 Telegram 登录' })
  checkOrigin()
  const account = initDataUser(initData, telegram.token, o.now())
  if (!account)
    throw new HTTPException(401, {
      message: '会话已失效，请从 Telegram 重新打开',
    })
  return { account, owner: telegram.owner }
}

/**
 * Sign the Mini App in as `user`. Telegram's web views may lose the cookie
 * between launches, so there is one Mini App session per domain and
 * device, however often it signs in again.
 */
function signIn(c: Context, db: Database, user: string, now: number) {
  setSessionCookie(
    c,
    replaceMiniAppSession(
      db,
      user,
      {
        method: 'telegram',
        origin: c.req.header('Origin')!,
        userAgent: c.req.header('User-Agent'),
      },
      getCookie(c, SESSION_COOKIE),
      now,
    ),
  )
}

/** Signing the Mini App in, and binding a viewer's account; no session. */
export function telegramAuthRoutes(o: TelegramRouteOptions) {
  const { db, now } = o
  const fromApp = (c: Context) => () => {
    if (!o.fromWeb(c.req.header('Origin')))
      throw new HTTPException(403, { message: '请求来源无效' })
  }
  return (
    new Hono<Env>()
      .post('/', json(v.strictObject({ init_data: InitData })), (c) => {
        const { account, owner } = launchAccount(
          o,
          c.req.valid('json').init_data,
          fromApp(c),
        )
        const principal = telegramPrincipal(db, account.id, owner)
        if (!principal) return c.json({ error: '这个Telegram账号未绑定' }, 403)
        if (principal.role !== 'admin')
          renameAccount(db, principal.userId, account)
        signIn(c, db, principal.userId, now())
        return c.json({})
      })
      // A viewer's bind link opened in the Mini App (`b_<token>`): binds
      // the account opening it to them, and signs it in as them.
      .post(
        '/bind',
        json(v.strictObject({ token: TOKEN, init_data: InitData })),
        (c) => {
          const input = c.req.valid('json')
          const { account, owner } = launchAccount(
            o,
            input.init_data,
            fromApp(c),
          )
          const at = now()
          const user = useBindToken(db, input.token, account, owner, at)
          o.bot?.accountChanged(account.id)
          signIn(c, db, user, at)
          return c.json({})
        },
      )
  )
}

/**
 * A user's own Telegram account, signed in on the web (`sessionOnly`: a
 * bound account signs in, so a token may not bind one): whether it is
 * bound, the bind link still good, making one, unbinding. The admin's is
 * OWNER_TELEGRAM_ID: nothing to bind.
 */
export function telegramRoutes(o: TelegramRouteOptions) {
  const { db, now } = o
  const linkOf = (bot: string, token: string) =>
    miniAppLink(bot, startParam.bind(token))
  return (
    new Hono<Env>()
      .use(sessionOnly)
      // Here: only this process has the key and the bot.
      .get('/', inline, viewers, (c) => {
        const { userId, role } = c.get('principal')
        const bot = miniAppBot(o) ?? null
        if (role === 'admin')
          return c.json({ bot, binding: null, pending: null })
        const bound = bindingOf(db, userId)
        const pending = bot ? pendingBind(db, o.bindKey, userId, now()) : null
        return c.json({
          bot,
          binding: bound
            ? {
                name: bound.name,
                username: bound.username,
                created_at: bound.created_at,
              }
            : null,
          pending: pending
            ? {
                url: linkOf(bot!, pending.token),
                expires_at: pending.expiresAt.toISOString(),
              }
            : null,
        })
      })
      .post('/bind', viewers, (c) => {
        const { userId, role } = c.get('principal')
        if (role === 'admin')
          return c.json({ error: '管理员不用绑定Telegram' }, 409)
        const bot = miniAppBot(o)
        if (!bot) return c.json({ error: '服务器未配置 Telegram Bot' }, 404)
        if (bindingOf(db, userId))
          return c.json({ error: '已绑定Telegram' }, 409)
        const made = createBindToken(db, o.bindKey, userId, now())
        return c.json({
          url: linkOf(bot, made.token),
          expires_at: made.expiresAt.toISOString(),
        })
      })
      .delete('/', viewers, (c) => {
        const account = unbindAccount(db, c.get('principal').userId)
        if (account) o.bot?.accountChanged(account)
        return c.body(null, 204)
      })
  )
}
