import { Buffer } from 'node:buffer'
import { isRateLimited, S3Bucket, type ObjectHead } from '#blob/s3.ts'
import { resolveR2Credentials } from '#cloudflare.ts'
import { newId } from '#db/id.ts'
import { decompressBody, digest, RawMismatchError } from './pack.ts'
import type { Config } from '#config.ts'
import type { Logger } from '#log.ts'

const KEY = /^[0-9a-f]{64}$/
const PLAIN_MD5 = /^[0-9a-f]{32}$/
const PACK_KEY = /^raw-packs\/[0-9a-f-]{36}\.pack$/
const PACK_TYPE = 'application/octet-stream'
/** Where packs are, alone in it. */
export const PACK_PREFIX = 'raw-packs/'

/**
 * Where a body was stored on its own, before packs: by the SHA-256 of its
 * bytes as received, compressed with zstd.
 */
export function rawKey(sha256: string): string {
  if (!KEY.test(sha256)) throw new Error(`Invalid raw response key: ${sha256}`)
  return `raw/${sha256}.zst`
}

/** A new pack's key: written once, so no two writes ever meet on it. */
export function packKey(): string {
  return `${PACK_PREFIX}${newId()}.pack`
}

function checkPackKey(key: string): string {
  if (!PACK_KEY.test(key)) throw new Error(`Invalid raw pack key: ${key}`)
  return key
}

/**
 * What is wrong with a stored object, or undefined when it holds exactly
 * the bytes sent: the size, the ETag (their MD5, as the object was stored
 * in one part) and the SHA-256 recorded in its metadata.
 */
export function storedProblem(
  head: ObjectHead | undefined,
  expected: { size: number; md5: string; sha256: string },
): string | undefined {
  if (!head) return 'missing'
  if (head.size !== expected.size)
    return `size ${head.size}, expected ${expected.size}`
  if (!head.etag || !PLAIN_MD5.test(head.etag) || head.etag !== expected.md5)
    return `ETag ${head.etag ?? 'missing'}, expected ${expected.md5}`
  if (head.metadata.sha256 !== expected.sha256)
    return `made from ${head.metadata.sha256 ?? 'unknown'}`
}

/**
 * The bucket is rate-limiting: its requests wait this long. Every request
 * of the store waits out one pause together (`RawStore.pausedFor`).
 */
export class RawRateLimitError extends Error {
  override name = 'RawRateLimitError'
  readonly afterMs: number
  /** This request met the limit; the others met the pause it began. */
  readonly started: boolean
  constructor(afterMs: number, started: boolean, options?: ErrorOptions) {
    super(`the raw bucket is rate-limited for ${afterMs} ms`, options)
    this.afterMs = afterMs
    this.started = started
  }
}

export interface RawStoreOptions {
  /**
   * The first pause after a rate limit without `Retry-After`; it doubles
   * while limits follow one another, up to five minutes.
   */
  pauseMs?: number
  now?: () => number
  /**
   * How long the oldest body waiting for a pack may wait before a pack is
   * written however small (an hour; the load test shortens it).
   */
  packAfterMs?: number
}

const FIRST_PAUSE = 5000
const LONGEST_PAUSE = 5 * 60_000
const PACK_AFTER = 60 * 60_000

/** An object under a prefix, as listed. */
export interface ListedObject {
  key: string
  size: number
  lastModified: Date
}

/**
 * Raw upstream responses in a private bucket: in packs under `raw-packs/`
 * (`pack.ts`), and, stored before packs, one object each under `raw/`.
 * Only the worker writes there; the bucket must never be the public media
 * bucket.
 *
 * When R2 rate-limits (429) past what the S3 client waits out, the store
 * pauses all its requests (the policy: when an API rate-limits, its tasks
 * wait until it recovers) and each call meanwhile rejects with
 * `RawRateLimitError` without a request.
 */
export class RawStore {
  readonly bucket: S3Bucket
  readonly packAfterMs: number
  readonly #pauseMs: number
  readonly #now: () => number
  #pausedUntil = 0
  /** Pauses in a row, without a request that went through between. */
  #pauses = 0

  constructor(bucket: S3Bucket, options: RawStoreOptions = {}) {
    this.bucket = bucket
    this.packAfterMs = options.packAfterMs ?? PACK_AFTER
    this.#pauseMs = options.pauseMs ?? FIRST_PAUSE
    this.#now = options.now ?? Date.now
  }

  /** How long requests still wait after a rate limit; 0 when they go. */
  pausedFor(): number {
    return Math.max(this.#pausedUntil - this.#now(), 0)
  }

  async #call<T>(request: () => Promise<T>): Promise<T> {
    const waiting = this.pausedFor()
    if (waiting) throw new RawRateLimitError(waiting, false)
    try {
      const result = await request()
      this.#pauses = 0
      return result
    } catch (error) {
      if (!isRateLimited(error)) throw error
      // Requests under way when another began the pause join it.
      const started = !this.pausedFor()
      const wait =
        error.retryAfterMs ??
        Math.min(this.#pauseMs * 2 ** this.#pauses, LONGEST_PAUSE)
      if (started) this.#pauses++
      this.#pausedUntil = Math.max(this.#pausedUntil, this.#now() + wait)
      throw new RawRateLimitError(this.pausedFor(), started, { cause: error })
    }
  }

  /**
   * Store a pack and confirm the bucket holds exactly the bytes sent: the
   * upload carries their MD5 and SHA-256, which the bucket checks, and a
   * HEAD then compares the size, the ETag (their MD5, as the object is one
   * part) and the hash in the metadata.
   */
  async putPack(
    key: string,
    bytes: Buffer,
    options: { entries: number; signal?: AbortSignal },
  ): Promise<void> {
    checkPackKey(key)
    const md5 = digest('md5', bytes)
    const sha256 = digest('sha256', bytes)
    await this.#call(() =>
      this.bucket.put(key, bytes, {
        size: bytes.length,
        contentType: PACK_TYPE,
        md5: Buffer.from(md5, 'hex').toString('base64'),
        sha256,
        metadata: { sha256, entries: String(options.entries) },
        signal: options.signal,
      }),
    )
    const problem = storedProblem(
      await this.#call(() => this.bucket.head(key)),
      { size: bytes.length, md5, sha256 },
    )
    if (problem)
      throw new RawMismatchError(`raw pack ${key} reads back wrong: ${problem}`)
  }

  /** One body from a pack, by its byte range, checked against its hash. */
  async getEntry(
    key: string,
    entry: { offset: number; length: number },
    sha256: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    checkPackKey(key)
    const frame = await this.#read(
      key,
      { start: entry.offset, end: entry.offset + entry.length - 1 },
      signal,
    )
    if (frame.length !== entry.length)
      throw new RawMismatchError(
        `raw pack ${key} gave ${frame.length} bytes at ${entry.offset}, expected ${entry.length}`,
      )
    return decompressBody(frame, sha256)
  }

  /** A whole pack, for a rewrite. */
  getPack(key: string, signal?: AbortSignal): Promise<Buffer> {
    return this.#read(checkPackKey(key), undefined, signal)
  }

  async #read(
    key: string,
    range: { start: number; end: number } | undefined,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    const stream = await this.#call(() => this.bucket.get(key, range, signal))
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks)
  }

  /** A body stored on its own (before packs), checked against its hash. */
  async get(sha256: string, signal?: AbortSignal): Promise<Buffer> {
    return decompressBody(
      await this.#read(rawKey(sha256), undefined, signal),
      sha256,
    )
  }

  /** Deleting a missing pack succeeds. */
  deletePack(key: string): Promise<void> {
    return this.#call(() => this.bucket.delete(checkPackKey(key)))
  }

  /** Every pack in the bucket, as listed (one request per thousand). */
  listPacks(): Promise<ListedObject[]> {
    return this.#call(() => this.bucket.list(PACK_PREFIX))
  }

  /** Deleting a missing object succeeds. */
  delete(sha256: string): Promise<void> {
    return this.#call(() => this.bucket.delete(rawKey(sha256)))
  }
}

/**
 * The raw response store, when a raw bucket is configured, with R2's keys
 * from the Cloudflare API token, verified now. Rejects with a configuration
 * error when that fails, as the media store does: the server must not start
 * without working credentials.
 */
export async function openRawStore(
  config: Pick<Config, 'raw' | 'cloudflare'>,
  logger: Logger,
): Promise<RawStore | undefined> {
  const raw = config.raw
  if (!raw) return undefined
  // loadConfig requires the token and account with the bucket.
  const credentials = await resolveR2Credentials(config.cloudflare!, logger)
  return new RawStore(
    new S3Bucket({
      endpoint: raw.endpoint,
      bucket: raw.bucket,
      ...credentials,
    }),
  )
}
