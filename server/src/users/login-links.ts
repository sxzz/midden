// Login links (the bot's /login): a browser signs in as whoever asked the
// bot, without a passkey. The bot answers only the admin
// (OWNER_TELEGRAM_ID) and bound viewers, so a link stands for its sender's
// Telegram account, the way the Mini App's launch data does. One per
// origin, good for 10 minutes and once; only the tokens' digests are kept.
import { createHash } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import { loginTokens, users } from '#db/schema.ts'
import { newToken } from './invites.ts'
import type { Database, Executor } from '#db/client.ts'

/** How long a login link stays good. */
export const LOGIN_TTL = 10 * 60 * 1000

const digestOf = (token: string) =>
  createHash('sha256').update(token).digest('hex')

/**
 * One fresh link token per origin for `user` (who sent /login); their
 * links handed out before stop working.
 */
export function createLoginTokens(
  db: Database,
  user: string,
  origins: string[],
  now = Date.now(),
): { origin: string; token: string }[] {
  return db.transaction((tx) => {
    dropLoginTokens(tx, user)
    return origins.map((origin) => {
      const token = newToken()
      tx.insert(loginTokens)
        .values({
          digest: digestOf(token),
          userId: user,
          origin,
          expiresAt: new Date(now + LOGIN_TTL),
        })
        .run()
      return { origin, token }
    })
  })
}

/**
 * Use a login link on `origin`: whose it was, or undefined when it is not
 * good there (unknown, used, expired, another origin's, a revoked user's).
 * A link dies with its first use on its own origin, whatever comes of it;
 * presented on another origin it is left alone, since an origin is checked
 * before anything is spent.
 */
export function useLoginToken(
  db: Database,
  token: string,
  origin: string,
  now = Date.now(),
): string | undefined {
  return db.transaction((tx) => {
    const used = tx
      .delete(loginTokens)
      .where(
        and(
          eq(loginTokens.digest, digestOf(token)),
          eq(loginTokens.origin, origin),
        ),
      )
      .returning()
      .get()
    if (!used || used.expiresAt.getTime() <= now) return
    // Revoking deletes a user's links; this is a second guard.
    const user = tx
      .select({ revokedAt: users.revokedAt })
      .from(users)
      .where(eq(users.id, used.userId))
      .get()
    return user && !user.revokedAt ? used.userId : undefined
  })
}

/** Drop a user's login links: they asked for new ones, or lost Telegram. */
export function dropLoginTokens(tx: Executor, user: string): void {
  tx.delete(loginTokens).where(eq(loginTokens.userId, user)).run()
}

/** Drop links nobody used in time. */
export function pruneLoginTokens(db: Database, now = Date.now()): void {
  db.delete(loginTokens)
    .where(lt(loginTokens.expiresAt, new Date(now)))
    .run()
}
