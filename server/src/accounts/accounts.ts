import { Buffer } from 'node:buffer'
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { selectedConnection } from '#capture/records.ts'
import { newId } from '#db/id.ts'
import {
  accountCredentials,
  accountSelections,
  connections,
  users,
} from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { isProviderFailure, type Platform } from '#platforms/platform.ts'
import { defaultProvider, supports } from '#platforms/registry.ts'
import { status } from '#platforms/rpc.ts'
import { errorFields, traceUpstream } from '#platforms/upstream.ts'
import { adminId } from '#users/users.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Executor, Transaction } from '#db/client.ts'
import type {
  CheckConnectionResponse,
  Credential,
  Provider,
} from '#platforms/protocol.ts'
import type { Vault } from './vault.ts'

const MAX_NAME = 100
const MAX_CREDENTIAL = 16_384
const CHECK_TIMEOUT = 40_000
const INVALID_CREDENTIAL = new Set<number>([
  status.INVALID_ARGUMENT,
  status.UNAUTHENTICATED,
  status.PERMISSION_DENIED,
  status.FAILED_PRECONDITION,
])

export interface AccountsContext extends CaptureContext {
  vault: Vault
}

/** The provider a platform imports accounts with, if it takes any. */
function accountProvider(platform: Platform): Provider {
  const provider = platform.description.providers.find(
    (p) => p.defaultProvider && p.authentication === 'session',
  )
  if (
    !provider ||
    !supports(provider, 'credential.prepare') ||
    !supports(provider, 'connection.check')
  )
    throw new AppError('unsupported')
  return provider
}

function deleteOrphanCredentials(tx: Transaction): void {
  tx.delete(accountCredentials)
    .where(
      sql`NOT EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.credentialRef} = ${accountCredentials.id})`,
    )
    .run()
}

/**
 * A failed verification as the form shows it, with the platform's reason
 * (platform failures carry only messages of ours, `guard`): a 400 when the
 * credential is what it refused, a 422 when it could not tell. Any other
 * error is a bug of ours and stays one.
 */
function verificationError(error: unknown): unknown {
  if (!isProviderFailure(error)) return error
  return new AppError(
    INVALID_CREDENTIAL.has(error.code)
      ? 'invalid_credential'
      : 'unverified_account',
    `账号验证失败：${error.message}`,
  )
}

/**
 * Run an account check, logging the upstream requests that failed as a
 * capture's are (`traceUpstream`): a check that fails says why in the form,
 * and the log keeps what the platform answered.
 */
function traced<T>(
  ctx: AccountsContext,
  fields: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  return traceUpstream(
    {
      logger: ctx.logger.child({ ...fields, operation: 'account check' }),
      classify: (error) => {
        const { errorCode, errorMessage } = errorFields(error)
        return {
          code: String(errorCode),
          message: String(errorMessage ?? ''),
          retryable: false,
          final: true,
        }
      },
    },
    run,
  )
}

/** Whose captures an account is for: everyone's, or its owner's alone. */
export type AccountScope = 'shared' | 'personal'

/** Who adds or chooses an account, and for whom. */
export interface AccountOwner {
  /** The user acting. */
  userId: string
  /** `personal`: their own account; default `shared`, the admin's to add. */
  scope?: AccountScope
}

/** The `connections.user_id` an owner's account has. */
const ownerId = (owner: AccountOwner) =>
  owner.scope === 'personal' ? owner.userId : null

const sameOwner = (userId: string | null) =>
  userId === null ? isNull(connections.userId) : eq(connections.userId, userId)

/**
 * Import an account from user input (e.g. exported cookies), verify it and
 * select it for its platform. Importing the same account again, in the
 * same scope, updates it.
 */
export async function addAccount(
  ctx: AccountsContext,
  adapterId: string,
  input: { credential: Uint8Array; name?: string },
  owner?: AccountOwner,
): Promise<{ id: string }> {
  if (!input.credential.length) throw new AppError('invalid_account')
  const platform = ctx.platforms.byId(adapterId)
  const provider = accountProvider(platform)
  let credential
  try {
    credential = platform.prepareCredential(provider.id, input.credential)
  } catch (error) {
    throw verificationError(error)
  }
  if (!credential.data.length || credential.data.length > MAX_CREDENTIAL)
    throw new AppError('unverified_account', '账号验证失败：平台返回的凭据无效')
  let account
  try {
    account = await traced(
      ctx,
      { platform: adapterId, providerId: provider.id },
      () =>
        platform.checkConnection(
          provider.id,
          credential,
          AbortSignal.timeout(CHECK_TIMEOUT),
        ),
    )
  } catch (error) {
    throw verificationError(error)
  }
  return storeAccount(
    ctx,
    adapterId,
    provider.id,
    credential,
    account,
    owner,
    input.name,
  )
}

/**
 * Keep a verified account's credential, sealed, and select it for its
 * platform: what importing one ends with, and what a platform's own sign-in
 * (Telegram's QR code) ends with too.
 */
export function storeAccount(
  ctx: AccountsContext,
  adapterId: string,
  providerId: string,
  credential: Credential,
  account: CheckConnectionResponse,
  /** The admin, adding a shared account, when not said. */
  owner?: AccountOwner,
  label?: string,
): { id: string } {
  const name = label?.trim() || '采集账号'
  if (Buffer.byteLength(name) > MAX_NAME) throw new AppError('invalid_account')
  if (!credential.data.length || credential.data.length > MAX_CREDENTIAL)
    throw new AppError('unverified_account', '账号验证失败：平台返回的凭据无效')
  if (!account.accountId)
    throw new AppError('unverified_account', '账号验证失败：没有账号 ID')
  const userId = owner ? ownerId(owner) : null
  const ref = newId()
  const sealed = ctx.vault.seal(ref, credential.data)
  return ctx.db.transaction((tx) => {
    const existing = tx
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.adapterId, adapterId),
          eq(connections.providerId, providerId),
          eq(connections.accountId, account.accountId),
          sameOwner(userId),
          ne(connections.state, 'revoked'),
        ),
      )
      .get()
    tx.insert(accountCredentials).values({ id: ref, ciphertext: sealed }).run()
    const id = existing?.id ?? newId()
    if (existing)
      tx.update(connections)
        .set({
          name,
          state: 'ready',
          credentialRef: ref,
          username: account.username,
          revision: existing.revision + 1,
        })
        .where(eq(connections.id, id))
        .run()
    else
      tx.insert(connections)
        .values({
          id,
          adapterId,
          providerId,
          name,
          accountId: account.accountId,
          username: account.username,
          state: 'ready',
          credentialRef: ref,
          userId,
        })
        .run()
    select(tx, adapterId, id, userId ?? '')
    deleteOrphanCredentials(tx)
    return { id }
  })
}

/** Write one selection row: everyone's (`userId` '') or a user's own. */
function select(
  tx: Transaction,
  adapterId: string,
  connectionId: string | null,
  userId: string,
) {
  tx.insert(accountSelections)
    .values({ adapterId, userId, connectionId })
    .onConflictDoUpdate({
      target: [accountSelections.adapterId, accountSelections.userId],
      set: { connectionId },
    })
    .run()
}

/**
 * The account, when this user may manage it (check, remove): their own;
 * a shared one only for the admin, who adds them. Another user's is none.
 */
function manageable(
  tx: Transaction | AccountsContext['db'],
  id: string,
  userId: string,
) {
  const connection = visible(tx, id, userId)
  if (!connection) throw new AppError('not_found')
  if (connection.userId === null && !isAdmin(tx, userId))
    throw new AppError('forbidden', '共享账号由管理员管理')
  return connection
}

function isAdmin(db: Executor, userId: string): boolean {
  return (
    db
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, userId))
      .get()?.role === 'admin'
  )
}

/**
 * The scope a user adds an account in: the admin's default is shared,
 * anyone else's personal; only the admin adds shared ones (Q119).
 */
export function addScope(
  db: Executor,
  userId: string,
  asked: AccountScope | undefined,
): AccountScope {
  if (isAdmin(db, userId)) return asked ?? 'shared'
  if (asked === 'shared')
    throw new AppError('forbidden', '只有管理员能添加共享账号')
  return 'personal'
}

/** The account, when this user may see and use it. */
function visible(
  tx: Transaction | AccountsContext['db'],
  id: string,
  userId: string,
) {
  const connection = tx
    .select()
    .from(connections)
    .where(eq(connections.id, id))
    .get()
  return connection && (connection.userId ?? userId) === userId
    ? connection
    : undefined
}

/** Remove an account; captures still using it fail when they next check. */
export function revokeAccount(
  ctx: CaptureContext,
  id: string,
  userId: string = adminId(ctx.db),
): void {
  ctx.db.transaction((tx) => {
    const connection = manageable(tx, id, userId)
    if (connection.state === 'revoked') return
    tx.update(connections)
      .set({
        state: 'revoked',
        credentialRef: null,
        revision: connection.revision + 1,
      })
      .where(eq(connections.id, id))
      .run()
    tx.update(accountSelections)
      .set({ connectionId: null })
      .where(eq(accountSelections.connectionId, id))
      .run()
    deleteOrphanCredentials(tx)
  })
}

/** Verify a stored account again, refreshing its username. */
export async function checkAccount(
  ctx: AccountsContext,
  id: string,
  userId: string = adminId(ctx.db),
): Promise<void> {
  const connection = manageable(ctx.db, id, userId)
  if (connection.state !== 'ready' || !connection.credentialRef)
    throw new AppError('connection')
  const platform = ctx.platforms.byId(connection.adapterId)
  const credential = {
    data: ctx.vault.open(ctx.db, connection.credentialRef),
  }
  try {
    const account = await traced(
      ctx,
      {
        platform: connection.adapterId,
        providerId: connection.providerId,
        connectionId: id,
      },
      () =>
        platform.checkConnection(
          connection.providerId,
          credential,
          AbortSignal.timeout(CHECK_TIMEOUT),
        ),
    )
    const updated = ctx.db
      .update(connections)
      .set({ username: account.username })
      .where(
        and(
          eq(connections.id, id),
          eq(connections.revision, connection.revision),
          eq(connections.state, 'ready'),
          eq(connections.accountId, account.accountId),
        ),
      )
      .run()
    if (updated.changes === 0) throw new AppError('connection')
  } catch (error) {
    if (isProviderFailure(error) && error.code === status.UNAUTHENTICATED)
      ctx.db
        .update(connections)
        .set({ state: 'reauth_required' })
        .where(
          and(
            eq(connections.id, id),
            eq(connections.revision, connection.revision),
            eq(connections.state, 'ready'),
          ),
        )
        .run()
    throw verificationError(error)
  }
}

/**
 * Choose the account a user's captures of a platform go through; '' means
 * anonymous. One of their own accounts is theirs alone and leaves
 * everyone's as it is. A shared account, or anonymous, is everyone's
 * choice, the admin's to make: the user's own choice is dropped so that it
 * shows. Anyone else may go back to it (choosing what everyone's is) but
 * not change it.
 */
export function selectAccount(
  ctx: CaptureContext,
  adapterId: string,
  connectionId: string,
  userId: string = adminId(ctx.db),
): void {
  const platform = ctx.platforms.byId(adapterId)
  const forget = (tx: Transaction) =>
    tx
      .delete(accountSelections)
      .where(
        and(
          eq(accountSelections.adapterId, adapterId),
          eq(accountSelections.userId, userId),
        ),
      )
      .run()
  /** Everyone's choice: the admin's to change, anyone's to go back to. */
  const everyones = (tx: Transaction, id: string | null) => {
    if (!isAdmin(tx, userId)) {
      const now = tx
        .select({ id: accountSelections.connectionId })
        .from(accountSelections)
        .where(
          and(
            eq(accountSelections.adapterId, adapterId),
            eq(accountSelections.userId, ''),
          ),
        )
        .get()?.id
      if ((now ?? null) !== id)
        throw new AppError('forbidden', '共享账号的选择由管理员决定')
    }
    forget(tx)
    select(tx, adapterId, id, '')
  }
  if (!connectionId) {
    defaultProvider(platform, 'none')
    ctx.db.transaction((tx) => everyones(tx, null))
    return
  }
  ctx.db.transaction((tx) => {
    const connection = visible(tx, connectionId, userId)
    if (connection?.adapterId !== adapterId || connection.state === 'revoked')
      throw new AppError('not_found')
    if (connection.state !== 'ready') throw new AppError('connection')
    if (connection.userId) select(tx, adapterId, connectionId, userId)
    else everyones(tx, connectionId)
  })
}

/**
 * The platforms and the accounts a user may use: the shared ones and their
 * own, with the one their captures of each platform go through.
 */
export function listAccounts(
  ctx: CaptureContext,
  userId: string = adminId(ctx.db),
) {
  const platforms = ctx.platforms.all().map((platform) => {
    const { adapterId, displayName, providers } = platform.description
    const session = providers.find(
      (p) => p.defaultProvider && p.authentication === 'session',
    )
    let canAdd = true
    try {
      accountProvider(platform)
    } catch {
      canAdd = false
    }
    return {
      id: adapterId,
      name: displayName || adapterId,
      help: session?.credentialHelp ?? '',
      public: providers.some(
        (p) => p.defaultProvider && p.authentication === 'none',
      ),
      canAdd,
      /** Signs accounts in itself instead of taking a pasted credential. */
      login: session && supports(session, 'credential.login') ? 'qr' : '',
      selected: selectedConnection(ctx.db, adapterId, userId),
      /** Everyone's choice, the admin's to change: '' is anonymous. */
      everyones: selectedConnection(ctx.db, adapterId, null),
    }
  })
  const selected = new Set(platforms.map((p) => p.selected).filter(Boolean))
  const accounts = ctx.db
    .select()
    .from(connections)
    .where(
      and(
        ne(connections.state, 'revoked'),
        or(isNull(connections.userId), eq(connections.userId, userId)),
      ),
    )
    .orderBy(asc(connections.name), asc(connections.id))
    .all()
    .map((connection) => ({
      id: connection.id,
      name: connection.name,
      username: connection.username ?? '',
      state: connection.state,
      platform: connection.adapterId,
      scope: (connection.userId ? 'personal' : 'shared') as AccountScope,
      selected: selected.has(connection.id),
    }))
  return { platforms, accounts }
}
