import { Buffer } from 'node:buffer'
import { and, eq } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import {
  assets,
  captures,
  captureTargets,
  collections,
  connections,
  sourceResponseBodies,
  sourceResponses,
  submissions,
} from '#db/schema.ts'
import { AppError } from '#errors.ts'
import {
  PermanentError,
  RetryError,
  SnoozeError,
  type Job,
} from '#jobs/queue.ts'
import { isProviderFailure, type Platform } from '#platforms/platform.ts'
import {
  FetchRequest,
  type Credential,
  type FetchResponse,
  type Provider,
  type Resource,
} from '#platforms/protocol.ts'
import { provider as findProvider, supports } from '#platforms/registry.ts'
import { status } from '#platforms/rpc.ts'
import { traceUpstream, type RateGate } from '#platforms/upstream.ts'
import {
  MAX_MEDIA,
  MAX_PURPOSED_MEDIA,
  type CaptureContext,
} from './context.ts'
import {
  classifyFailure,
  credentialRequired,
  passingFailure,
  retryAfter,
  sourceState,
  sourceStateExplicit,
} from './errors.ts'
import { validateGraph } from './graph.ts'
import { sha256Hex } from './json.ts'
import { finalizeSettled, loadCapture, validateExecution } from './lifecycle.ts'
import { cacheKey, isRemoved, knownUnavailable, mediaKey } from './media-key.ts'
import { cachedBlob, mediaSize, reuseKey, thumbnailDue } from './media-reuse.ts'
import { storedOptions } from './options.ts'
import { isRateLimited, rateGate, rateLimitWait } from './rate-limits.ts'
import { leaveRetiredSource } from './retired-source.ts'
import { resolveCaptureScope } from './scope.ts'
import { fileLimit } from './size-limit.ts'
import { observeSourceState } from './source-state.ts'
import { loadStaging, stageResult } from './staging.ts'
import type { Payload } from './payload.ts'

const FETCH_DEADLINE = 45_000
const MAX_TEXT = 1 << 20
const MAX_SOURCE_BYTES = 4 << 20
const MAX_RELATED = 512
const MAX_PREFETCH = 64 << 10
const MAX_CURSOR = 4096
const MAX_SOURCE_URL = 8192

// Captures using one account run one at a time, to stay gentle with it.
const busyConnections = new Set<string>()

/**
 * Take an account for one request at a time; snoozes the job while another
 * holds it. Returns the release.
 */
export function holdConnection(id: string): () => void {
  if (busyConnections.has(id)) throw new SnoozeError(1000)
  busyConnections.add(id)
  return () => busyConnections.delete(id)
}

/**
 * The date cutoff a collection page may stop reading at: the earliest of its
 * runs', when every run sharing the page has one. Stopping early keeps the
 * real next cursor, so a run that reads on loses nothing.
 */
function pageCutoff(ctx: CaptureContext, captureId: string): string {
  const cutoffs = ctx.db
    .select({ options: submissions.captureOptions })
    .from(submissions)
    .where(eq(submissions.captureId, captureId))
    .all()
    .map((row) => storedOptions(row.options).since ?? '')
  if (!cutoffs.length || cutoffs.includes('')) return ''
  return cutoffs.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b))
}

/** Fetch a queued capture and stage its result for download and finalize. */
export async function runCapture(ctx: CaptureContext, job: Job): Promise<void> {
  const { db } = ctx
  if (!leaveRetiredSource(ctx, job.ref)) return
  const capture = db.transaction((tx) => loadCapture(tx, job.ref))
  if (capture?.state !== 'queued') return
  const collection = db
    .select()
    .from(collections)
    .where(eq(collections.id, capture.collectionId))
    .get()!
  const platform = ctx.platforms.byId(capture.adapterId)
  const identity = {
    externalId: collection.externalId,
    providerId: capture.providerId,
    platform: collection.platform,
    kind: collection.kind,
    objectScope: collection.objectScope,
  }
  const { response, staged, revision } = await fetchTarget(ctx, {
    platform,
    policy: findProvider(platform, capture.providerId),
    connectionId: capture.connectionId,
    identity,
    request: () => ({
      url: collection.url,
      ...identity,
      connectionId: capture.connectionId ?? '',
      accessScope: capture.scope,
      requestId: capture.id,
      pageSize: capture.pageSize,
      pageCursor: capture.pageCursor,
      automatic: capture.automatic,
      prefetch: loadStaging(db, capture.id)?.prefetch ?? Buffer.alloc(0),
      since: capture.isCollection ? pageCutoff(ctx, capture.id) : '',
    }),
    job,
    logged: {
      captureId: capture.id,
      platform: collection.platform,
      providerId: capture.providerId,
      connectionId: capture.connectionId,
      target: {
        kind: collection.kind,
        externalId: collection.externalId,
        url: collection.url,
      },
    },
    onError: (error, gate, revision) =>
      onFetchError(ctx, capture, revision, error, gate),
  })
  commit(ctx, capture.id, revision, response, staged)
}

/** One platform call for a target, as a capture or a preview makes it. */
export interface FetchTarget {
  platform: Platform
  policy: Provider
  /** The account to go through, or null for the public source. */
  connectionId: string | null
  /** What the response must be about. */
  identity: Identity
  /**
   * The request, without the credential. Built once the account is taken,
   * as a capture's prefetch is read then.
   */
  request: () => Partial<FetchRequest>
  /** The job it runs in: its signal, and its attempts for `readAgain`. */
  job: Job
  /** Fields of the job's log lines. */
  logged: Record<string, unknown>
  /**
   * What a failed call throws instead, given the rate gate it went through
   * and the account's credential revision.
   */
  onError: (error: unknown, gate: RateGate, revision: number | null) => unknown
}

/**
 * Ask the platform for a target and validate what it returns (`stage`):
 * the account's credential, lent only once the platform says it needs it
 * where it can say so (`credential.deferred`), one request at a time per
 * account (`holdConnection`), the rate gate, the upstream trace, and a
 * listing cut short read again (`readAgain`). Writes nothing itself; the
 * caller's `onError` records what a failure says.
 */
export async function fetchTarget(
  ctx: CaptureContext,
  target: FetchTarget,
): Promise<{
  response: FetchResponse
  staged: Staged
  revision: number | null
}> {
  const { db } = ctx
  const { platform, policy, connectionId, job } = target
  let credential: Credential | undefined
  let revision: number | null = null
  if (connectionId) {
    const connection = db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .get()
    if (
      connection?.state !== 'ready' ||
      !connection.credentialRef ||
      connection.providerId !== target.identity.providerId
    )
      throw new AppError('connection')
    revision = connection.revision
    credential = {
      data: Buffer.from(ctx.openCredential(connection.credentialRef)),
    }
  }
  if (!supports(policy, 'capture.fetch')) throw new AppError('unsupported')
  if (Boolean(connectionId) === (policy.authentication === 'none'))
    throw new AppError('unsupported')

  const deferred = !!connectionId && supports(policy, 'credential.deferred')
  let holding = false
  let release = () => {}
  const take = () => {
    if (!connectionId || holding) return
    release = holdConnection(connectionId)
    holding = true
  }
  try {
    if (!deferred) take()
    const signal = AbortSignal.any([
      job.signal,
      AbortSignal.timeout(FETCH_DEADLINE),
    ])
    const request = FetchRequest.fromPartial(target.request())
    const logger = ctx.logger.child({
      jobId: job.id,
      jobType: job.type,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      ...target.logged,
    })
    const gate = rateGate(ctx, connectionId)
    const response = await traceUpstream(
      { logger, classify: (error) => classifyFailure(job, error), gate },
      async () => {
        let result: FetchResponse
        try {
          if (deferred) {
            // The account is lent only once the platform says it needs it.
            try {
              result = await platform.fetch(
                { ...request, credentialDeferred: true },
                signal,
              )
            } catch (error) {
              if (!credentialRequired(error)) throw error
              take()
              result = await platform.fetch({ ...request, credential }, signal)
            }
          } else
            result = await platform.fetch({ ...request, credential }, signal)
        } catch (error) {
          throw target.onError(error, gate, revision)
        }
        const cut = readAgain(result, job)
        if (cut !== undefined) throw target.onError(cut, gate, revision)
        return result
      },
    )
    const staged = stage(
      response,
      policy,
      platform.description.entityTypes,
      target.identity,
    )
    return { response, staged, revision }
  } finally {
    if (holding) release()
  }
}

/**
 * The error to fail the call with when a listing was cut short by a failure
 * that passes, so the job reads it again rather than keep the part read: a
 * rate limit waits for its end without using an attempt (no bound needed:
 * a page is a handful of requests, and each wait opens a fresh window); a
 * timeout or a source down for now is tried again with the queue's backoff,
 * and the last attempt keeps what it read, as before.
 */
function readAgain(response: FetchResponse, job: Job): unknown {
  if (!response.interrupted) return
  const error = response.interruption
  if (isRateLimited(error)) return error
  if (passingFailure(error) && job.attempt < job.maxAttempts) return error
}

/** A rejected session needs signing in again before it is used. */
export function markReauth(
  ctx: CaptureContext,
  connectionId: string,
  revision: number | null,
  error: unknown,
): void {
  if (!isProviderFailure(error) || error.code !== status.UNAUTHENTICATED) return
  ctx.db
    .update(connections)
    .set({ state: 'reauth_required' })
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.revision, revision ?? -1),
        eq(connections.state, 'ready'),
      ),
    )
    .run()
}

/** Record what a fetch error says about the account and the source. */
function onFetchError(
  ctx: CaptureContext,
  capture: { connectionId: string | null; collectionId: string },
  revision: number | null,
  error: unknown,
  gate: RateGate,
): unknown {
  const limited = rateLimitWait(gate, error)
  if (limited) return limited
  if (capture.connectionId)
    markReauth(ctx, capture.connectionId, revision, error)
  const gone = sourceState(error)
  if (gone)
    observeSourceState(
      ctx,
      capture.collectionId,
      gone,
      sourceStateExplicit(error),
    )
  const seconds = retryAfter(error)
  if (seconds)
    return new RetryError('来源平台暂时出错', seconds * 1000, {
      cause: error,
    })
  return error
}

export interface Identity {
  externalId: string
  providerId: string
  platform: string
  kind: string
  objectScope: string
}

export interface Staged {
  payload: Payload
  resources: Resource[]
  sources: FetchResponse['sourceResponses']
}

function validURL(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return (
    ['http:', 'https:'].includes(url.protocol) &&
    !!url.hostname &&
    !url.username &&
    !url.password
  )
}

/** Validate a fetch result and turn it into the payload to stage. */
export function stage(
  response: FetchResponse,
  policy: Provider,
  entityTypes: Parameters<typeof validateGraph>[2],
  identity: Identity,
): Staged {
  if (
    response.externalId !== identity.externalId ||
    response.providerId !== identity.providerId
  )
    throw new PermanentError('平台返回的内容与链接不符')
  validateRelated(response, policy, identity)
  if (Buffer.byteLength(response.text) > MAX_TEXT)
    throw new PermanentError('正文超出长度上限')
  const graph = validateGraph(response, policy, entityTypes)
  const sources = keepSources(response.sourceResponses)

  const payload: Payload = {
    ...(response.authorName ? { author_name: response.authorName } : {}),
    ...(response.publishedAt ? { published_at: response.publishedAt } : {}),
    ...(response.summary ? { summary: response.summary } : {}),
    ...(graph ? { graph: graph.graph } : {}),
    text: response.text,
    text_kind: response.textKind,
    warnings: [...response.warnings],
    adapter_version: response.adapterVersion,
    ...(response.textSource ? { text_source: response.textSource } : {}),
    ...(response.incomplete ? { incomplete: true } : {}),
    ...(response.interrupted ? { interrupted: true } : {}),
    ...(graph && Object.keys(graph.metrics).length
      ? { metrics: graph.metrics }
      : {}),
    ...(graph && Object.keys(graph.metricPaths).length
      ? { metric_paths: graph.metricPaths }
      : {}),
  }

  // Apply the media limits, keeping graph references to what stays.
  const kept: Resource[] = []
  const positions = new Map<number, number>()
  let media = 0
  let purposed = 0
  for (const [index, resource] of response.resources.entries()) {
    if (
      Buffer.byteLength(resource.altText) > MAX_TEXT ||
      Buffer.byteLength(resource.purpose) > 128
    )
      throw new PermanentError('媒体信息超出上限')
    let keep =
      resource.kind === 'image' ||
      resource.kind === 'video' ||
      // A document that is neither, where the platform keeps such.
      (resource.kind === 'file' && supports(policy, 'media.file'))
    // A post's custom emoji (Telegram) are as many as its text uses, each
    // small and downloaded once however many posts use it: no limit.
    if (resource.purpose === 'emoji') {
      // Kept as it is.
    } else if (resource.purpose) keep &&= ++purposed <= MAX_PURPOSED_MEDIA
    else keep &&= ++media <= MAX_MEDIA
    if (!keep) {
      payload.incomplete = true
      payload.warnings.push('部分资源类型不支持或资源数量超过限制')
      continue
    }
    positions.set(index, kept.length)
    kept.push(resource)
    ;(payload.media_descriptions ??= []).push(resource.altText)
    ;(payload.media_sensitive ??= []).push(resource.sensitive)
  }
  for (const entity of payload.graph?.entities ?? []) {
    if (!entity.resource_indices) continue
    const indices = entity.resource_indices
      .map((index) => positions.get(index))
      .filter((index) => index !== undefined)
    if (indices.length) entity.resource_indices = indices
    else delete entity.resource_indices
  }
  return { payload, resources: kept, sources }
}

function validateRelated(
  response: FetchResponse,
  policy: Provider,
  identity: Identity,
): void {
  if (
    response.nextPageCursor.length > MAX_CURSOR ||
    response.maxBatchSize > 1000 ||
    ((response.nextPageCursor || response.maxBatchSize > 0) &&
      !supports(policy, 'capture.page'))
  )
    throw new PermanentError('平台返回的翻页信息无效')
  const canonical = response.canonicalTarget
  if (
    canonical &&
    (!supports(policy, 'capture.canonical') ||
      canonical.platform !== identity.platform ||
      canonical.kind !== identity.kind ||
      canonical.objectScope !== identity.objectScope ||
      !canonical.externalId ||
      !validURL(canonical.url))
  )
    throw new PermanentError('平台返回的规范链接无效')
  if (response.relatedTargets.length && !supports(policy, 'capture.related'))
    throw new PermanentError('平台返回了未声明的关联内容')
  if (response.relatedTargets.length > MAX_RELATED)
    throw new PermanentError('单页关联内容超过 512 条')
  for (const target of response.relatedTargets) {
    if (!validURL(target.url))
      throw new PermanentError('平台返回的关联内容无效')
    if (
      target.prefetch.length &&
      (target.prefetch.length > MAX_PREFETCH ||
        !supports(policy, 'capture.prefetch'))
    )
      throw new PermanentError('平台返回的预取内容无效或过大')
  }
}

/** Raw responses in order, up to 4 MiB in total; each must be JSON. */
function keepSources(
  sources: FetchResponse['sourceResponses'],
): FetchResponse['sourceResponses'] {
  const kept: FetchResponse['sourceResponses'] = []
  let total = 0
  for (const source of sources) {
    total += source.body.length
    if (total > MAX_SOURCE_BYTES) break
    kept.push(source)
  }
  for (const source of kept) {
    let valid = source.body.length > 0 && !!source.contentType
    valid &&= source.sourceUrl.length <= MAX_SOURCE_URL
    if (valid) {
      try {
        JSON.parse(Buffer.from(source.body).toString('utf8'))
      } catch {
        valid = false
      }
    }
    if (!valid) throw new PermanentError('平台原始响应无效')
  }
  return kept
}

/** Store the staged result and start downloading its media. */
function commit(
  ctx: CaptureContext,
  captureId: string,
  revision: number | null,
  response: FetchResponse,
  staged: Staged,
): void {
  ctx.db.transaction((tx) => {
    let capture = loadCapture(tx, captureId)
    if (capture?.state !== 'queued') return
    validateExecution(tx, capture, revision)
    if (response.canonicalTarget) {
      resolveCaptureScope(ctx, tx, captureId, response.canonicalTarget)
      capture = loadCapture(tx, captureId)
      // Joined an identical capture already running; it stores the result.
      if (capture?.state !== 'queued') return
    }
    const collection = tx
      .select({ platform: collections.platform })
      .from(collections)
      .where(eq(collections.id, capture.collectionId))
      .get()!
    tx.update(captures)
      .set({
        credentialRevision: revision,
        nextPageCursor: response.nextPageCursor,
        maxBatchSize: response.maxBatchSize,
        state: 'downloading',
        adapterVersion: response.adapterVersion,
      })
      .where(eq(captures.id, captureId))
      .run()
    const targets = response.relatedTargets
    if (targets.length)
      tx.insert(captureTargets)
        .values({
          captureId,
          targets: targets.map((target) => ({
            url: target.url,
            refreshAfterSeconds: target.refreshAfterSeconds,
            updatedAt: target.updatedAt,
            publishedAt: target.publishedAt,
            mediaTypes: target.mediaTypes,
            postType: target.postType,
            ...(target.listedAt ? { listedAt: target.listedAt } : {}),
            ...(target.pinned ? { pinned: true } : {}),
          })),
        })
        .run()
    // Prefetches are only needed until the targets are submitted.
    const prefetches = targets.map((target) =>
      target.prefetch.length
        ? Buffer.from(target.prefetch).toString('base64')
        : null,
    )
    stageResult(
      tx,
      captureId,
      staged.payload,
      prefetches.some((prefetch) => prefetch !== null) ? prefetches : null,
    )
    for (const [position, source] of staged.sources.entries()) {
      const body = Buffer.from(source.body)
      const id = newId()
      const { changes } = tx
        .insert(sourceResponses)
        .values({
          id,
          captureId,
          position,
          contentType: source.contentType,
          sourceUrl: source.sourceUrl,
          sha256: sha256Hex(body),
          size: body.length,
        })
        .onConflictDoNothing()
        .run()
      if (changes)
        tx.insert(sourceResponseBodies).values({ responseId: id, body }).run()
    }
    const limit = fileLimit(tx, captureId)
    for (const [position, resource] of staged.resources.entries()) {
      const assetId = newId()
      const key = mediaKey(collection.platform, resource)
      const cache = cacheKey(collection.platform, resource, key)
      // Media the owner removed is listed but never fetched again, nor is
      // media known to be larger than this capture's limit.
      // Media the platform says cannot be had (now, or to an earlier
      // capture) is an entry only: never downloaded, and no failure.
      const unavailable =
        resource.unavailable?.reason ??
        (resource.purpose ? undefined : knownUnavailable(tx, key))
      const removed = unavailable === undefined && isRemoved(tx, key, limit)
      // Media stored before under the same immutable key is ready at once,
      // with no download job: most media of a capture made again.
      const reused =
        removed || unavailable !== undefined
          ? undefined
          : cachedBlob(tx, reuseKey({ cacheKey: cache, mediaKey: key }))
      tx.insert(assets)
        .values({
          id: assetId,
          captureId,
          position,
          sourceUrl: resource.url,
          kind: resource.kind as 'image' | 'video' | 'file',
          cacheKey: cache,
          mediaKey: key,
          ...(removed ? { state: 'removed' as const } : {}),
          ...(reused ? { state: 'ready' as const, blobId: reused } : {}),
          ...(unavailable === undefined
            ? {}
            : { state: 'unavailable' as const, error: unavailable }),
          altText: resource.altText,
          sensitive: resource.sensitive,
          purpose: resource.purpose,
          ...mediaSize(resource),
          thumbnailUrl: resource.thumbnailUrl || null,
          variants: resource.variants ?? null,
          fileName: resource.fileName?.slice(0, 255) || null,
        })
        .run()
      // Media stored before its thumbnail could be had gets it now.
      if (
        removed ||
        unavailable !== undefined ||
        (reused &&
          !thumbnailDue(tx, {
            blobId: reused,
            thumbnailUrl: resource.thumbnailUrl || null,
          }))
      )
        continue
      ctx.queue.enqueue(tx, 'download', assetId)
    }
    finalizeSettled(ctx, tx, captureId)
  })
}
