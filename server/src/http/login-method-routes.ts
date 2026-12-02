// A user's own login methods (#users/login-methods.ts), signed in on the
// web: their passkeys and their Telegram account in one list, adding,
// renaming and removing a passkey, binding and unbinding Telegram. Where a
// user removes a method of their own, and so where their last one is kept.
// What the admin does to others removes methods too and is not bound by
// that: revoking or deleting a user (`#users/users.ts`), and removing a
// domain with its passkeys (`origins.ts`), which only refuses to lock the
// admin out and says ahead how many users it leaves with no way in.
import { Hono } from 'hono'
import * as v from 'valibot'
import { miniAppLink, startParam } from '#telegram/links.ts'
import { ensureMethodLeft, methodsOf, removable } from '#users/login-methods.ts'
import {
  bindingOf,
  createBindToken,
  pendingBind,
  unbindAccount,
} from '#users/telegram.ts'
import { members, sessionOnly } from './auth.ts'
import { inline } from './offload.ts'
import {
  callerOf,
  describePasskey,
  NAME,
  originOf,
  Registration,
  type PasskeyOptions,
} from './passkey-routes.ts'
import {
  deletePasskey,
  listPasskeys,
  register,
  registrationOptions,
  renamePasskey,
} from './passkeys.ts'
import { revokeOtherSessions, revokeTelegramSessions } from './sessions.ts'
import { miniAppBot, type TelegramRouteOptions } from './telegram-routes.ts'
import { json, query, type Env } from './validate.ts'

export const OWNER_ACCOUNT = '管理员的Telegram由服务器配置，不能解绑'

/**
 * `/v1/login-methods`. Only a web session, never an API token, and each
 * user's own rows alone (`sessionOnly`): a method signs in, so a token that
 * could add one could make itself a session. Another user's passkey id is
 * as good as none (404).
 *
 * Removing: a user never removes their last method. The removal and the
 * check run in one transaction (`ensureMethodLeft`); `can` in the list says
 * the same ahead, for the page. The admin's Telegram is OWNER_TELEGRAM_ID:
 * the server's configuration, which the bot obeys for captures and for
 * /passkey and /login links whatever the database says. A flag here that
 * refused it would close nothing (/passkey would still let it in), so it is
 * not bound or unbound here at all; changing it is changing the
 * configuration.
 */
export function loginMethodRoutes(p: PasskeyOptions, t: TelegramRouteOptions) {
  const { ctx, store } = p
  const { db } = ctx
  const now = p.now
  /** Whether Telegram signs anyone in: the server has a bot. */
  const telegramOn = !!t.telegram
  const linkOf = (bot: string, token: string) =>
    miniAppLink(bot, startParam.bind(token))
  return (
    new Hono<Env>()
      .use(sessionOnly)
      // Here: only this process has the key and the bot.
      .get('/', inline, members, (c) => {
        const { userId, role } = c.get('principal')
        const admin = role === 'admin'
        const bot = miniAppBot(t) ?? null
        const bound = admin ? undefined : bindingOf(db, userId)
        const pending =
          bot && !admin && !bound
            ? pendingBind(db, t.bindKey, userId, now())
            : undefined
        const can = removable(methodsOf(db, userId, telegramOn))
        return c.json({
          passkeys: listPasskeys(db, userId),
          telegram: {
            bot,
            /** The admin's, by OWNER_TELEGRAM_ID: shown, never unbound. */
            owner: admin && telegramOn,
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
          },
          can: {
            remove_passkey: can.passkey,
            unbind_telegram: can.telegram && !!bound,
          },
        })
      })
      .post('/passkeys/options', members, async (c) =>
        c.json(
          await registrationOptions(
            store,
            originOf(c, p.origins()),
            { caller: callerOf(c), user: c.get('principal').userId },
            now(),
          ),
        ),
      )
      .post(
        '/passkeys',
        members,
        json(v.strictObject({ name: NAME, response: Registration })),
        async (c) => {
          const principal = c.get('principal')
          const { passkey } = await register(
            store,
            originOf(c, p.origins()),
            {
              ...c.req.valid('json'),
              caller: callerOf(c),
              user: principal.userId,
            },
            now(),
          )
          // The bot tells the admin of their own passkeys only.
          if (principal.role === 'admin')
            p.notify?.(`已添加通行密钥：${describePasskey(passkey)}`)
          return c.json(passkey)
        },
      )
      .patch(
        '/passkeys/:id',
        members,
        json(v.strictObject({ name: NAME })),
        (c) => {
          const passkey = renamePasskey(
            db,
            c.get('principal').userId,
            c.req.param('id'),
            c.req.valid('json').name,
          )
          if (!passkey) return c.json({ error: '通行密钥不存在' }, 404)
          return c.json(passkey)
        },
      )
      // `sign_out_others`: and end every other session, as the sheet offers.
      .delete(
        '/passkeys/:id',
        members,
        query(v.object({ sign_out_others: v.optional(v.literal('true')) })),
        (c) => {
          const others = !!c.req.valid('query').sign_out_others
          const principal = c.get('principal')
          const passkey = db.transaction((tx) => {
            const deleted = deletePasskey(
              tx,
              principal.userId,
              c.req.param('id'),
            )
            if (!deleted) return
            ensureMethodLeft(tx, principal.userId, telegramOn)
            if (others)
              revokeOtherSessions(tx, principal.userId, c.get('sessionId'))
            return deleted
          })
          if (!passkey) return c.json({ error: '通行密钥不存在' }, 404)
          if (principal.role === 'admin')
            p.notify?.(`已删除通行密钥：${describePasskey(passkey)}`)
          return c.body(null, 204)
        },
      )
      // A one-time link that binds the Telegram account opening it in the
      // Mini App, good for 10 minutes; a new one replaces the last.
      .post('/telegram', members, (c) => {
        const { userId, role } = c.get('principal')
        if (role === 'admin')
          return c.json({ error: '管理员不用绑定Telegram' }, 409)
        const bot = miniAppBot(t)
        if (!bot) return c.json({ error: '服务器未配置 Telegram Bot' }, 404)
        if (bindingOf(db, userId))
          return c.json({ error: '已绑定Telegram' }, 409)
        const made = createBindToken(db, t.bindKey, userId, now())
        return c.json({
          url: linkOf(bot, made.token),
          expires_at: made.expiresAt.toISOString(),
        })
      })
      .delete('/telegram', members, (c) => {
        const { userId, role } = c.get('principal')
        if (role === 'admin') return c.json({ error: OWNER_ACCOUNT }, 409)
        const account = db.transaction((tx) => {
          const unbound = unbindAccount(tx, userId)
          if (!unbound) return
          ensureMethodLeft(tx, userId, telegramOn)
          // The account signs in no more: nor do the browsers and Mini
          // Apps it signed in, but the one that asks, which has just shown
          // it is the user's.
          revokeTelegramSessions(tx, userId, c.get('sessionId'))
          return unbound
        })
        if (account) t.bot?.accountChanged(account)
        return c.body(null, 204)
      })
  )
}
