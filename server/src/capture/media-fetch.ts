import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import { eq } from 'drizzle-orm'
import { TooLargeError } from '#blob/staging.ts'
import { connections } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { PermanentError, RetryError } from '#jobs/queue.ts'
import { isProviderFailure } from '#platforms/platform.ts'
import { status } from '#platforms/rpc.ts'
import { retryAfter } from './errors.ts'
import { selectedConnection } from './records.ts'
import { OversizeError } from './size-limit.ts'
import type { Incoming } from '#blob/store.ts'
import type { CaptureContext } from './context.ts'

// What a download of an original (`download.ts`) and of a thumbnail
// (`thumbnail.ts`) share: one request to the platform's media server, its
// body streamed into the media store (`BlobStore.receive`): straight into
// the bucket with R2, through a staging file into the directory without.

const SECONDS = /^\d+$/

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
    ready(selectedConnection(ctx.db, source.adapterId))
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
 * same errors either way, and the same `maxBytes`.
 */
export async function fetchSource(
  ctx: CaptureContext,
  source: MediaSource,
  signal: AbortSignal,
  maxBytes = 0,
): Promise<Fetched> {
  const media = ctx.platforms
    .all()
    .find((p) => p.description.adapterId === source.adapterId)?.media
  if (!media?.handles(source.url))
    return {
      incoming: await fetchMedia(ctx, mediaURL(source.url), signal, maxBytes),
    }
  let opened
  try {
    opened = await media.open(
      { url: source.url, ...mediaAccount(ctx, source) },
      signal,
    )
  } catch (error) {
    throw platformMediaError(error)
  }
  if (maxBytes > 0 && opened.size !== undefined && opened.size > maxBytes)
    throw new OversizeError(opened.size)
  try {
    const incoming = await ctx.blobs.receive(opened.body, {
      signal,
      ...(maxBytes > 0 ? { maxBytes } : {}),
    })
    return { incoming, ...(opened.mime ? { stated: opened.mime } : {}) }
  } catch (error) {
    if (error instanceof TooLargeError) throw new OversizeError()
    throw platformMediaError(error)
  }
}

/**
 * What a platform's failure to hand out a file means for the download: a
 * file that is gone, or an account that may not read it, will not change by
 * asking again; a rate limit says when to; anything else is tried again.
 */
function platformMediaError(error: unknown): Error {
  if (!isProviderFailure(error))
    return new Error('媒体下载被中断', { cause: error })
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
  return new Error(error.message, { cause: error })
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
): Promise<Incoming> {
  let response: Response
  try {
    response = await (ctx.fetch ?? fetch)(url, { signal })
  } catch (error) {
    throw new Error(`媒体请求失败：${(error as Error).message}`, {
      cause: error,
    })
  }
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel()
    const after = retryAfterMs(response.headers.get('retry-after'))
    if (after > 0) throw new RetryError('媒体服务器暂时不可用', after)
    throw new Error('媒体服务器暂时不可用')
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
  try {
    return await ctx.blobs.receive(Readable.fromWeb(response.body), {
      signal,
      ...(maxBytes > 0 ? { maxBytes } : {}),
    })
  } catch (error) {
    if (error instanceof TooLargeError) throw new OversizeError()
    throw new Error('媒体下载被中断', { cause: error })
  }
}
