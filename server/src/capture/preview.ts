import { and, count, desc, eq, gte, inArray, isNotNull, lt } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import { connections, linkPreviews } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { readJobControl } from '#jobs/control.ts'
import {
  PermanentError,
  RateLimitError,
  SnoozeError,
  type Job,
} from '#jobs/queue.ts'
import {
  defaultProvider,
  provider as findProvider,
  hasPublicSource,
} from '#platforms/registry.ts'
import { adminId } from '#users/users.ts'
import { safeError } from './errors.ts'
import { fetchTarget, markReauth } from './fetch.ts'
import { identifyAccount } from './identify.ts'
import { rateLimitWait } from './rate-limits.ts'
import { selectedConnection } from './records.ts'
import { accountNeeded } from './retired-source.ts'
import type { Executor } from '#db/client.ts'
import type { ResolveResponse } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

// A link fetched to be shown in Telegram, never saved: the `preview` job
// asks the platform as a capture does (`fetchTarget`: the account, its
// lock, the rate gate, the validation) and keeps the staged result in
// `link_previews` alone. No collection, capture, asset, blob or raw
// response is written, nor the source's state.

export type LinkPreview = typeof linkPreviews.$inferSelect

/** A link's preview is reused this long without asking the platform again. */
export const PREVIEW_REUSE = 24 * 3600_000
/** What a preview fetched is kept that long, a day past its reuse. */
export const PREVIEW_PAYLOAD_KEEP = 2 * 24 * 3600_000
/** The row stays for its 「收藏」 button to find the link. */
export const PREVIEW_KEEP = 30 * 24 * 3600_000
/** Previews a capture account fetches in an hour, the admin's aside. */
export const PREVIEW_QUOTA = 30
const QUOTA_WINDOW = 3600_000
/** A preview waits this long at most for an account busy with a capture. */
const BUSY_GIVE_UP = 5000
/** One attempt, cut short: someone is waiting for it. */
export const PREVIEW_TIMEOUT = 30_000

export const PREVIEW_PAUSED = '后台任务已暂停，暂不预览。'
export const PREVIEW_QUOTA_USED = '采集账号本小时的预览次数已用完，请稍后再试。'
const RATE_LIMITED = '来源平台限流，请稍后再试。'
const BUSY = '采集账号正忙，请稍后再试。'

/**
 * What names a target across requests: platform, kind, scope and id, or
 * the handle in lower case for an account named by it (the same account in
 * any letter case).
 */
export function targetIdentity(target: ResolveResponse): string {
  return [
    target.platform,
    target.kind,
    target.objectScope,
    target.externalId || `@${target.handle!.toLowerCase()}`,
  ].join('|')
}

const now = (ctx: Pick<CaptureContext, 'now'>) => ctx.now?.() ?? Date.now()

export function loadPreview(db: Executor, id: string): LinkPreview | undefined {
  return db.select().from(linkPreviews).where(eq(linkPreviews.id, id)).get()
}

/**
 * The source a preview of the platform goes through: the public one where
 * the platform has it, never an account (X: FxTwitter alone); otherwise
 * the account the admin selected for it.
 */
function previewSource(
  ctx: CaptureContext,
  platform: ReturnType<CaptureContext['platforms']['byId']>,
): { providerId: string; connectionId: string | null } {
  if (hasPublicSource(platform))
    return {
      providerId: defaultProvider(platform, 'none').id,
      connectionId: null,
    }
  const id = selectedConnection(
    ctx.db,
    platform.description.adapterId,
    adminId(ctx.db),
    false,
  )
  const connection = id
    ? ctx.db.select().from(connections).where(eq(connections.id, id)).get()
    : undefined
  if (connection?.state !== 'ready') throw accountNeeded(platform)
  return { providerId: connection.providerId, connectionId: connection.id }
}

/**
 * The preview of the link's target fetched or queued in the last day,
 * which `requestPreview` answers with instead of fetching it again.
 */
export function recentPreview(
  ctx: Pick<CaptureContext, 'db' | 'now' | 'platforms'>,
  url: string,
): LinkPreview | undefined {
  const identity = targetIdentity(ctx.platforms.resolve(url).target)
  return ctx.db
    .select()
    .from(linkPreviews)
    .where(
      and(
        eq(linkPreviews.identity, identity),
        gte(linkPreviews.createdAt, new Date(now(ctx) - PREVIEW_REUSE)),
        inArray(linkPreviews.state, ['queued', 'done']),
      ),
    )
    .orderBy(desc(linkPreviews.createdAt))
    .get()
}

/**
 * A preview of a link for whoever asks: one fetched or queued in the last
 * day for the same target, else a new one queued. Refused while all
 * background work is paused, and once the account it would use fetched
 * `PREVIEW_QUOTA` previews in the last hour for others than the admin.
 */
export function requestPreview(
  ctx: CaptureContext,
  input: { url: string; userId: string | null; admin: boolean },
): LinkPreview {
  const { db } = ctx
  if (readJobControl(db).paused)
    throw new AppError('unsupported', PREVIEW_PAUSED)
  const { platform, target } = ctx.platforms.resolve(input.url)
  const identity = targetIdentity(target)
  const at = now(ctx)
  const reused = recentPreview(ctx, input.url)
  if (reused) return reused
  const source = previewSource(ctx, platform)
  return db.transaction((tx) => {
    if (source.connectionId && !input.admin) {
      const used =
        tx
          .select({ n: count() })
          .from(linkPreviews)
          .where(
            and(
              eq(linkPreviews.connectionId, source.connectionId),
              gte(linkPreviews.createdAt, new Date(at - QUOTA_WINDOW)),
              eq(linkPreviews.counted, true),
            ),
          )
          .get()?.n ?? 0
      if (used >= PREVIEW_QUOTA)
        throw new AppError('forbidden', PREVIEW_QUOTA_USED)
    }
    const row = tx
      .insert(linkPreviews)
      .values({
        id: newId(),
        identity,
        url: target.url,
        input: input.url,
        adapterId: platform.description.adapterId,
        ...source,
        userId: input.userId,
        counted: !!source.connectionId && !input.admin,
        createdAt: new Date(at),
      })
      .returning()
      .get()
    ctx.queue.enqueue(tx, 'preview', row.id, { userId: input.userId })
    return row
  })
}

/** Run a `preview` job: fetch the link and keep what the platform says. */
export async function runPreview(ctx: CaptureContext, job: Job): Promise<void> {
  const row = loadPreview(ctx.db, job.ref)
  if (row?.state !== 'queued') return
  const platform = ctx.platforms.byId(row.adapterId)
  const logged = {
    previewId: row.id,
    platform: row.adapterId,
    providerId: row.providerId,
    connectionId: row.connectionId,
  }
  try {
    let { target } = ctx.platforms.resolve(row.url)
    // An account named by its handle: whose it is, as a capture finds out,
    // with no identity request saved.
    if (!target.externalId) {
      const id = await identifyAccount(
        ctx,
        platform,
        target.handle!,
        job,
        { ...logged, jobId: job.id, jobType: job.type },
        // Nobody's selection where the platform has a public source, so no
        // account is lent (X); else the admin's, as the fetch.
        row.connectionId ? adminId(ctx.db) : null,
      )
      target = platform.identity!.target(id)
    }
    const identity = {
      externalId: target.externalId,
      providerId: row.providerId,
      platform: target.platform,
      kind: target.kind,
      objectScope: target.objectScope,
    }
    const { staged } = await fetchTarget(ctx, {
      platform,
      policy: findProvider(platform, row.providerId),
      connectionId: row.connectionId,
      identity,
      // An account's header alone: no timeline, no lists.
      request: () => ({
        url: target.url,
        ...identity,
        connectionId: row.connectionId ?? '',
        accessScope: row.connectionId
          ? `connection:${row.connectionId}`
          : 'public',
        requestId: row.id,
        automatic: true,
      }),
      job,
      logged: {
        ...logged,
        target: { kind: target.kind, externalId: target.externalId },
      },
      onError: (error, gate, revision) => {
        // Recorded for captures to wait on, but no preview waits for it.
        if (rateLimitWait(gate, error))
          return new PermanentError(RATE_LIMITED, { cause: error })
        // A session the platform rejected is the account's fact to record;
        // what it says of the source is not a preview's to keep.
        if (row.connectionId) markReauth(ctx, row.connectionId, revision, error)
        return error
      },
    })
    ctx.db
      .update(linkPreviews)
      .set({
        state: 'done',
        payload: staged.payload,
        resources: staged.resources,
        fetchedAt: new Date(now(ctx)),
      })
      .where(and(eq(linkPreviews.id, row.id), eq(linkPreviews.state, 'queued')))
      .run()
  } catch (error) {
    // The account is busy with a capture: a short wait, not a queue.
    if (error instanceof SnoozeError) {
      if (now(ctx) - row.createdAt.getTime() >= BUSY_GIVE_UP)
        throw new PermanentError(BUSY)
      throw error
    }
    // Handles' lookups wait for a limit's end; a preview does not.
    if (error instanceof RateLimitError)
      throw new PermanentError(RATE_LIMITED, { cause: error })
    throw error
  }
}

/** A preview failed for good: what to tell whoever asked. */
export function failPreview(
  ctx: CaptureContext,
  id: string,
  error: unknown,
): void {
  ctx.db
    .update(linkPreviews)
    .set({ state: 'failed', error: safeError(error) })
    .where(and(eq(linkPreviews.id, id), eq(linkPreviews.state, 'queued')))
    .run()
}

/**
 * Maintenance: what previews fetched is dropped a day after their reuse
 * ends, and the rows a month after.
 */
export function prunePreviews(ctx: CaptureContext): number {
  const at = now(ctx)
  ctx.db
    .update(linkPreviews)
    .set({ payload: null, resources: null })
    .where(
      and(
        lt(linkPreviews.createdAt, new Date(at - PREVIEW_PAYLOAD_KEEP)),
        isNotNull(linkPreviews.payload),
      ),
    )
    .run()
  const { changes } = ctx.db
    .delete(linkPreviews)
    .where(lt(linkPreviews.createdAt, new Date(at - PREVIEW_KEEP)))
    .run()
  return Number(changes)
}
