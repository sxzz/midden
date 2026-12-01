import { and, asc, count, eq, ne } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { newId } from '#db/id.ts'
import {
  loginTokens,
  passkeys,
  passkeyTokens,
  telegramBindings,
  webOrigins,
} from '#db/schema.ts'
import { adminId } from '#users/users.ts'
import type { Database, Executor } from '#db/client.ts'

export interface OriginView {
  /** Absent for WEB_APP_URL's origin, which cannot be removed. */
  id?: string
  origin: string
  /** Passkeys that removing this origin deletes. */
  passkeys: number
  /**
   * Removing it is refused: the admin's last login method is a passkey of
   * this origin's (`locksAdminOut`).
   */
  blocked: boolean
  /**
   * Users whom removing it leaves with no login method (`strandedUsers`):
   * allowed, and said before it is confirmed.
   */
  stranded: number
  created_at?: string
}

export const LOCKS_ADMIN_OUT =
  '管理员最后的通行密钥在这个域名上，删除后将无法登录'

const LOCALHOST = /^http:\/\/localhost(?::\d+)?$/

/**
 * The origin of an https address (or a local development one), or nothing
 * when the input is not one.
 */
export function normalizeOrigin(input: string): string | undefined {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return undefined
  }
  if (url.username || url.password || !url.hostname) return undefined
  if (url.protocol === 'https:') return url.origin
  return LOCALHOST.test(url.origin) ? url.origin : undefined
}

const builtinOf = (webAppUrl: string | undefined) =>
  webAppUrl ? new URL(webAppUrl).origin : undefined

/** Every allowed origin, WEB_APP_URL's first. */
export function allowedOrigins(
  db: Database,
  webAppUrl: string | undefined,
): string[] {
  const builtin = builtinOf(webAppUrl)
  const extra = db
    .select({ origin: webOrigins.origin })
    .from(webOrigins)
    .orderBy(asc(webOrigins.createdAt), asc(webOrigins.id))
    .all()
    .map((row) => row.origin)
    .filter((origin) => origin !== builtin)
  return builtin ? [builtin, ...extra] : extra
}

const hostOf = (origin: string) => new URL(origin).hostname

/** Passkeys bound to this origin's RP ID that no other origin shares. */
function orphanedPasskeys(db: Database, origin: string, others: string[]) {
  const host = hostOf(origin)
  if (others.some((other) => hostOf(other) === host)) return 0
  return db
    .select({ n: count() })
    .from(passkeys)
    .where(eq(passkeys.rpId, host))
    .get()!.n
}

/**
 * Whether deleting the passkeys of `host` leaves the admin no login method:
 * they have one there, none anywhere else, and no Telegram, which is theirs
 * only while the server has a bot (`telegramOn`). Nobody else could then
 * let them back in, so an origin that would do this is not removed. A
 * viewer left with nothing is the admin's to invite again; that is allowed.
 */
function locksAdminOut(db: Executor, host: string, telegramOn: boolean) {
  if (telegramOn) return false
  const admin = adminId(db)
  const has = (where: ReturnType<typeof eq>) =>
    !!db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(and(eq(passkeys.userId, admin), where))
      .limit(1)
      .get()
  return has(eq(passkeys.rpId, host)) && !has(ne(passkeys.rpId, host))
}

/**
 * How many users deleting the passkeys of `host` leaves with no login
 * method: a passkey there, none elsewhere, and no Telegram (bound, or the
 * admin's, while the server has a bot). They cannot sign in again until
 * the admin invites them anew.
 */
function strandedUsers(db: Executor, host: string, telegramOn: boolean) {
  const here = new Set<string>()
  const elsewhere = new Set<string>()
  for (const row of db
    .select({ user: passkeys.userId, rpId: passkeys.rpId })
    .from(passkeys)
    .all())
    (row.rpId === host ? here : elsewhere).add(row.user)
  const telegram = new Set(
    telegramOn
      ? [
          adminId(db),
          ...db
            .select({ user: telegramBindings.userId })
            .from(telegramBindings)
            .all()
            .map((row) => row.user),
        ]
      : [],
  )
  return [...here].filter((user) => !elsewhere.has(user) && !telegram.has(user))
    .length
}

/** `telegramOn`: whether the server has a bot, so the admin has Telegram. */
export function listOrigins(
  db: Database,
  webAppUrl: string | undefined,
  telegramOn: boolean,
): OriginView[] {
  const builtin = builtinOf(webAppUrl)
  const all = allowedOrigins(db, webAppUrl)
  const others = (origin: string) => all.filter((o) => o !== origin)
  const rows = db
    .select()
    .from(webOrigins)
    .orderBy(asc(webOrigins.createdAt), asc(webOrigins.id))
    .all()
    .filter((row) => row.origin !== builtin)
  return [
    ...(builtin
      ? [{ origin: builtin, passkeys: 0, blocked: false, stranded: 0 }]
      : []),
    ...rows.map((row) => {
      const orphaned = orphanedPasskeys(db, row.origin, others(row.origin))
      const host = hostOf(row.origin)
      return {
        id: row.id,
        origin: row.origin,
        passkeys: orphaned,
        blocked: orphaned > 0 && locksAdminOut(db, host, telegramOn),
        stranded: orphaned > 0 ? strandedUsers(db, host, telegramOn) : 0,
        created_at: row.createdAt.toISOString(),
      }
    }),
  ]
}

export function addOrigin(
  db: Database,
  webAppUrl: string | undefined,
  input: string,
  now = Date.now(),
): OriginView {
  const origin = normalizeOrigin(input)
  if (!origin)
    throw new HTTPException(400, { message: '请输入 https 开头的地址' })
  if (allowedOrigins(db, webAppUrl).includes(origin))
    throw new HTTPException(409, { message: '这个域名已经在列表中' })
  const row = db
    .insert(webOrigins)
    .values({ id: newId(), origin, createdAt: new Date(now) })
    .returning()
    .get()
  return {
    id: row.id,
    origin,
    passkeys: 0,
    blocked: false,
    stranded: 0,
    created_at: row.createdAt.toISOString(),
  }
}

/**
 * Stop serving an origin: its passkeys are deleted and its /passkey and
 * /login links stop working. Passkeys stay when another allowed origin has
 * the same host. Refused (409), with nothing removed, when it would leave
 * the admin no login method (`locksAdminOut`): checked in this transaction,
 * before the passkeys go.
 */
export function removeOrigin(
  db: Database,
  webAppUrl: string | undefined,
  id: string,
  telegramOn: boolean,
): { origin: string; passkeys: number } | undefined {
  return db.transaction((tx) => {
    const row = tx
      .delete(webOrigins)
      .where(eq(webOrigins.id, id))
      .returning()
      .get()
    if (!row) return
    tx.delete(passkeyTokens).where(eq(passkeyTokens.origin, row.origin)).run()
    tx.delete(loginTokens).where(eq(loginTokens.origin, row.origin)).run()
    const host = hostOf(row.origin)
    const remaining = tx
      .select({ origin: webOrigins.origin })
      .from(webOrigins)
      .all()
      .map((other) => other.origin)
    const builtin = builtinOf(webAppUrl)
    const shared = [...remaining, ...(builtin ? [builtin] : [])].some(
      (other) => hostOf(other) === host,
    )
    if (!shared && locksAdminOut(tx, host, telegramOn))
      throw new HTTPException(409, { message: LOCKS_ADMIN_OUT })
    const deleted = shared
      ? []
      : tx
          .delete(passkeys)
          .where(eq(passkeys.rpId, host))
          .returning({ id: passkeys.id })
          .all()
    return { origin: row.origin, passkeys: deleted.length }
  })
}
