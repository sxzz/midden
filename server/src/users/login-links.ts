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
 * Use a login link on `origin`, in the caller's transaction, which also
 * makes the session: whose it was, or undefined when it is not good there
 * (unknown, used, expired, another origin's, a revoked user's). With one
 * transaction for both, a sign-in that cannot be finished (the database
 * busy) rolls back and leaves the link good for another try, and of two
 * requests with one link only one finds it.
 *
 * A link good here ends with its user's other links, the ones /login made
 * with it for other domains: they have signed in, and what is left over
 * would only be a way in lying about for ten minutes. Presented on another
 * origin a link is left alone, since an origin is checked before anything
 * is spent.
 */
export function useLoginToken(
  tx: Executor,
  token: string,
  origin: string,
  now = Date.now(),
): string | undefined {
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
  if (!user || user.revokedAt) return
  dropLoginTokens(tx, used.userId)
  return used.userId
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
