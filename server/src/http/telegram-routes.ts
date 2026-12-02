// Telegram on the web (#users/telegram.ts): the Mini App signs in with the
// launch data Telegram signed, as the admin (OWNER_TELEGRAM_ID) or as the
// viewer whose account it is; a viewer binds their account with a one-time
// link the Mini App opens (made in Settings -> Login Methods,
// `login-method-routes.ts`); a browser signs in with a one-time link the
// bot's /login gave (#users/login-links.ts).
import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import * as v from 'valibot'
import { useLoginToken } from '#users/login-links.ts'
import {
  renameAccount,
  telegramPrincipal,
  useBindToken,
  type TelegramUser,
} from '#users/telegram.ts'
import { adminId } from '#users/users.ts'
import { initDataUser } from './auth.ts'
import { TOKEN } from './passkey-routes.ts'
import {
  createSession,
  deleteSession,
  deviceOf,
  replaceMiniAppSession,
  SESSION_COOKIE,
  setSessionCookie,
} from './sessions.ts'
import { json, type Env } from './validate.ts'
import type { Database } from '#db/client.ts'
import type { BotLink } from '#telegram/links.ts'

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
  /** Tell the owner a login link signed a browser in as them. */
  notify?: (text: string) => void
  now: () => number
}

// The same for every link, so a refusal tells none from another.
const LINK_GONE = '链接已失效，请在Telegram中重新发送 /login'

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

/**
 * Signing the Mini App in, binding a viewer's account, and signing a
 * browser in with a /login link; no session.
 */
export function telegramAuthRoutes(o: TelegramRouteOptions) {
  const { db, now } = o
  const fromApp = (c: Context) => () => {
    if (!o.fromWeb(c.req.header('Origin')))
      throw new HTTPException(403, { message: '请求来源无效' })
  }
  return (
    new Hono<Env>()
      // For the login page, which nobody is signed in to: the bot to ask
      // for a /login link (`t.me/<bot>?start=login_<id>`), and so whether
      // Telegram signs a browser in here at all. The username alone, which
      // Telegram shows to anyone who looks the bot up; null without a bot.
      .get('/', (c) =>
        c.json({ bot: (o.telegram && o.bot?.username()) || null }),
      )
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
      // A /login link opened in a browser (`/login#<token>`): signs it in as
      // whoever asked the bot for the link, once, on the link's own origin.
      // A browser's session, not the Mini App's: it is never replaced by a
      // later launch.
      .post('/link', json(v.strictObject({ token: TOKEN })), (c) => {
        if (!o.telegram)
          throw new HTTPException(404, {
            message: '服务器未配置 Telegram 登录',
          })
        fromApp(c)()
        const origin = c.req.header('Origin')!
        const at = now()
        const userAgent = c.req.header('User-Agent')
        // The link is spent and the session made together, or neither.
        const signedIn = db.transaction((tx) => {
          const user = useLoginToken(tx, c.req.valid('json').token, origin, at)
          if (!user) return
          // Signed in here already, as this user or another: that session
          // ends with the switch, not left behind under a cookie the
          // browser no longer has.
          const old = getCookie(c, SESSION_COOKIE)
          if (old) deleteSession(tx, old)
          const cookie = createSession(
            tx,
            user,
            { method: 'telegram_link', origin, userAgent },
            at,
          )
          return { user, cookie }
        })
        if (!signedIn) throw new HTTPException(403, { message: LINK_GONE })
        const { user } = signedIn
        setSessionCookie(c, signedIn.cookie)
        // The bot tells the admin of their own sign-ins only.
        if (user === adminId(db))
          o.notify?.(
            `已用登录链接登录：${deviceOf(userAgent) ?? '未知设备'}（${new URL(origin).host}）`,
          )
        return c.body(null, 204)
      })
  )
}
