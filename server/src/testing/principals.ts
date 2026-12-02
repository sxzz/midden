// Who reads, for tests of reads that take a principal.
import { adminId } from '#users/users.ts'
import type { Executor } from '#db/client.ts'
import type { Principal } from '#users/principal.ts'

/** The admin's web session. */
export function adminPrincipal(db: Executor): Principal {
  return { userId: adminId(db), role: 'admin', via: 'session' }
}

/** A context reading as the admin. */
export function asAdmin<T extends { db: Executor }>(
  ctx: T,
): T & { principal: Principal } {
  return { ...ctx, principal: adminPrincipal(ctx.db) }
}
