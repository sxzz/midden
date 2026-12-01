// Telegram accounts (Settings -> Login Methods): the admin is
// OWNER_TELEGRAM_ID and needs no row; a viewer binds one account of their
// own, through a one-time link (`t.me/<bot>?startapp=b_<token>`) opened in
// the Mini App, or by accepting an invite there. A bound account signs its
// viewer in to the Mini App and gets the bot's commands for them; it never
// captures. It is one of a user's login methods (`./login-methods.ts`).
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { seal, unseal } from '#crypto.ts'
import {
  passkeyTokens,
  telegramBindings,
  telegramBindTokens,
  users,
  type UserRole,
} from '#db/schema.ts'
import { newToken } from './invites.ts'
import { dropLoginTokens } from './login-links.ts'
import { adminId } from './users.ts'
import type { Database, Executor } from '#db/client.ts'

/** How long a bind link stays good. */
export const BIND_TTL = 10 * 60 * 1000

/** A Telegram account as its signed launch data names it. */
export interface TelegramUser {
  id: string
  /** First and last name. */
  name: string
  username?: string
}

/** A bound account as Settings shows it. */
export interface BindingView {
  name: string
  username: string | null
  created_at: string
}

export const ADMIN_ACCOUNT = '管理员的Telegram账号不能绑定'
export const TAKEN = '这个Telegram账号已绑定其他用户'
export const BIND_GONE = '绑定链接已失效'

const digestOf = (token: string) =>
  createHash('sha256').update(token).digest('hex')

/** What a sealed token is bound to: its user's row. */
const aadOf = (user: string) => `telegram-bind:${user}`

/**
 * Whom a Telegram account is: the admin by OWNER_TELEGRAM_ID, a viewer by
 * their binding; nobody for any other account or a revoked user.
 */
export function telegramPrincipal(
  db: Executor,
  telegramId: string,
  owner: string,
): { userId: string; role: UserRole } | undefined {
  if (telegramId === owner) return { userId: adminId(db), role: 'admin' }
  const row = db
    .select({ id: users.id, role: users.role, revokedAt: users.revokedAt })
    .from(telegramBindings)
    .innerJoin(users, eq(users.id, telegramBindings.userId))
    .where(eq(telegramBindings.telegramId, telegramId))
    .get()
  if (!row || row.revokedAt) return undefined
  return { userId: row.id, role: row.role }
}

/** The Telegram accounts of viewers not revoked, for the bot's commands. */
export function boundAccounts(db: Executor): string[] {
  return db
    .select({ id: telegramBindings.telegramId })
    .from(telegramBindings)
    .innerJoin(users, eq(users.id, telegramBindings.userId))
    .where(isNull(users.revokedAt))
    .all()
    .map((row) => row.id)
}

/** A user's bound account and its Telegram id, if any. */
export function bindingOf(
  db: Executor,
  user: string,
): (BindingView & { telegramId: string }) | undefined {
  const row = db
    .select()
    .from(telegramBindings)
    .where(eq(telegramBindings.userId, user))
    .get()
  return (
    row && {
      telegramId: row.telegramId,
      name: row.name,
      username: row.username,
      created_at: row.createdAt.toISOString(),
    }
  )
}

/** A user's bind link still good: its token and expiry. */
export function pendingBind(
  db: Executor,
  key: Uint8Array,
  user: string,
  now = Date.now(),
): { token: string; expiresAt: Date } | undefined {
  const row = db
    .select()
    .from(telegramBindTokens)
    .where(
      and(
        eq(telegramBindTokens.userId, user),
        gt(telegramBindTokens.expiresAt, new Date(now)),
      ),
    )
    .get()
  if (!row) return undefined
  try {
    const token = unseal(key, aadOf(user), row.sealedToken).toString()
    // Sealed under another SECRET_KEY, or not this row's: none to show.
    if (digestOf(token) !== row.digest) return undefined
    return { token, expiresAt: row.expiresAt }
  } catch {
    return undefined
  }
}

/** A new bind link for `user`, good for 10 minutes; any earlier one ends. */
export function createBindToken(
  db: Database,
  key: Uint8Array,
  user: string,
  now = Date.now(),
): { token: string; expiresAt: Date } {
  const token = newToken()
  const values = {
    digest: digestOf(token),
    sealedToken: seal(key, aadOf(user), Buffer.from(token)),
    expiresAt: new Date(now + BIND_TTL),
  }
  db.insert(telegramBindTokens)
    .values({ userId: user, ...values })
    .onConflictDoUpdate({ target: telegramBindTokens.userId, set: values })
    .run()
  return { token, expiresAt: values.expiresAt }
}

/**
 * Bind `account` to `user`, in the caller's transaction: refused for the
 * admin's account and one bound to someone else. A user binds one account:
 * another replaces theirs. Once more for the same user changes nothing but
 * the names.
 */
export function bindAccount(
  tx: Executor,
  user: string,
  account: TelegramUser,
  owner: string,
  now = Date.now(),
): void {
  if (account.id === owner)
    throw new HTTPException(409, { message: ADMIN_ACCOUNT })
  const holder = tx
    .select({ user: telegramBindings.userId })
    .from(telegramBindings)
    .where(eq(telegramBindings.telegramId, account.id))
    .get()
  if (holder && holder.user !== user)
    throw new HTTPException(409, { message: TAKEN })
  const names = { name: account.name, username: account.username ?? null }
  tx.insert(telegramBindings)
    .values({
      userId: user,
      telegramId: account.id,
      ...names,
      createdAt: new Date(now),
    })
    .onConflictDoUpdate({
      target: telegramBindings.userId,
      set: { telegramId: account.id, ...names },
    })
    .run()
}

/**
 * Use a bind link for the account opening it: binds it to the link's user
 * and ends the link; that user's id. A link expired or used is 403, the
 * same for both.
 */
export function useBindToken(
  db: Database,
  token: string,
  account: TelegramUser,
  owner: string,
  now = Date.now(),
): string {
  return db.transaction((tx) => {
    const row = tx
      .select({ user: telegramBindTokens.userId })
      .from(telegramBindTokens)
      .innerJoin(users, eq(users.id, telegramBindTokens.userId))
      .where(
        and(
          eq(telegramBindTokens.digest, digestOf(token)),
          gt(telegramBindTokens.expiresAt, new Date(now)),
          isNull(users.revokedAt),
        ),
      )
      .get()
    if (!row) throw new HTTPException(403, { message: BIND_GONE })
    bindAccount(tx, row.user, account, owner, now)
    tx.delete(telegramBindTokens)
      .where(eq(telegramBindTokens.userId, row.user))
      .run()
    return row.user
  })
}

/** The names Telegram gave at a sign-in, when they changed. */
export function renameAccount(
  db: Database,
  user: string,
  account: TelegramUser,
): void {
  const names = { name: account.name, username: account.username ?? null }
  const row = bindingOf(db, user)
  if (!row || (row.name === names.name && row.username === names.username))
    return
  db.update(telegramBindings)
    .set(names)
    .where(eq(telegramBindings.userId, user))
    .run()
}

/**
 * Unbind a user's account: the account it was, if any. Their bind link
 * goes, and so do the links the bot gave that account (/passkey, /login):
 * they were its way in, which it no longer is.
 */
export function unbindAccount(tx: Executor, user: string): string | undefined {
  tx.delete(telegramBindTokens).where(eq(telegramBindTokens.userId, user)).run()
  tx.delete(passkeyTokens).where(eq(passkeyTokens.userId, user)).run()
  dropLoginTokens(tx, user)
  return tx
    .delete(telegramBindings)
    .where(eq(telegramBindings.userId, user))
    .returning({ id: telegramBindings.telegramId })
    .get()?.id
}

/** Drop bind links nobody used in time. */
export function pruneBindTokens(db: Database, now = Date.now()): void {
  db.delete(telegramBindTokens)
    .where(lt(telegramBindTokens.expiresAt, new Date(now)))
    .run()
}
