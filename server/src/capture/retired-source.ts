import { and, eq, ne, sql } from 'drizzle-orm'
import {
  captureRunning,
  captures,
  connections,
  submissions,
} from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { defaultProvider, hasPublicSource } from '#platforms/registry.ts'
import { failCapture } from './lifecycle.ts'
import { selectedConnection } from './records.ts'
import type { Executor } from '#db/client.ts'
import type { Platform } from '#platforms/platform.ts'
import type { CaptureContext } from './context.ts'

/*
 * Sources a platform no longer has (`Platform.retiredProviders`: Threads
 * read without an account or through Instagram accounts until 2026-12) are
 * still named by what was captured or saved through them: queued captures,
 * a submission's source for its next pages, saved content's source for its
 * refreshes. Each gives way to the source whoever asks would get now: the
 * account they selected for the platform, or none where the platform reads
 * without one. The rows that name it stay as they are, as history.
 */

export const isRetired = (platform: Platform, providerId: string | undefined) =>
  !!providerId && !!platform.retiredProviders?.includes(providerId)

/** Said where a capture needs an account and none is selected. */
export const accountNeeded = (platform: Platform) =>
  new AppError(
    'account_required',
    platform.setup?.() ??
      `需要先在采集账号中添加 ${platform.description.displayName || platform.description.adapterId} 账号`,
  )

/**
 * What a user's captures of a platform go through now; `account_required`
 * when it needs an account and none is selected.
 */
export function currentSource(
  db: Executor,
  platform: Platform,
  userId: string | null,
): { providerId: string; connectionId: string | null } {
  const connectionId =
    selectedConnection(
      db,
      platform.description.adapterId,
      userId,
      hasPublicSource(platform),
    ) || null
  if (!connectionId) {
    try {
      return { providerId: defaultProvider(platform, 'none').id, connectionId }
    } catch {
      throw accountNeeded(platform)
    }
  }
  const { providerId } = db
    .select({ providerId: connections.providerId })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get()!
  return { providerId, connectionId }
}

/**
 * Move a queued capture off a retired source, onto its initiator's current
 * one, before it is fetched; or hand its requests to an identical capture
 * already running there; or fail it, when that needs an account and none
 * is selected. Returns whether it is still this capture's to fetch.
 */
export function leaveRetiredSource(
  ctx: CaptureContext,
  captureId: string,
): boolean {
  return ctx.db.transaction((tx) => {
    const capture = tx
      .select()
      .from(captures)
      .where(eq(captures.id, captureId))
      .get()
    if (capture?.state !== 'queued') return false
    const platform = ctx.platforms.byId(capture.adapterId)
    if (!isRetired(platform, capture.providerId)) return true
    let source
    try {
      source = currentSource(tx, platform, capture.userId)
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      failCapture(ctx, tx, captureId, error.message)
      return false
    }
    const running = tx
      .select({ id: captures.id })
      .from(captures)
      .where(
        and(
          eq(captures.collectionId, capture.collectionId),
          ne(captures.id, captureId),
          eq(captures.adapterId, capture.adapterId),
          eq(captures.providerId, source.providerId),
          sql`coalesce(${captures.connectionId}, '') = ${source.connectionId ?? ''}`,
          eq(captures.pageCursor, capture.pageCursor),
          eq(captures.pageSize, capture.pageSize),
          eq(captures.automatic, capture.automatic),
          captureRunning,
        ),
      )
      .get()
    if (running) {
      tx.update(submissions)
        .set({ captureId: running.id })
        .where(eq(submissions.captureId, captureId))
        .run()
      failCapture(ctx, tx, captureId, '已并入同一内容正在进行的采集')
      return false
    }
    tx.update(captures)
      .set({
        providerId: source.providerId,
        connectionId: source.connectionId,
        scope: source.connectionId
          ? `connection:${source.connectionId}`
          : 'public',
        credentialRevision: null,
      })
      .where(eq(captures.id, captureId))
      .run()
    return true
  })
}
