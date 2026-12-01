// Login methods: what signs a user in. Any number of passkeys (`passkeys`),
// and at most one Telegram account: a viewer's is the one they bound
// (`telegram_bindings`, one per user and one user per account), the admin's
// is OWNER_TELEGRAM_ID, which the server's configuration names and no
// request changes. Telegram signs in only while the server has a bot.
// There are no passwords.
import { count, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { passkeys, telegramBindings, users } from '#db/schema.ts'
import type { Executor } from '#db/client.ts'

export const LAST_METHOD = '不能移除最后一种登录方式'

/** What signs a user in now. */
export interface LoginMethods {
  admin: boolean
  passkeys: number
  /**
   * Telegram signs them in: the server has a bot, and they are the admin
   * or have bound an account. A binding kept from when there was a bot
   * signs nobody in, so it does not count.
   */
  telegram: boolean
}

/**
 * `user`'s login methods; `telegramOn` says whether the server has a bot
 * (TELEGRAM_BOT_TOKEN with OWNER_TELEGRAM_ID).
 */
export function methodsOf(
  db: Executor,
  user: string,
  telegramOn: boolean,
): LoginMethods {
  const row = db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, user))
    .get()
  const admin = row?.role === 'admin'
  const bound = () =>
    !!db
      .select({ user: telegramBindings.userId })
      .from(telegramBindings)
      .where(eq(telegramBindings.userId, user))
      .get()
  return {
    admin,
    passkeys: db
      .select({ n: count() })
      .from(passkeys)
      .where(eq(passkeys.userId, user))
      .get()!.n,
    telegram: telegramOn && (admin || bound()),
  }
}

/**
 * What `user` may remove without losing their last login method: any one
 * passkey, and their bound Telegram account. The admin's Telegram is never
 * removed (see `OWNER_ACCOUNT` in the routes).
 */
export function removable(methods: LoginMethods) {
  return {
    passkey: methods.passkeys > 1 || methods.telegram,
    telegram: !methods.admin && methods.passkeys > 0,
  }
}

/**
 * Called after removing one of `user`'s login methods, in the same
 * transaction: with none left it throws (409), which rolls the removal
 * back. So no order of requests ends with a user who cannot sign in.
 */
export function ensureMethodLeft(
  tx: Executor,
  user: string,
  telegramOn: boolean,
): void {
  const left = methodsOf(tx, user, telegramOn)
  if (left.passkeys === 0 && !left.telegram)
    throw new HTTPException(409, { message: LAST_METHOD })
}
