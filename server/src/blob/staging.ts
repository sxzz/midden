import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** How much of the start of a file is kept in memory as `head`. */
export const HEAD_BYTES = 64 * 1024

export interface StagedFile {
  path: string
  /** SHA-256, lowercase hex: the blob key. */
  hash: string
  size: number
  /** The first `HEAD_BYTES` (fewer for a smaller file). */
  head: Buffer
  discard: () => Promise<void>
}

export class TooLargeError extends Error {
  override name = 'TooLargeError'
}

/**
 * Write a stream to a temporary file while hashing it. The staging directory
 * sits beside the media directory, so the fs store can publish by rename.
 */
export async function stage(
  dir: string,
  body: Readable | AsyncIterable<Uint8Array>,
  options: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<StagedFile> {
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `${randomUUID()}.part`)
  const hash = createHash('sha256')
  const head: Buffer[] = []
  let headBytes = 0
  let size = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length
      if (options.maxBytes !== undefined && size > options.maxBytes) {
        callback(new TooLargeError(`exceeds ${options.maxBytes} bytes`))
        return
      }
      hash.update(chunk)
      if (headBytes < HEAD_BYTES) {
        const part = chunk.subarray(0, HEAD_BYTES - headBytes)
        head.push(Buffer.from(part))
        headBytes += part.length
      }
      callback(null, chunk)
    },
  })
  try {
    await pipeline(body, meter, createWriteStream(file, { flush: true }), {
      signal: options.signal,
    })
  } catch (error) {
    await rm(file, { force: true })
    throw error
  }
  return {
    path: file,
    hash: hash.digest('hex'),
    size,
    head: Buffer.concat(head),
    discard: () => rm(file, { force: true }),
  }
}

/** The disk holding the staging directory has too little room left. */
export class DiskLowError extends Error {
  override name = 'DiskLowError'
}

/**
 * Free space always left on the disk: files being downloaded stop short of
 * it (the database and its WAL need room too). With 8 downloads at once
 * and videos of about a GiB at most, this is ample on a 60 GB disk.
 */
export const RESERVED_BYTES = 5 * 2 ** 30

/** Rejects with `DiskLowError` unless `needed` more bytes fit with the reserve left. */
export async function assertRoom(
  dir: string,
  needed: number,
  reserved = RESERVED_BYTES,
): Promise<void> {
  const disk = await statfs(dir)
  const free = disk.bavail * disk.bsize
  if (free - needed < reserved)
    throw new DiskLowError(
      `${Math.round(free / 2 ** 20)} MiB free, ${Math.round(needed / 2 ** 20)} MiB needed`,
    )
}

/**
 * Delete staged files older than `maxAgeMs`: what a process that died
 * mid-download left behind. The age spares a download in progress.
 */
export async function sweepStaging(
  dir: string,
  maxAgeMs: number,
  now = Date.now(),
): Promise<number> {
  let removed = 0
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
  for (const name of names) {
    if (!name.endsWith('.part')) continue
    const file = path.join(dir, name)
    try {
      if (now - (await stat(file)).mtimeMs < maxAgeMs) continue
      await rm(file, { force: true })
      removed++
    } catch {
      // Gone meanwhile, or not ours to delete: the next sweep looks again.
    }
  }
  return removed
}
