import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import { eq } from 'drizzle-orm'
import { DiskLowError, TooLargeError } from '#blob/staging.ts'
import { connections } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { PermanentError, RetryError, SnoozeError } from '#jobs/queue.ts'
import { busyKey, isProviderFailure } from '#platforms/platform.ts'
import { hasPublicSource } from '#platforms/registry.ts'
import { status } from '#platforms/rpc.ts'
import { MediaError, retryAfter } from './errors.ts'
import { selectedConnection } from './records.ts'
import { OversizeError } from './size-limit.ts'
import type { Incoming } from '#blob/store.ts'
import type { CaptureContext } from './context.ts'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

// What a download of an original (`download.ts`) and of a thumbnail
// (`thumbnail.ts`) share: one request to the platform's media server, its
// body streamed into the media store (`BlobStore.receive`): straight into
// the bucket with R2, through a staging file into the directory without.

const SECONDS = /^\d+$/

/**
 * A download that receives nothing for this long is given up: a large file
 * takes as long as it needs while its bytes keep coming (the job's own
 * time limit bounds it), and one that stalls is not waited on for minutes.
 */
export const STALL_MS = 2 * 60_000

/** How long a download waits for an account busy with other downloads. */
const BUSY_WAIT_MS = 30_000
// A full disk is not freed in moments: other downloads finish, a person looks.
const DISK_WAIT_MS = 5 * 60_000

/**
 * A watch on a download's progress: its `signal` aborts once `ms` pass
 * without `touch`, which each received chunk calls.
 */
function stallGuard(signal: AbortSignal, ms: number) {
  const stall = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const touch = () => {
    clearTimeout(timer)
    timer = setTimeout(() => stall.abort(), ms)
  }
  touch()
  return {
    signal: AbortSignal.any([signal, stall.signal]),
    touch,
    /** What a failure after an abort was: a stall or the time limit. */
    explain(error: unknown): unknown {
      if (stall.signal.aborted)
        return new MediaError(
          `媒体下载中断：${ms >= 60_000 ? `${Math.round(ms / 60_000)}分钟` : `${Math.round(ms / 1000)}秒`}没有收到数据`,
          { cause: error },
        )
      if (signal.aborted && signal.reason?.name === 'TimeoutError')
        return new MediaError('媒体下载超时', { cause: error })
      return error
    },
    done: () => clearTimeout(timer),
  }
}

/**
 * The chunks of a body, each one telling the guard the download moves.
 * Each wait ends with the guard's signal too: a source that hangs without
 * heeding it would otherwise hold the download, and its job, for good.
 */
async function* watched(
  body: AsyncIterable<Uint8Array>,
  guard: { signal: AbortSignal; touch: () => void },
): AsyncGenerator<Uint8Array> {
  const { signal } = guard
  const iterator = body[Symbol.asyncIterator]()
  let stop: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  stopped.catch(() => {})
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), stopped])
      if (next.done) return
      guard.touch()
      yield next.value
    }
  } finally {
    signal.removeEventListener('abort', stop!)
    // Not awaited: a source that hangs may never answer.
    iterator.return?.()?.catch(() => {})
  }
}

function retryAfterMs(header: string | null): number {
  if (!header) return 0
  if (SECONDS.test(header)) return Number(header) * 1000
  const at = Date.parse(header)
  return Number.isNaN(at) ? 0 : Math.max(at - Date.now(), 0)
}

/**
 * The media server answered, and not with the file: asking it again will
 * not change that, though another address of the same media may do.
 */
export class RefusedError extends PermanentError {
  override name = 'RefusedError'
}

/** The address of a media file, if it is one we fetch. */
export function mediaURL(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new PermanentError('媒体地址无效')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new PermanentError('媒体地址无效')
  return url
}

/** Where a media file comes from: its address, and whose capture named it. */
export interface MediaSource {
  url: string
  /** The platform of the capture that listed it. */
  adapterId: string
  /** The account that capture went through, if any. */
  connectionId: string | null
  /** Who captured it: whose selected account reads it when that one cannot. */
  userId: string | null
}

/** A media file taken in, and the media type its source stated, if any. */
export interface Fetched {
  incoming: Incoming
  stated?: string
}

/**
 * The account a platform's own media is read through: the one its capture
 * used while that is still good, else the one chosen for the platform now.
 */
function mediaAccount(ctx: CaptureContext, source: MediaSource) {
  const ready = (id: string | null) => {
    const connection = id
      ? ctx.db.select().from(connections).where(eq(connections.id, id)).get()
      : undefined
    return connection?.state === 'ready' &&
      connection.credentialRef &&
      connection.adapterId === source.adapterId
      ? connection
      : undefined
  }
  const connection =
    ready(source.connectionId) ??
    ready(
      selectedConnection(
        ctx.db,
        source.adapterId,
        source.userId,
        hasPublicSource(ctx.platforms.byId(source.adapterId)),
      ),
    )
  if (!connection?.credentialRef) throw new AppError('connection')
  return {
    connectionId: connection.id,
    credential: {
      data: Buffer.from(ctx.openCredential(connection.credentialRef)),
    },
  }
}

/**
 * Fetch a media file from wherever it is: over HTTP from its address, or
 * from the platform itself where the file has no address to download
 * (`Platform.media`: Telegram's, read through a capture account). The
 * same errors either way, and the same `maxBytes`; either is given up
 * once it receives nothing for `stallMs`.
 */
export async function fetchSource(
  ctx: CaptureContext,
  source: MediaSource,
  signal: AbortSignal,
  maxBytes = 0,
  stallMs = STALL_MS,
): Promise<Fetched> {
  const media = ctx.platforms
    .all()
    .find((p) => p.description.adapterId === source.adapterId)?.media
  if (!media?.handles(source.url))
    return {
      incoming: await fetchMedia(
        ctx,
        mediaURL(source.url),
        signal,
        maxBytes,
        stallMs,
      ),
    }
  const guard = stallGuard(signal, stallMs)
  try {
    let opened
    try {
      opened = await media.open(
        {
          url: source.url,
          ...(media.public ? {} : mediaAccount(ctx, source)),
        },
        guard.signal,
      )
    } catch (error) {
      throw platformMediaError(guard.explain(error))
    }
    if (maxBytes > 0 && opened.size !== undefined && opened.size > maxBytes)
      throw new OversizeError(opened.size)
    try {
      const incoming = await ctx.blobs.receive(watched(opened.body, guard), {
        signal: guard.signal,
        ...(maxBytes > 0 ? { maxBytes } : {}),
      })
      return { incoming, ...(opened.mime ? { stated: opened.mime } : {}) }
    } catch (error) {
      if (error instanceof TooLargeError) throw new OversizeError()
      if (error instanceof DiskLowError) throw new SnoozeError(DISK_WAIT_MS)
      throw platformMediaError(guard.explain(error))
    }
  } finally {
    guard.done()
  }
}

/**
 * What a platform's failure to hand out a file means for the download: a
 * file that is gone, or an account that may not read it, will not change by
 * asking again; a rate limit says when to; an account busy with other
 * downloads is waited for; anything else is tried again, saying why.
 */
function platformMediaError(error: unknown): Error {
  if (error instanceof MediaError) return error
  if (!isProviderFailure(error))
    return new MediaError('媒体下载被中断', { cause: error })
  if (error.metadata.get(busyKey)[0] === '1')
    return new SnoozeError(BUSY_WAIT_MS)
  const seconds = retryAfter(error)
  if (seconds)
    return new RetryError(error.message, seconds * 1000, { cause: error })
  if (
    error.code === status.NOT_FOUND ||
    error.code === status.PERMISSION_DENIED ||
    error.code === status.INVALID_ARGUMENT ||
    error.code === status.FAILED_PRECONDITION
  )
    return new RefusedError(error.message)
  return new MediaError(error.message, { cause: error })
}

/**
 * Fetch a media file into the media store, not yet kept under its hash.
 * Errors say whether trying again could help: a server that is busy or down
 * may come back (and says when, with `Retry-After`); one that refuses the
 * request will not. With `maxBytes` (0 for none), a larger file is not
 * taken in (`OversizeError`): told by the size the server states, or else
 * by the bytes as they come.
 */
export async function fetchMedia(
  ctx: CaptureContext,
  url: URL,
  signal: AbortSignal,
  maxBytes = 0,
  stallMs = STALL_MS,
): Promise<Incoming> {
  const guard = stallGuard(signal, stallMs)
  try {
    return await fetchWatched(ctx, url, guard, maxBytes)
  } finally {
    guard.done()
  }
}

async function fetchWatched(
  ctx: CaptureContext,
  url: URL,
  guard: ReturnType<typeof stallGuard>,
  maxBytes: number,
): Promise<Incoming> {
  const { signal } = guard
  const body = await openBody(ctx.fetch ?? fetch, url, guard, maxBytes)
  try {
    return await ctx.blobs.receive(watched(body, guard), {
      signal,
      ...(maxBytes > 0 ? { maxBytes } : {}),
    })
  } catch (error) {
    if (error instanceof TooLargeError) throw new OversizeError()
    if (error instanceof DiskLowError) throw new SnoozeError(DISK_WAIT_MS)
    const explained = guard.explain(error)
    if (explained !== error) throw explained
    throw new MediaError('媒体下载被中断', { cause: error })
  }
}

/**
 * Ask a media server for a file: its body once it answers with one, after
 * the status is told apart (busy or down, refused) and a stated size past
 * `maxBytes` (0 for none) is turned down without reading it.
 */
async function openBody(
  fetcher: typeof fetch,
  url: URL,
  guard: ReturnType<typeof stallGuard>,
  maxBytes: number,
): Promise<Readable> {
  let response: Response
  try {
    response = await fetcher(url, { signal: guard.signal })
  } catch (error) {
    const explained = guard.explain(error)
    if (explained !== error) throw explained
    throw new MediaError(`媒体请求失败：${(error as Error).message}`, {
      cause: error,
    })
  }
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel()
    const after = retryAfterMs(response.headers.get('retry-after'))
    const code = `HTTP ${response.status}`
    if (after > 0)
      throw new RetryError(`媒体服务器暂时不可用（${code}）`, after)
    throw new MediaError(`媒体服务器暂时不可用（${code}）`)
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    // The status says which: a file the server no longer has (X's CDN
    // answers 404 for media taken down) or a request it will not serve.
    const code = `HTTP ${response.status}`
    throw new RefusedError(
      response.status === 404 || response.status === 410
        ? `媒体服务器上没有这个文件（${code}）`
        : `媒体服务器拒绝了请求（${code}）`,
    )
  }
  const stated = Number(response.headers.get('content-length') ?? NaN)
  if (maxBytes > 0 && Number.isSafeInteger(stated) && stated > maxBytes) {
    await response.body.cancel()
    throw new OversizeError(stated)
  }
  // Node's web stream: the web build, which reaches this file through the
  // bot's types, has the DOM's.
  return Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>)
}

/**
 * A media file's bytes straight from its server, as they come, stored
 * nowhere (a link preview's media, passed on to Telegram). The same
 * errors as a download's; more than `maxBytes` (0 for none) ends it with
 * an `OversizeError`, and so does nothing received for `stallMs`.
 */
export async function* streamMedia(
  value: string,
  options: {
    signal: AbortSignal
    maxBytes?: number
    fetch?: typeof fetch
    stallMs?: number
  },
): AsyncGenerator<Uint8Array> {
  const maxBytes = options.maxBytes ?? 0
  const guard = stallGuard(options.signal, options.stallMs ?? STALL_MS)
  try {
    const body = await openBody(
      options.fetch ?? fetch,
      mediaURL(value),
      guard,
      maxBytes,
    )
    let received = 0
    try {
      for await (const chunk of watched(body, guard)) {
        received += chunk.length
        if (maxBytes > 0 && received > maxBytes) throw new OversizeError()
        yield chunk
      }
    } catch (error) {
      if (error instanceof OversizeError) throw error
      const explained = guard.explain(error)
      if (explained !== error) throw explained
      throw new MediaError('媒体下载被中断', { cause: error })
    }
  } finally {
    guard.done()
  }
}
