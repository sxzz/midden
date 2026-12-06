import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { digestFile, digestStream, type Digest } from './digest.ts'
import { hexToBase64, type ObjectHead, type S3Bucket } from './s3.ts'
import {
  assertRoom,
  HEAD_BYTES,
  RESERVED_BYTES,
  TooLargeError,
} from './staging.ts'
import {
  IMMUTABLE,
  isNotFound,
  objectPath,
  type BlobStore,
  type ByteRange,
  type Incoming,
  type MediaUrlOptions,
} from './store.ts'
import type { FsBlobStore } from './fs-store.ts'
import type { Purge } from './purge.ts'
import type { Readable } from 'node:stream'

export interface BucketStoreOptions {
  /** Where media is written first, and thumbnails stay. */
  local: FsBlobStore
  bucket: S3Bucket
  /** Serves the bucket publicly: an object's URL is this plus its key. */
  publicUrl: string
  purge: Purge
  /** Tests make these small: a file above the first goes up in parts. */
  singlePutMax?: number
  partBytes?: number
  /** Free disk space a download leaves; tests raise it to be refused. */
  reservedBytes?: number
}

/** The local file no longer holds the bytes its key names. */
export class CorruptBlobError extends Error {
  override name = 'CorruptBlobError'
}

/** The bucket did not end up holding what was uploaded. */
export class UploadMismatchError extends Error {
  override name = 'UploadMismatchError'
}

const PLAIN_MD5 = /^[0-9a-f]{32}$/
/**
 * Up to this many bytes a download stays in memory; more goes to a file
 * while it arrives. The upload is one request either way, so this trades
 * memory (8 downloads at once: at most 64 MiB) against disk writes: 8 MiB
 * holds every image but a few and 70% of the videos, and a file above it is
 * worth a write to disk rather than a share of 8 buffers. 32 MiB would
 * keep 92% of the videos in memory for 256 MiB.
 */
export const SPILL_BYTES = 8 * 2 ** 20
/** The most one PutObject takes (R2 and S3: 5 GiB). */
export const SINGLE_PUT_MAX = 5 * 2 ** 30
/**
 * The parts of a file above that, each in memory in turn. At 128 MiB
 * R2's 10,000 parts reach 1.2 TB, and a 16 GiB file (the largest a capture
 * may name) takes 128 parts.
 */
export const LARGE_PART_BYTES = 128 * 2 ** 20
/** A file being written checks the disk's free space this often. */
const RECHECK_BYTES = 256 * 2 ** 20
const TRAILING_SLASHES = /\/+$/

/**
 * How an object already in the bucket was found to hold the right bytes:
 * its SHA-256 checksum, its ETag (the MD5 of an object stored in one part),
 * the MD5 rclone records in metadata for multipart uploads, or a download.
 * The size alone is not enough: once recorded, the local file goes.
 */
export type Verification = 'sha256' | 'etag' | 'rclone-md5' | 'download'

/**
 * What an object's checksums say about holding `digest`: the first that
 * matches, false when any contradicts it, undefined when it carries none.
 */
export function checksumVerdict(
  head: ObjectHead,
  digest: Digest,
): Verification | false | undefined {
  const verdicts: [Verification, boolean][] = []
  if (head.checksumSha256)
    verdicts.push([
      'sha256',
      head.checksumSha256 === hexToBase64(digest.sha256),
    ])
  // A multipart ETag ends in `-<parts>` and says nothing about the bytes.
  if (head.etag && PLAIN_MD5.test(head.etag))
    verdicts.push(['etag', head.etag === digest.md5])
  const rclone = head.metadata.md5chksum
  if (rclone) verdicts.push(['rclone-md5', rclone === hexToBase64(digest.md5)])
  if (verdicts.some(([, ok]) => !ok)) return false
  return verdicts[0]?.[0]
}

/**
 * What is wrong with a stored object, or undefined when it has the right
 * size and headers. The ETag is compared when it is a plain MD5, which it
 * is for an object stored in one part.
 */
export function storedProblem(
  head: ObjectHead | undefined,
  expected: { size: number; contentType: string; md5?: string },
): string | undefined {
  if (!head) return 'missing'
  if (head.size !== expected.size)
    return `size ${head.size}, expected ${expected.size}`
  if (
    expected.md5 &&
    head.etag &&
    PLAIN_MD5.test(head.etag) &&
    head.etag !== expected.md5
  )
    return 'ETag differs from the MD5'
  if (head.contentType !== expected.contentType)
    return `Content-Type ${head.contentType ?? 'missing'}`
  if (head.cacheControl !== IMMUTABLE)
    return `Cache-Control ${head.cacheControl ?? 'missing'}`
}

/**
 * Media in an S3 bucket (Cloudflare R2), served publicly from its own
 * domain, with a local directory in front: downloads land there first and
 * a job uploads them, then deletes the local original (see
 * `capture/upload.ts`); thumbnails only ever live there, and reads prefer
 * it. Only uploads confirmed in the bucket get its public URL; everything
 * else goes through this process's signed URLs.
 */
export class BucketBlobStore implements BlobStore {
  readonly local: FsBlobStore
  readonly bucket: S3Bucket
  readonly #publicUrl: string
  readonly #purge: Purge
  readonly #singlePutMax: number
  readonly #partBytes: number
  readonly #reserved: number

  constructor(options: BucketStoreOptions) {
    this.local = options.local
    this.bucket = options.bucket
    this.#publicUrl = options.publicUrl.replace(TRAILING_SLASHES, '')
    this.#purge = options.purge
    this.#singlePutMax = options.singlePutMax ?? SINGLE_PUT_MAX
    this.#partBytes = options.partBytes ?? LARGE_PART_BYTES
    this.#reserved = options.reservedBytes ?? RESERVED_BYTES
  }

  publicUrl(key: string): string {
    return `${this.#publicUrl}/${objectPath(key)}`
  }

  /**
   * Take bytes in, hashing them (SHA-256 and MD5) on the way, and put them
   * in the bucket under their hash with `keep`: in one signed PutObject,
   * checked by MD5 and SHA-256, so one Class A operation whatever the size.
   * Up to `SPILL_BYTES` they stay in memory (nearly all images, 70% of
   * videos); more is written to a file in the staging directory as it
   * arrives, and the file goes up when the download has ended and the hash
   * is known. A PUT that fails is sent again from the file, not downloaded
   * again. Past `SINGLE_PUT_MAX` the file goes up in parts of
   * `LARGE_PART_BYTES`, each read from it. An object already under the hash
   * that holds the same bytes is kept and nothing written: that is how the
   * same media downloaded twice is stored once. The file is deleted once
   * the upload is confirmed, or by `discard`.
   */
  async receive(
    body: AsyncIterable<Uint8Array>,
    options: { signal?: AbortSignal; maxBytes?: number } = {},
  ): Promise<Incoming> {
    const { signal } = options
    const sha256 = createHash('sha256')
    const md5 = createHash('md5')
    const head: Buffer[] = []
    let headBytes = 0
    let size = 0
    let pending: Buffer[] = []
    let spool: { path: string; handle: FileHandle } | undefined
    let written = 0
    let checkedAt = 0
    const staging = this.local.staging
    const reserved = this.#reserved
    const unlink = async () => {
      const current = spool
      spool = undefined
      if (!current) return
      await current.handle.close().catch(() => {})
      await rm(current.path, { force: true })
    }
    try {
      for await (const chunk of body) {
        signal?.throwIfAborted()
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (options.maxBytes !== undefined && size > options.maxBytes)
          throw new TooLargeError(`exceeds ${options.maxBytes} bytes`)
        sha256.update(bytes)
        md5.update(bytes)
        if (headBytes < HEAD_BYTES) {
          const part = bytes.subarray(0, HEAD_BYTES - headBytes)
          head.push(part)
          headBytes += part.length
        }
        if (!spool && size > SPILL_BYTES) {
          await mkdir(staging, { recursive: true })
          await assertRoom(staging, size, reserved)
          const file = join(staging, `${randomUUID()}.part`)
          spool = { path: file, handle: await open(file, 'wx') }
          checkedAt = size
          for (const held of pending) await spool.handle.write(held)
          written = size - bytes.length
          pending = []
        }
        if (spool) {
          // Other downloads fill the disk too: look again as this one grows.
          if (size - checkedAt >= RECHECK_BYTES) {
            await assertRoom(staging, RECHECK_BYTES, reserved)
            checkedAt = size
          }
          await spool.handle.write(bytes)
          written += bytes.length
        } else pending.push(bytes)
      }
      if (spool) {
        await spool.handle.sync()
        await spool.handle.close()
      }
    } catch (error) {
      await unlink().catch(() => {})
      throw error
    }
    const digest: Digest = {
      size,
      sha256: sha256.digest('hex'),
      md5: md5.digest('hex'),
    }
    const memory = spool ? undefined : Buffer.concat(pending)
    const file = spool?.path
    if (file && written !== size) {
      await unlink()
      throw new Error(`staged ${written} of ${size} bytes`)
    }
    const bucket = this.bucket
    const discard = async () => {
      // The handle is closed already: only the file is left.
      if (file) await rm(file, { force: true })
    }
    return {
      hash: digest.sha256,
      size,
      head: Buffer.concat(head),
      keep: async (contentType) => {
        const path = objectPath(digest.sha256)
        const found = await bucket.head(path)
        if (found && found.size === size && checksumVerdict(found, digest)) {
          await this.#keep(path, found, contentType)
        } else if (memory || (file && size <= this.#singlePutMax)) {
          await bucket.put(path, memory ?? file!, {
            size,
            contentType,
            cacheControl: IMMUTABLE,
            sha256: digest.sha256,
            md5: hexToBase64(digest.md5),
            signal,
          })
        } else {
          await this.#putParts(path, file!, size, contentType, digest, signal)
        }
        const stored = await bucket.head(path)
        const problem = storedProblem(stored, {
          size,
          contentType,
          // The ETag of a multipart object says nothing of the bytes.
          ...(size <= this.#singlePutMax ? { md5: digest.md5 } : {}),
        })
        if (problem)
          throw new UploadMismatchError(
            `${digest.sha256} reads back wrong: ${problem}`,
          )
        await discard()
        return { remote: true }
      },
      discard,
    }
  }

  /**
   * Upload a file larger than one PutObject takes as a multipart upload
   * straight to its hash key, each part read from the file (so only one
   * part is in memory) and checked by MD5 and SHA-256. The whole is
   * confirmed by its multipart ETag. The SHA-256 goes along as metadata,
   * for checks of the object later, as that ETag says nothing of the bytes.
   */
  async #putParts(
    path: string,
    file: string,
    size: number,
    contentType: string,
    digest: Digest,
    signal?: AbortSignal,
  ): Promise<void> {
    const bucket = this.bucket
    const id = await bucket.createMultipart(
      path,
      {
        contentType,
        cacheControl: IMMUTABLE,
        metadata: { sha256: digest.sha256 },
      },
      signal,
    )
    const handle = await open(file, 'r')
    try {
      const parts: { part: number; etag: string; md5: Buffer }[] = []
      for (let offset = 0; offset < size; offset += this.#partBytes) {
        signal?.throwIfAborted()
        const bytes = Buffer.allocUnsafe(
          Math.min(this.#partBytes, size - offset),
        )
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset)
        if (bytesRead !== bytes.length)
          throw new CorruptBlobError(`${file} is shorter than its download`)
        const partMd5 = createHash('md5').update(bytes).digest()
        const etag = await bucket.uploadPart(
          path,
          id,
          parts.length + 1,
          bytes,
          {
            md5: partMd5.toString('base64'),
            sha256: createHash('sha256').update(bytes).digest('hex'),
            signal,
          },
        )
        parts.push({ part: parts.length + 1, etag, md5: partMd5 })
      }
      await bucket.completeMultipart(path, id, parts, signal)
      const expected = `${createHash('md5')
        .update(Buffer.concat(parts.map((p) => p.md5)))
        .digest('hex')}-${parts.length}`
      const found = await bucket.head(path)
      if (found?.size !== size || found.etag !== expected)
        throw new UploadMismatchError(
          `${digest.sha256} reads back wrong: size ${found?.size}, ETag ${found?.etag}`,
        )
    } catch (error) {
      await bucket.abortMultipart(path, id).catch(() => {})
      throw error
    } finally {
      await handle.close()
    }
  }

  async stat(key: string): Promise<number | undefined> {
    return (
      (await this.local.stat(key)) ??
      (await this.bucket.head(objectPath(key)))?.size
    )
  }

  async read(key: string, range?: ByteRange): Promise<Readable> {
    try {
      return await this.local.read(key, range)
    } catch (error) {
      if (!isNotFound(error)) throw error
      return this.bucket.get(objectPath(key), range)
    }
  }

  deleteLocal(key: string): Promise<void> {
    return this.local.delete(key)
  }

  /** Local copy, bucket object and the edge's cached copy. */
  async delete(key: string): Promise<void> {
    await this.local.delete(key)
    const path = objectPath(key)
    if (!(await this.bucket.head(path))) return
    // Purged before the object goes: when the purge fails, the object and
    // its garbage entry stay for the next attempt, which purges again. The
    // other way round, a failed purge would leave nothing to retry by.
    await this.#purge(this.publicUrl(key))
    await this.bucket.delete(path)
  }

  url(key: string, options: MediaUrlOptions): string {
    // A download needs Content-Disposition, which the bucket cannot vary
    // per request: it streams through this process.
    if (options.remote && !options.filename) return this.publicUrl(key)
    return this.local.url(key, options)
  }

  /**
   * Copy the local object to the bucket and confirm it arrived intact. An
   * object already there under the key whose checksum matches the local
   * file (copied with rclone, or left by an earlier attempt) is kept, its
   * headers set right on the server if they are not, instead of sending
   * the bytes again. Without a local file, an object there that hashes to
   * the key is kept the same way; otherwise the missing file rejects.
   */
  async upload(
    key: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<'uploaded' | 'present'> {
    const file = this.local.path(key)
    const path = objectPath(key)
    let digest: Digest
    try {
      digest = await digestFile(file)
    } catch (error) {
      if (!isNotFound(error)) throw error
      const found = await this.bucket.head(path)
      if (!found) throw error
      const remote = await digestStream(await this.bucket.get(path))
      if (remote.sha256 !== key) throw error
      await this.#keep(path, found, contentType)
      this.#confirm(key, await this.bucket.head(path), remote, contentType)
      return 'present'
    }
    if (digest.sha256 !== key)
      throw new CorruptBlobError(`local file of ${key} does not match its hash`)
    const found = await this.bucket.head(path)
    if (found && found.size === digest.size && checksumVerdict(found, digest)) {
      await this.#keep(path, found, contentType)
      this.#confirm(key, await this.bucket.head(path), digest, contentType)
      return 'present'
    }
    await this.bucket.put(path, file, {
      size: digest.size,
      contentType,
      cacheControl: IMMUTABLE,
      sha256: key,
      md5: hexToBase64(digest.md5),
      signal,
    })
    this.#confirm(key, await this.bucket.head(path), digest, contentType)
    return 'uploaded'
  }

  /** Set an object's headers right on the server, when they are not. */
  async #keep(
    path: string,
    found: ObjectHead,
    contentType: string,
  ): Promise<void> {
    if (found.contentType === contentType && found.cacheControl === IMMUTABLE)
      return
    await this.bucket.replaceHeaders(path, {
      contentType,
      cacheControl: IMMUTABLE,
      metadata: found.metadata,
    })
  }

  #confirm(
    key: string,
    head: ObjectHead | undefined,
    digest: Digest,
    contentType: string,
  ): void {
    const problem = storedProblem(head, {
      size: digest.size,
      contentType,
      md5: digest.md5,
    })
    if (problem)
      throw new UploadMismatchError(
        `uploaded ${key} reads back wrong: ${problem}`,
      )
  }
}
