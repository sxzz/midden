import { setTimeout as sleep } from 'node:timers/promises'
import { GrammyError } from 'grammy'
import { ALBUM, evenly, type Media, type Representation } from './media.ts'
import {
  setStorageProblem,
  STORAGE_PROBLEM,
  storageChat,
} from './storage-chat.ts'
import { isUnusableChat } from './storage-check.ts'
import type { Database } from '#db/client.ts'
import type { AssetView } from '#library/views.ts'
import type { Logger } from '#log.ts'

/** Uploads at once; Telegram allows a chat about 20 messages a minute. */
const CONCURRENCY = 3
/** Attempts after Telegram said to wait (429) before giving up on one. */
const RETRIES = 3
/** A file Telegram refused is not tried again for this long. */
const REFUSED_FOR = 6 * 60 * 60_000
const REFUSED_KEPT = 1000

interface Item {
  asset: AssetView
  kind: 'photo' | 'video'
}

const keyOf = (asset: AssetView, kind: Representation) =>
  `${asset.sha256}:${kind}`

export interface StorageUploadsOptions {
  db: Database
  logger: Logger
  media: Media
  now?: () => number
}

/**
 * Uploads for inline results through the storage chat (`storage-chat.ts`),
 * so a sent result can be given media Telegram has no file id of yet. A
 * file being uploaded is never uploaded again at the same time: a second
 * result chosen with it waits for the same upload.
 */
export class StorageUploads {
  readonly #o: StorageUploadsOptions
  readonly #now: () => number
  readonly #inFlight = new Map<string, Promise<void>>()
  readonly #refused = new Map<string, number>()
  readonly #waiting: (() => void)[] = []
  readonly #abort = new AbortController()
  #running = 0
  #pausedUntil = 0

  constructor(options: StorageUploadsOptions) {
    this.#o = options
    this.#now = options.now ?? Date.now
  }

  /**
   * Upload what one rich message of these media lacks. Settles once that
   * is done or failed (logged), never rejecting; does nothing without a
   * usable storage chat.
   */
  async upload(assets: readonly AssetView[]): Promise<void> {
    const chat = storageChat(this.#o.db)
    if (!chat || chat.problem || this.#abort.signal.aborted) return
    const missing = this.#o.media.missing(assets)
    if (!missing?.length) return
    const waits = new Set<Promise<void>>()
    const fresh = new Map<string, Item>()
    for (const { asset, kind } of missing) {
      const key = keyOf(asset, kind)
      if ((this.#refused.get(key) ?? 0) > this.#now()) continue
      const running = this.#inFlight.get(key)
      if (running) waits.add(running)
      // `missing` never has documents: they are no rich message's media.
      else fresh.set(key, { asset, kind: kind as Item['kind'] })
    }
    for (const group of evenly([...fresh], ALBUM)) {
      const task = this.#send(
        chat.id,
        group.map(([, item]) => item),
      ).finally(() => {
        for (const [key] of group)
          if (this.#inFlight.get(key) === task) this.#inFlight.delete(key)
      })
      for (const [key] of group) this.#inFlight.set(key, task)
      waits.add(task)
    }
    await Promise.all(waits)
  }

  /** Stop waiting for Telegram; what is under way ends. */
  close(): void {
    this.#abort.abort()
    for (const wake of this.#waiting.splice(0)) wake()
  }

  /** Never rejects: a failure is logged, and remembered where it helps. */
  async #send(chatId: string, items: Item[]): Promise<void> {
    const { db, logger } = this.#o
    const started = this.#now()
    try {
      await this.#attempt(chatId, items)
      logger.debug(
        { count: items.length, ms: this.#now() - started },
        'telegram storage upload done',
      )
    } catch (error) {
      if (this.#abort.signal.aborted) return
      if (isUnusableChat(error)) {
        const rights =
          error instanceof GrammyError && NO_RIGHTS.test(error.description)
        setStorageProblem(
          db,
          chatId,
          rights ? STORAGE_PROBLEM.post : STORAGE_PROBLEM.gone,
        )
        logger.warn(
          failure(error),
          'telegram storage chat unusable; inline results go without new media',
        )
        return
      }
      // One file of an album refused: each by itself, to keep the rest.
      if (items.length > 1 && isRefusal(error)) {
        await Promise.all(items.map((item) => this.#send(chatId, [item])))
        return
      }
      if (isRefusal(error)) {
        this.#refuse(items)
        logger.warn(
          { ...failure(error), hash: items[0]!.asset.sha256 },
          'telegram refused a storage upload; not tried again for a while',
        )
        return
      }
      logger.warn(failure(error), 'telegram storage upload failed')
    }
  }

  async #attempt(chatId: string, items: Item[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      await this.#slot()
      try {
        await this.#o.media.store(chatId, items)
        return
      } catch (error) {
        const retryAfter =
          error instanceof GrammyError && error.error_code === 429
            ? (error.parameters.retry_after ?? 1)
            : undefined
        if (retryAfter === undefined || attempt >= RETRIES) throw error
        this.#pausedUntil = Math.max(
          this.#pausedUntil,
          this.#now() + retryAfter * 1000,
        )
      } finally {
        this.#release()
      }
    }
  }

  /** A turn to upload: one of a few at once, after any wait Telegram set. */
  async #slot(): Promise<void> {
    const { signal } = this.#abort
    while (this.#running >= CONCURRENCY && !signal.aborted)
      await new Promise<void>((resolve) => this.#waiting.push(resolve))
    this.#running++
    try {
      signal.throwIfAborted()
      const wait = this.#pausedUntil - this.#now()
      if (wait > 0) await sleep(wait, undefined, { signal, ref: false })
    } catch (error) {
      this.#release()
      throw error
    }
  }

  #release(): void {
    this.#running--
    this.#waiting.shift()?.()
  }

  #refuse(items: Item[]): void {
    const until = this.#now() + REFUSED_FOR
    for (const { asset, kind } of items)
      this.#refused.set(keyOf(asset, kind), until)
    if (this.#refused.size <= REFUSED_KEPT) return
    const now = this.#now()
    for (const [key, at] of this.#refused)
      if (at <= now) this.#refused.delete(key)
  }
}

/** Refusals that mean the bot is there, without the right to post. */
const NO_RIGHTS = /rights|admin_required|write_forbidden/i

const isRefusal = (error: unknown) =>
  error instanceof GrammyError && error.error_code === 400

/** A failure as the log keeps it: never the request, which has the file. */
function failure(error: unknown): Record<string, unknown> {
  return error instanceof GrammyError
    ? {
        method: error.method,
        error_code: error.error_code,
        description: error.description,
      }
    : { err: error }
}
