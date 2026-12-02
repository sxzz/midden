// Who a request is, once its login is checked (docs/design/multi-user.md
// §2.1), and what that lets it see. Reads that differ by who asks take it
// from their context (`ReadContext.principal`, `AgentReader.principal`), so
// a read that could not say whom it is for does not type-check.
import type { Executor } from '#db/client.ts'
import type { UserRole } from '#db/schema.ts'
import type { Permission } from '#tokens/tokens.ts'

export interface Principal {
  userId: string
  role: UserRole
  /**
   * A web session, an API token, or `system`: the worker's own reads and
   * the public pages', which see as the admin and are nobody's; or
   * `public`: what a visitor of a share writes (its query, what the query
   * box completes), read in less sight than a user's.
   */
  via: 'session' | 'token' | 'system' | 'public'
  /**
   * A token's permission as made; a user's token reads only, whatever it
   * says, until users' tokens write (docs/design/multi-user.md §10.12, step 3).
   */
  permission?: Permission
}

/**
 * The worker's reads (maintenance, counts) and the public pages': as the
 * admin, but no user, so in nobody's namespace: no tag, note or folder is
 * its own, and what names one is compiled `systemFor` its user. Never a
 * default: a read names it.
 */
export const SYSTEM: Principal = Object.freeze({
  userId: '',
  role: 'admin',
  via: 'system',
})

/**
 * The system reading as one user, in their namespace: a folder's own query,
 * which names its user's tags and folders, compiled for the worker's counts,
 * an update of the folder, or a share of it. Never reads notes
 * (`searchesNotes`), so what it selects says nothing of what a note holds.
 */
export function systemFor(userId: string): Principal {
  return Object.freeze({ userId, role: 'admin', via: 'system' })
}

/**
 * A share's visitor, for what they write: their query and the query box's
 * completions. Nobody, with no sight of anyone's own (`Sight`) and not of
 * the library beyond the share (`wholeLibrary`); what they read is still
 * the share's, read as `SYSTEM` and stripped.
 */
export const PUBLIC: Principal = Object.freeze({
  userId: '',
  role: 'user',
  via: 'public',
})

/**
 * What a principal may see. Code asks this, not the role. Every user, the
 * admin too, sees their own tags, notes, folders, records and personal
 * capture accounts (with the shared ones), never another's
 * (docs/design/multi-user.md §10.7); the admin alone also sees the site's
 * records and watches as a whole. A share's visitor sees none of it.
 */
export interface Sight {
  tags: boolean
  notes: boolean
  /** Their own capture records, their progress and jobs. */
  records: boolean
  /** The shared capture accounts and their own. */
  captureAccounts: boolean
  /**
   * Folders of their own, in full. Without it (a share's visitor), only
   * the publicly shared ones, by name, without what they select by.
   */
  folders: boolean
  /** Everyone's records and watches, each with whose it is (`scope=all`). */
  siteWide: boolean
  /**
   * The library beyond one share: any folder, save dates, follows, what is
   * related to a collection, an account's reposts read from its own
   * timeline, collections by id. A share's visitor has none of it; what they
   * ask of the share is answered from within it.
   */
  wholeLibrary: boolean
}

/** A read that differs by whom it is for: the database, and who asks. */
export interface Seeing {
  db: Executor
  principal: Principal
}

export function sees(principal: Principal): Sight {
  const someone = principal.via !== 'public'
  return {
    tags: someone,
    notes: someone,
    records: someone,
    captureAccounts: someone,
    folders: someone,
    siteWide: principal.role === 'admin' && someone,
    wholeLibrary: someone,
  }
}

/**
 * Whether its searches read notes too: its own user's (`userId`), by
 * session or token. Not the system's, though it sees notes: it compiles
 * folders' own queries and reads for the public pages, whose results
 * others see, and an item found by its note would tell them what the note
 * says.
 */
export function searchesNotes(principal: Principal): boolean {
  return sees(principal).notes && principal.via !== 'system'
}

/**
 * Whether it may write (capture, organise, watch, its own accounts): any
 * user's web session, or the admin's read and write token. A user's token
 * only reads until step 3 (docs/design/multi-user.md §10.12).
 */
export function writes(principal: Principal): boolean {
  if (principal.via === 'session') return true
  return (
    principal.role === 'admin' &&
    principal.via === 'token' &&
    principal.permission === 'rw'
  )
}

/**
 * What the web app offers this principal (`GET /v1/session`'s `can`): it
 * shows controls by these, never by the role. The server still decides
 * every request. Deleting from the pool and sharing stay the admin's
 * (Q123, Q128).
 */
export function abilities(principal: Principal) {
  const write = writes(principal)
  const admin = principal.role === 'admin'
  const session = admin && principal.via === 'session'
  return {
    capture: write,
    organize: write,
    // Deleting one's own tags, folders and watches: any web session.
    tidy: principal.via === 'session',
    share: admin && write,
    delete: session,
    admin: session,
  }
}
