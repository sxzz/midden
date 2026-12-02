// Whose a capture record is (docs/design/multi-user.md §10.5): the user who
// started it, its initiator. Each user sees and acts on their own records
// alone; anyone else's id answers as one that does not exist. The admin
// also reads everyone's (the captures page's site-wide view, Q140, Q147),
// but acts only on their own, as everyone does.
import { and, eq, inArray } from 'drizzle-orm'
import { identityRequests, submissions, updates, users } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { sees, type Principal } from '#users/principal.ts'
import type { Executor } from '#db/client.ts'

/**
 * Who started a record (an update, a request, or one being identified):
 * a user's id, or null for maintenance; undefined when there is none. A
 * submission's user is its whole record's: pages, members and an update's
 * items inherit it.
 */
export function recordOwner(
  db: Executor,
  id: string,
): { userId: string | null } | undefined {
  return (
    db
      .select({ userId: updates.userId })
      .from(updates)
      .where(eq(updates.id, id))
      .get() ??
    db
      .select({ userId: submissions.userId })
      .from(submissions)
      .where(eq(submissions.id, id))
      .get() ??
    db
      .select({ userId: identityRequests.userId })
      .from(identityRequests)
      .where(eq(identityRequests.id, id))
      .get()
  )
}

/**
 * The record, if the principal may: act on it (`write`), their own only;
 * or read it, the admin anyone's too. Any other answers as none.
 */
export function ownRecord(
  db: Executor,
  principal: Principal,
  id: string,
  mode: 'read' | 'write',
): void {
  const owner = recordOwner(db, id)
  if (!owner) throw new AppError('not_found')
  if (owner.userId === principal.userId) return
  if (mode === 'read' && sees(principal).siteWide) return
  throw new AppError('not_found')
}

/**
 * Whether a capture (a job's id, as `GET /v1/jobs/:id` takes it) is one the
 * principal asked for: a request of theirs made or joined it. The admin
 * reads any.
 */
export function ownCapture(
  db: Executor,
  principal: Principal,
  captureId: string,
): void {
  if (sees(principal).siteWide) return
  const mine = db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.captureId, captureId),
        eq(submissions.userId, principal.userId),
      ),
    )
    .limit(1)
    .get()
  if (!mine) throw new AppError('not_found')
}

/** Who started each record, by record id. */
export function recordOwners(
  db: Executor,
  ids: string[],
): Map<string, string | null> {
  const found = new Map<string, string | null>()
  if (!ids.length) return found
  for (const table of [updates, submissions, identityRequests] as const)
    for (const row of db
      .select({ id: table.id, userId: table.userId })
      .from(table)
      .where(inArray(table.id, ids))
      .all())
      found.set(row.id, row.userId)
  return found
}

/**
 * Whom a record names as its initiator: a user by their nickname now, not
 * as it was (Q131); one deleted since by id alone (`name` null); `null`
 * for maintenance, the system's own.
 */
export type Initiator = { id: string; name: string | null } | null

/** Initiators of these users' ids, read once. */
export function initiators(
  db: Executor,
  ids: (string | null)[],
): (id: string | null) => Initiator {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  const names = new Map(
    wanted.length
      ? db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, wanted))
          .all()
          .map((row) => [row.id, row.name])
      : [],
  )
  return (id) => (id ? { id, name: names.get(id) ?? null } : null)
}
