import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { stage } from './staging.ts'
import {
  assertBlobKey,
  objectPath,
  type BlobStore,
  type ByteRange,
  type Incoming,
  type MediaUrlOptions,
} from './store.ts'
import type { MediaSigner } from './signer.ts'
import type { Readable } from 'node:stream'

/**
 * Media in a local directory, served by this process through signed URLs.
 * Bytes come in through a staging directory beside it (`tmp`, so that
 * publishing is a rename on the same file system).
 */
export class FsBlobStore implements BlobStore {
  readonly #root: string
  readonly #signer: MediaSigner
  readonly #staging: string

  constructor(root: string, signer: MediaSigner, staging?: string) {
    this.#root = root
    this.#signer = signer
    this.#staging = staging ?? path.join(path.dirname(root), 'tmp')
  }

  /** Where downloads are written first. */
  get staging(): string {
    return this.#staging
  }

  /** The object's file, whether or not it exists. */
  path(key: string): string {
    return path.join(this.#root, objectPath(key))
  }

  async receive(
    body: AsyncIterable<Uint8Array>,
    options: { signal?: AbortSignal; maxBytes?: number } = {},
  ): Promise<Incoming> {
    const staged = await stage(this.#staging, body, options)
    return {
      hash: staged.hash,
      size: staged.size,
      head: staged.head,
      keep: async () => {
        await this.putFile(staged.hash, staged.path)
        return { remote: false }
      },
      discard: staged.discard,
    }
  }

  /** Store a file under `key`, moving it in. */
  async putFile(key: string, file: string): Promise<void> {
    const target = this.path(key)
    // Content-addressed: an existing object already holds these bytes.
    if ((await this.stat(key)) !== undefined) {
      await rm(file, { force: true })
      return
    }
    await mkdir(path.dirname(target), { recursive: true })
    try {
      await rename(file, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      // Staged on another filesystem: copy beside the target, then rename,
      // so a crash never leaves a partial object under the final name.
      const temporary = `${target}.${randomUUID()}.part`
      await copyFile(file, temporary)
      const handle = await open(temporary, 'r+')
      await handle.sync()
      await handle.close()
      await rename(temporary, target)
      await rm(file, { force: true })
    }
  }

  async stat(key: string): Promise<number | undefined> {
    try {
      return (await stat(this.path(key))).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  read(key: string, range?: ByteRange): Promise<Readable> {
    const stream = createReadStream(this.path(key), range)
    // Surface a missing file as a rejection instead of a stream error.
    return new Promise((resolve, reject) => {
      stream.once('open', () => resolve(stream))
      stream.once('error', reject)
    })
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true })
  }

  url(key: string, options: MediaUrlOptions): string {
    assertBlobKey(key)
    return this.#signer.sign({
      key,
      contentType: options.contentType,
      ...(options.filename ? { filename: options.filename } : {}),
    })
  }
}
