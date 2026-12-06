import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

// About 4x on API responses, at a few ms per megabyte.
const LEVEL = 3
const MAGIC = Buffer.from('MIDRAWP1')
const FOOTER = 16

/**
 * A pack is full at this many compressed bytes of entries: about a day of
 * bodies is a few such packs, and rewriting one is a single request.
 */
export const PACK_BYTES = 8 * 2 ** 20

/** A body here that is not what its hash says: storing cannot fix it. */
export class CorruptRawError extends Error {
  override name = 'CorruptRawError'
}

/** The bucket holds something other than what was stored. */
export class RawMismatchError extends Error {
  override name = 'RawMismatchError'
}

export const digest = (algorithm: string, bytes: Uint8Array) =>
  createHash(algorithm).update(bytes).digest('hex')

/**
 * Compress a body: one zstd frame, read on its own. The body must match its
 * hash, and the frame must give it back before it is stored anywhere.
 */
export function compressBody(body: Uint8Array, sha256: string): Buffer {
  if (digest('sha256', body) !== sha256)
    throw new CorruptRawError(`raw response ${sha256} does not match its hash`)
  const frame = zstdCompressSync(body, {
    params: { [constants.ZSTD_c_compressionLevel]: LEVEL },
  })
  if (!zstdDecompressSync(frame).equals(body))
    throw new CorruptRawError(`raw response ${sha256} does not compress back`)
  return frame
}

/** A body read back from the bucket, checked against its hash. */
export function decompressBody(frame: Uint8Array, sha256: string): Buffer {
  const body = zstdDecompressSync(frame)
  if (digest('sha256', body) !== sha256)
    throw new RawMismatchError(
      `raw response ${sha256} in the bucket does not match its hash`,
    )
  return body
}

/** Where a body is in a pack. */
export interface PackEntry {
  sha256: string
  offset: number
  /** Compressed. */
  length: number
  /** As fetched. */
  size: number
}

/**
 * Builds a pack: the entries' frames one after another, then their index
 * (JSON, compressed) and a footer with the index's offset and a magic
 * number, so a pack read alone says what it holds.
 */
export class PackBuilder {
  readonly #frames: Buffer[] = []
  readonly #entries: PackEntry[] = []
  #bytes = 0

  /** Compressed bytes of the entries so far. */
  get bytes(): number {
    return this.#bytes
  }

  get entries(): readonly PackEntry[] {
    return this.#entries
  }

  /** Add a compressed body; its entry. */
  add(sha256: string, frame: Buffer, size: number): PackEntry {
    const entry = { sha256, offset: this.#bytes, length: frame.length, size }
    this.#frames.push(frame)
    this.#entries.push(entry)
    this.#bytes += frame.length
    return entry
  }

  /** The pack's bytes, checked by reading them back as a reader would. */
  finish(): Buffer {
    const index = zstdCompressSync(JSON.stringify(this.#entries))
    const footer = Buffer.alloc(FOOTER)
    footer.writeBigUInt64LE(BigInt(this.#bytes))
    MAGIC.copy(footer, 8)
    const bytes = Buffer.concat([...this.#frames, index, footer])
    const read = packIndex(bytes)
    if (JSON.stringify(read) !== JSON.stringify(this.#entries))
      throw new Error('a raw pack does not read back as built')
    return bytes
  }
}

/** The entries of a pack, from its own index. */
export function packIndex(bytes: Uint8Array): PackEntry[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  if (buffer.length < FOOTER || !buffer.subarray(-8).equals(MAGIC))
    throw new RawMismatchError('not a raw pack')
  const at = Number(buffer.readBigUInt64LE(buffer.length - FOOTER))
  if (at > buffer.length - FOOTER)
    throw new RawMismatchError('a raw pack index out of range')
  return JSON.parse(
    zstdDecompressSync(buffer.subarray(at, buffer.length - FOOTER)).toString(),
  ) as PackEntry[]
}

/** An entry's frame within a pack's bytes. */
export function entryFrame(
  pack: Uint8Array,
  entry: { offset: number; length: number },
): Buffer {
  if (entry.offset + entry.length > pack.length)
    throw new RawMismatchError('a raw pack entry out of range')
  return Buffer.from(pack.buffer, pack.byteOffset + entry.offset, entry.length)
}
