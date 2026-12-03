// Who signs in (docs/design/multi-user.md): the admin, who is the owner,
// and users, who capture into the same pool. Sessions, passkeys and API tokens each
// belong to a user and go with them.
import { randomBytes } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { newId } from '#db/id.ts'
import {
  apiTokens,
  loginTokens,
  passkeys,
  passkeyTokens,
  telegramBindings,
  telegramBindTokens,
  users,
  watches,
  webSessions,
  type UserRole,
} from '#db/schema.ts'
import { AppError } from '#errors.ts'
import type { Database, Executor } from '#db/client.ts'

export const NAME_MAX = 32

/**
 * The admin's id. The `users` migration made them from the owner, and
 * `users_admin` keeps them the only one. OWNER_TELEGRAM_ID is theirs, and
 * the CLI's tokens.
 */
export function adminId(db: Executor): string {
  const row = db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'admin'))
    .get()
  if (!row) throw new Error('no admin user; the users migration makes one')
  return row.id
}

/** A user as the app shows them. */
export interface UserView {
  id: string
  name: string
  role: UserRole
}

/** The user by id: who a session or token signed in. */
export function userView(db: Executor, id: string): UserView {
  const row = db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(eq(users.id, id))
    .get()
  if (!row) throw new AppError('not_found')
  return row
}

/** Trimmed, at most 32 characters; empty when nothing is left. */
function trimmed(raw: string, what: string): string {
  const text = raw.trim()
  if ([...text].length > NAME_MAX || text.includes('\0'))
    throw new AppError('invalid_request', `${what}最多${NAME_MAX}字`)
  return text
}

/** A nickname as stored: trimmed, 1 to 32 characters. */
export function checkName(raw: string): string {
  const name = trimmed(raw, '昵称')
  if (!name) throw new AppError('invalid_request', '昵称不能为空')
  return name
}

/** An invite's label as stored: trimmed, 1 to 32 characters. */
export function checkLabel(raw: string): string {
  const label = trimmed(raw, '备注')
  if (!label) throw new AppError('invalid_request', '备注不能为空')
  return label
}

/** The admin's note on a user as stored: up to 32 characters, null if none. */
export function checkNote(raw: string): string | null {
  return trimmed(raw, '备注') || null
}

/** A new WebAuthn user handle: 32 random bytes, base64url. */
export const newHandle = () => randomBytes(32).toString('base64url')

/**
 * Make a user, as an invite registers them: their own nickname, and the
 * invite's label as the admin's note; their id.
 */
export function createUser(
  db: Executor,
  input: { name: string; note: string; webauthnId: string },
  now = Date.now(),
): string {
  const id = newId()
  db.insert(users)
    .values({
      id,
      name: checkName(input.name),
      note: checkNote(input.note),
      role: 'user',
      webauthnId: input.webauthnId,
      createdAt: new Date(now),
    })
    .run()
  return id
}

/**
 * A user in the admin's Users page: the admin's note on them, how many ways
 * in they have, and when one was last used; no other activity.
 */
export interface UserListing extends UserView {
  note: string | null
  created_at: string
  /** Revoked: shown as revoked, with no ways in left. */
  revoked_at: string | null
  passkeys: number
  /** Signed-in browsers not expired. */
  sessions: number
  tokens: number
  /**
   * The latest use of a session or an API token they still have, as coarse
   * as those are (a session's is renewed once a day); null when none says.
   */
  last_used_at: string | null
}

const isoOf = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString()

/** Every user, the admin first, then by when they joined. */
export function listUsers(db: Database, now = Date.now()): UserListing[] {
  // How many of a user's rows a table has; drizzle would name the outer
  // id unqualified, as the inner table's.
  const count = (table: string, extra = '') =>
    sql<number>`(SELECT count(*) FROM ${sql.raw(table)} t
      WHERE t.user_id = "users"."id"${sql.raw(extra)})`.mapWith(Number)
  const latest = (table: string) =>
    sql<number | null>`(SELECT max(t.last_used_at) FROM ${sql.raw(table)} t
      WHERE t.user_id = "users"."id")`.mapWith(Number)
  return db
    .select({
      id: users.id,
      name: users.name,
      note: users.note,
      role: users.role,
      createdAt: users.createdAt,
      revokedAt: users.revokedAt,
      passkeys: count('passkeys'),
      sessions: count('web_sessions', ` AND t.expires_at > ${Math.trunc(now)}`),
      tokens: count('api_tokens'),
      lastUsed: latest('web_sessions'),
      lastTokenUse: latest('api_tokens'),
    })
    .from(users)
    .orderBy(sql`${users.role} <> 'admin'`, asc(users.createdAt), asc(users.id))
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      note: row.note,
      role: row.role,
      created_at: row.createdAt.toISOString(),
      revoked_at: row.revokedAt?.toISOString() ?? null,
      passkeys: row.passkeys,
      sessions: row.sessions,
      tokens: row.tokens,
      last_used_at: isoOf(
        Math.max(row.lastUsed ?? 0, row.lastTokenUse ?? 0) || null,
      ),
    }))
}

/**
 * A user the admin may note, revoke or delete: anyone but the admin. In A
 * no one changes role, and the admin cannot be removed.
 */
function other(db: Executor, id: string) {
  const row = db.select().from(users).where(eq(users.id, id)).get()
  if (!row) throw new AppError('not_found', '用户不存在')
  if (row.role === 'admin')
    throw new HTTPException(403, { message: '不能对管理员进行此操作' })
  return row
}

function listed(db: Database, id: string, now: number): UserListing {
  return listUsers(db, now).find((u) => u.id === id)!
}

/** The admin's note on a user; empty clears it. Only the admin sees it. */
export function setNote(
  db: Database,
  id: string,
  note: string,
  now = Date.now(),
): UserListing {
  const checked = checkNote(note)
  other(db, id)
  db.update(users).set({ note: checked }).where(eq(users.id, id)).run()
  return listed(db, id, now)
}

/** A user's own nickname, as they set it; the admin's too. */
export function setNickname(db: Executor, id: string, name: string): UserView {
  const checked = checkName(name)
  db.update(users).set({ name: checked }).where(eq(users.id, id)).run()
  return userView(db, id)
}

/**
 * Revoke a user: their passkeys, sessions and tokens (and the tokens'
 * usage), /passkey and /login links and bound Telegram account go at once,
 * in one transaction; the row stays, marked revoked. A
 * revoked user can still be deleted, never restored: they are invited anew.
 */
export function revokeUser(
  db: Database,
  id: string,
  now = Date.now(),
): UserListing {
  db.transaction((tx) => {
    const row = other(tx, id)
    tx.delete(passkeys).where(eq(passkeys.userId, id)).run()
    tx.delete(webSessions).where(eq(webSessions.userId, id)).run()
    tx.delete(apiTokens).where(eq(apiTokens.userId, id)).run()
    tx.delete(passkeyTokens).where(eq(passkeyTokens.userId, id)).run()
    tx.delete(loginTokens).where(eq(loginTokens.userId, id)).run()
    tx.delete(telegramBindings).where(eq(telegramBindings.userId, id)).run()
    tx.delete(telegramBindTokens).where(eq(telegramBindTokens.userId, id)).run()
    revokeAccounts(tx, id)
    // Their watches stop running; they stay, as their organisation does
    // (Q134). Deleting the user deletes them.
    tx.update(watches)
      .set({ enabled: false })
      .where(eq(watches.userId, id))
      .run()
    if (!row.revokedAt)
      tx.update(users)
        .set({ revokedAt: new Date(now) })
        .where(eq(users.id, id))
        .run()
  })
  return listed(db, id, now)
}

/**
 * A user's own capture accounts go with their access: revoked, their
 * credentials and choices dropped. The rows stay, as the captures that
 * went through them name them.
 */
function revokeAccounts(tx: Executor, userId: string): void {
  tx.run(sql`DELETE FROM account_credentials WHERE id IN
    (SELECT credential_ref FROM connections WHERE user_id = ${userId})`)
  tx.run(sql`UPDATE connections
    SET state = 'revoked', credential_ref = NULL, revision = revision + 1
    WHERE user_id = ${userId} AND state <> 'revoked'`)
  tx.run(sql`DELETE FROM account_selections WHERE user_id = ${userId}`)
}

/**
 * Delete a user: their sessions, passkeys, tokens and bound Telegram
 * account go with the row (foreign keys), and the invite they used forgets
 * them; their tags, notes, folders and watches go too (foreign keys).
 * What they captured stays in the pool, its records and versions with it.
 */
export function deleteUser(db: Database, id: string): void {
  db.transaction((tx) => {
    other(tx, id)
    revokeAccounts(tx, id)
    tx.delete(users).where(eq(users.id, id)).run()
  })
}
