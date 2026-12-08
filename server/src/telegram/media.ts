import { createHash } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { GrammyError, InputFile, type Api } from 'grammy'
import { mediaURL, streamMedia } from '#capture/media-fetch.ts'
import { cachedBlob } from '#capture/media-reuse.ts'
import { OversizeError } from '#capture/size-limit.ts'
import { blobs as blobRows, telegramMedia } from '#db/schema.ts'
import type { BlobStore } from '#blob/store.ts'
import type { Database } from '#db/client.ts'
import type { AssetView } from '#library/views.ts'
import type { OpenedMedia } from '#platforms/platform.ts'
import type {
  InlineKeyboardMarkup,
  InputMedia,
  InputRichBlock,
  Message,
  MessageEntity,
  RichBlock,
} from 'grammy/types'

export type Representation = 'photo' | 'video' | 'document'

export interface MediaSender {
  api: Api
  db: Database
  blobs: BlobStore
  botId: string
  /** HTTP client for media streamed from platforms; tests swap it. */
  fetch?: typeof fetch
}

/**
 * A medium on a platform's server, not stored here (a link preview's):
 * streamed from there to Telegram as it is sent.
 */
export interface RemoteMedia {
  url: string
  /**
   * The rendition's reuse key (`capture/media-reuse.ts`), '' when it has
   * no immutable key: its file ids are kept under `m:<key>`.
   */
  reuseKey: string
  /**
   * Opens it where only its platform hands it out (`PlatformMedia`, read
   * without an account): `url` only names it then.
   */
  open?: (signal: AbortSignal) => Promise<OpenedMedia>
}

/**
 * A medium to send: a stored blob (`sha256`), as a saved collection's
 * assets are, or a platform's file (`remote`). An `AssetView` is one.
 */
export type Sendable = Pick<
  AssetView,
  'kind' | 'mime' | 'sensitive' | 'size' | 'width' | 'height' | 'sha256'
> & { remote?: RemoteMedia }

/** What one medium is at most: Telegram's limit for a bot's upload. */
export const MAX_UPLOAD = 50_000_000

export interface Target {
  chatId: string
  replyTo?: number
}

/** A medium's caption, and the keyboard under it. */
export interface Captioned {
  text?: string
  entities?: MessageEntity[]
  keyboard?: InlineKeyboardMarkup
}

const captionFields = (caption: Captioned) =>
  caption.text
    ? { caption: caption.text, caption_entities: caption.entities ?? [] }
    : {}

/**
 * A collage holds at most this many media. Telegram takes more, but its
 * clients show a collage of twenty badly and one of thirty not at all;
 * twelve still look right.
 */
export const COLLAGE = 12
/**
 * A rich message holds at most this many media, in three full collages;
 * a message of more grows too long to read past. More go as albums
 * instead (the parts, `parts.ts`).
 */
export const RICH_MEDIA = 3 * COLLAGE
/** What one rich message uploads at most, Telegram's limit for one file. */
const RICH_UPLOAD = 50_000_000
/** A remote medium streamed to Telegram is given up after this long. */
const STREAM_TIMEOUT = 5 * 60_000
/** How long a remote medium's server is given to state its size. */
const MEASURE_TIMEOUT = 10_000
/** Remote media found too large while streamed, remembered this many. */
const TOO_LARGE_KEPT = 1000

/** The media a rich message carries, and how to learn their file ids. */
export interface RichMedia {
  /** Those it opens with: one block, or collages. */
  blocks: InputRichBlock[]
  /** Those within its text, a block each, in order (`SectionBlock`). */
  inText: InputRichBlock[]
  learn: (message: Message) => void
}

/**
 * The file ids of a rich message's photos and videos, in order, those in
 * collages, details, quotes and lists among them.
 */
function richFileIds(blocks: readonly RichBlock[]): string[] {
  return blocks.flatMap((block) => {
    if (block.type === 'photo')
      return block.photo
        .toSorted((a, b) => b.width * b.height - a.width * a.height)
        .slice(0, 1)
        .map((p) => p.file_id)
    if (block.type === 'video') return [block.video.file_id]
    if (block.type === 'list')
      return block.items.flatMap((item) => richFileIds(item.blocks))
    if ('blocks' in block && Array.isArray(block.blocks))
      return richFileIds(block.blocks as RichBlock[])
    return []
  })
}

/** A rich message whose media are all left out: nothing to learn. */
const NO_MEDIA: RichMedia = { blocks: [], inText: [], learn: () => {} }

/** Items in as few groups of at most `max` as they need, as even as can be. */
export function evenly<T>(items: readonly T[], max: number): T[][] {
  const count = Math.ceil(items.length / max)
  const out: T[][] = []
  let at = 0
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((items.length - at) / (count - i))
    out.push(items.slice(at, at + size))
    at += size
  }
  return out
}

/**
 * Items in collages: with twelve at most, 12 in one, 13 as 7 and 6, 25 as
 * 9, 8 and 8 (never a collage of one left over).
 */
export const collages = <T>(items: readonly T[]): T[][] =>
  evenly(items, COLLAGE)

/** An album holds this many at most (Bot API). */
export const ALBUM = 10

const EXTENSIONS: Record<string, string> = {
  'video/webm': '.webm',
  'video/mp4': '.mp4',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
}

export function representation(
  asset: Pick<Sendable, 'kind' | 'mime'>,
): Representation {
  // A file that is neither image nor video goes as it is.
  if (asset.kind === 'file') return 'document'
  if (asset.mime === 'video/mp4') return 'video'
  // As a photo, Telegram would keep only a GIF's first frame.
  if (asset.mime === 'video/webm' || asset.mime === 'image/gif')
    return 'document'
  return 'photo'
}

const INVALID_FILE_ID = [
  'wrong file identifier',
  'wrong remote file identifier',
  'file_reference_expired',
  'file reference expired',
  'invalid file_id',
  'file_id not found',
]

export function isInvalidFileId(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    INVALID_FILE_ID.some((text) =>
      error.description.toLowerCase().includes(text),
    )
  )
}

const isBadRequest = (error: unknown) =>
  error instanceof GrammyError && error.error_code === 400

/**
 * A video's size for Telegram, which otherwise shows it square until it
 * plays: what the platform said of it (or its thumbnail's, in the same
 * proportions). Undefined when unknown or past Telegram's limits.
 */
export function videoSize(
  asset: Pick<Sendable, 'width' | 'height'>,
): { width: number; height: number } | undefined {
  const { width, height } = asset
  if (!width || !height || width > 65_535 || height > 65_535) return undefined
  return { width, height }
}

/** A platform's medium, at most `MAX_UPLOAD` (`OversizeError` past it). */
async function* opened(
  open: NonNullable<RemoteMedia['open']>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const { size, body } = await open(signal)
  if (size !== undefined && size > MAX_UPLOAD) throw new OversizeError(size)
  let total = 0
  for await (const chunk of body) {
    total += chunk.length
    if (total > MAX_UPLOAD) throw new OversizeError()
    yield chunk
  }
}

export class Media {
  readonly #s: MediaSender
  /** The sha256 of each remote medium streamed so far, once it ended. */
  readonly #streamed = new WeakMap<Sendable, string>()
  /** Addresses of remote media that grew past `MAX_UPLOAD` as streamed. */
  readonly #tooLarge = new Set<string>()

  constructor(sender: MediaSender) {
    this.#s = sender
  }

  /**
   * Where a medium's file ids are kept, in the order they are looked up: a
   * blob's hash; a remote medium's reuse key (`m:<key>`), then the hash of
   * a blob stored for the same rendition, so that what a capture uploaded
   * serves a preview. A remote medium with no immutable key has none.
   */
  #keys(asset: Sendable): string[] {
    if (asset.sha256) return [asset.sha256]
    const key = asset.remote?.reuseKey
    if (!key) return []
    const blobId = cachedBlob(this.#s.db, key)
    const stored = blobId
      ? this.#s.db
          .select({ hash: blobRows.hash })
          .from(blobRows)
          .where(eq(blobRows.id, blobId))
          .get()?.hash
      : undefined
    return [`m:${key}`, ...(stored ? [stored] : [])]
  }

  /** A key under which a medium is known, for telling media apart. */
  keyOf(asset: Sendable): string {
    return (
      asset.sha256 ??
      (asset.remote?.reuseKey
        ? `m:${asset.remote.reuseKey}`
        : `url:${asset.remote?.url}`)
    )
  }

  #cached(asset: Sendable, kind: Representation): string | undefined {
    const keys = this.#keys(asset)
    if (!keys.length) return undefined
    const rows = this.#s.db
      .select({ hash: telegramMedia.hash, fileId: telegramMedia.fileId })
      .from(telegramMedia)
      .where(
        and(
          eq(telegramMedia.botId, this.#s.botId),
          inArray(telegramMedia.hash, keys),
          eq(telegramMedia.representation, kind),
        ),
      )
      .all()
    for (const key of keys) {
      const row = rows.find((r) => r.hash === key)
      if (row) return row.fileId
    }
    return undefined
  }

  /**
   * Keep a file id: under a blob's hash; a remote medium's under its reuse
   * key and the hash of the bytes streamed, which a capture of the same
   * file looks up. None for a remote medium without an immutable key.
   */
  #remember(asset: Sendable, kind: Representation, fileId: string): void {
    const hashes = asset.sha256
      ? [asset.sha256]
      : asset.remote?.reuseKey
        ? [
            `m:${asset.remote.reuseKey}`,
            ...(this.#streamed.has(asset) ? [this.#streamed.get(asset)!] : []),
          ]
        : []
    for (const hash of hashes)
      this.#s.db
        .insert(telegramMedia)
        .values({ botId: this.#s.botId, hash, representation: kind, fileId })
        .onConflictDoUpdate({
          target: [
            telegramMedia.botId,
            telegramMedia.hash,
            telegramMedia.representation,
          ],
          set: { fileId },
        })
        .run()
  }

  #forget(asset: Sendable, kind: Representation, fileId: string): void {
    const keys = this.#keys(asset)
    if (!keys.length) return
    this.#s.db
      .delete(telegramMedia)
      .where(
        and(
          eq(telegramMedia.botId, this.#s.botId),
          inArray(telegramMedia.hash, keys),
          eq(telegramMedia.representation, kind),
          eq(telegramMedia.fileId, fileId),
        ),
      )
      .run()
  }

  #file(asset: Sendable): InputFile {
    const extension = EXTENSIONS[asset.mime ?? ''] ?? '.jpg'
    if (asset.sha256) {
      const blobs = this.#s.blobs
      const hash = asset.sha256
      return new InputFile(() => blobs.read(hash), `${hash}${extension}`)
    }
    const remote = asset.remote!
    // Supplied anew for each attempt, as grammY reads it once.
    return new InputFile(
      () => this.#stream(asset, remote),
      `${remote.reuseKey.slice(0, 16) || 'media'}${extension}`,
    )
  }

  /**
   * A remote medium's bytes from its server to Telegram, hashed on the
   * way; at most `MAX_UPLOAD`, more ends the upload (`OversizeError`).
   */
  async *#stream(
    asset: Sendable,
    remote: RemoteMedia,
  ): AsyncGenerator<Uint8Array> {
    const { url } = remote
    const hash = createHash('sha256')
    const signal = AbortSignal.timeout(STREAM_TIMEOUT)
    try {
      for await (const chunk of remote.open
        ? opened(remote.open, signal)
        : streamMedia(url, {
            signal,
            maxBytes: MAX_UPLOAD,
            fetch: this.#s.fetch,
          })) {
        hash.update(chunk)
        yield chunk
      }
    } catch (error) {
      // Its server never said: known now, for `measure` to leave it out.
      if (error instanceof OversizeError) {
        if (this.#tooLarge.size >= TOO_LARGE_KEPT) this.#tooLarge.clear()
        this.#tooLarge.add(url)
      }
      throw error
    }
    this.#streamed.set(asset, hash.digest('hex'))
  }

  /**
   * The sizes of remote media Telegram has no file id of, as their servers
   * (HEAD) or platforms (`open`) state them, so that one too large for Telegram is left out
   * before anything is sent. Unknown stays 0: its upload still stops past
   * the limit, and it is left out from then on.
   */
  async measure(assets: readonly Sendable[]): Promise<void> {
    await Promise.all(
      assets.map(async (asset) => {
        if (!asset.remote || asset.size) return
        if (this.#tooLarge.has(asset.remote.url)) {
          asset.size = MAX_UPLOAD + 1
          return
        }
        if (this.#cached(asset, representation(asset))) return
        try {
          // Its platform states the size on opening; nothing is read.
          if (asset.remote.open) {
            const { size } = await asset.remote.open(
              AbortSignal.timeout(MEASURE_TIMEOUT),
            )
            if (size && size > 0) asset.size = size
            return
          }
          const response = await (this.#s.fetch ?? fetch)(
            mediaURL(asset.remote.url),
            { method: 'HEAD', signal: AbortSignal.timeout(MEASURE_TIMEOUT) },
          )
          await response.body?.cancel()
          const length = Number(response.headers.get('content-length') ?? NaN)
          if (response.ok && Number.isSafeInteger(length) && length > 0)
            asset.size = length
        } catch {
          // Unknown: the upload tells.
        }
      }),
    )
  }

  /** Whether Telegram has a file id of the medium already. */
  known(asset: Sendable): boolean {
    return !!this.#cached(asset, representation(asset))
  }

  /** One media message input, from the cache or as an upload. */
  #input(asset: Sendable, kind: Representation, useCache: boolean) {
    const cached = useCache ? this.#cached(asset, kind) : undefined
    const media = cached ?? this.#file(asset)
    const spoiler = asset.sensitive && kind !== 'document'
    if (kind === 'video') {
      const size = cached ? undefined : videoSize(asset)
      return {
        type: 'video' as const,
        media,
        supports_streaming: true,
        ...size,
        ...(spoiler ? { has_spoiler: true } : {}),
        cached,
      }
    }
    return {
      type: kind,
      media,
      ...(spoiler ? { has_spoiler: true } : {}),
      cached,
    }
  }

  #learn(assets: Sendable[], kinds: Representation[], messages: Message[]) {
    if (messages.length !== assets.length) return
    for (const [i, message] of messages.entries()) {
      const fileId =
        message.video?.file_id ??
        message.document?.file_id ??
        message.photo?.toSorted(
          (a, b) => b.width * b.height - a.width * a.height,
        )[0]?.file_id
      if (fileId) this.#remember(assets[i]!, kinds[i]!, fileId)
    }
  }

  async #sendOne(
    target: Target,
    asset: Sendable,
    kind: Representation,
    caption: Captioned,
    useCache: boolean,
  ): Promise<Message> {
    const input = this.#input(asset, kind, useCache)
    const common = {
      ...captionFields(caption),
      reply_markup: caption.keyboard,
      ...(target.replyTo
        ? { reply_parameters: { message_id: target.replyTo } }
        : {}),
      ...('has_spoiler' in input ? { has_spoiler: true } : {}),
    }
    const api = this.#s.api
    try {
      const message =
        kind === 'video'
          ? await api.sendVideo(target.chatId, input.media, {
              ...common,
              supports_streaming: true,
              ...(input.type === 'video' && input.width
                ? { width: input.width, height: input.height }
                : {}),
            })
          : kind === 'photo'
            ? await api.sendPhoto(target.chatId, input.media, common)
            : await api.sendDocument(target.chatId, input.media, common)
      this.#learn([asset], [kind], [message])
      return message
    } catch (error) {
      if (input.cached && isInvalidFileId(error)) {
        this.#forget(asset, kind, input.cached)
        return this.#sendOne(target, asset, kind, caption, false)
      }
      throw error
    }
  }

  /**
   * Photos and videos as the media of a rich message: one block, or
   * collages (`collages`), and those shown within its text (`inText`, a
   * block each). None when they don't fit one: files, GIFs and WebM (sent
   * as documents), more than `RICH_MEDIA`, or too much to upload at once;
   * the media within the text are then left out, should the rest fit. With
   * `uploaded`, only media Telegram already has (an inline result can
   * upload nothing).
   */
  richMedia(
    assets: readonly Sendable[],
    options: { uploaded?: boolean; inText?: readonly Sendable[] } = {},
  ): RichMedia | undefined {
    const inText = options.inText ?? []
    if (assets.length + inText.length === 0) return undefined
    return (
      this.#richMedia(assets, inText, options.uploaded) ??
      (inText.length
        ? this.#richMedia(assets, [], options.uploaded)
        : undefined)
    )
  }

  #richMedia(
    assets: readonly Sendable[],
    inText: readonly Sendable[],
    uploaded = false,
  ): RichMedia | undefined {
    const all = [...assets, ...inText]
    // Only the text's, left out: a message of text alone.
    if (all.length === 0) return NO_MEDIA
    if (all.length > RICH_MEDIA) return undefined
    const kinds = all.map(representation)
    if (kinds.includes('document')) return undefined
    let upload = 0
    let uncached = false
    const blocks = all.map((asset, i): InputRichBlock => {
      const { cached: _, ...input } = this.#input(asset, kinds[i]!, true)
      if (typeof input.media !== 'string') {
        upload += asset.size
        uncached = true
      }
      return input.type === 'video'
        ? { type: 'video', video: input }
        : { type: 'photo', photo: { ...input, type: 'photo' } }
    })
    if (upload > RICH_UPLOAD || (uploaded && uncached)) return undefined
    const first = blocks.slice(0, assets.length)
    return {
      blocks:
        first.length <= 1
          ? first
          : collages(first).map((group): InputRichBlock => ({
              type: 'collage',
              blocks: group,
            })),
      inText: blocks.slice(assets.length),
      learn: (message) => {
        // In the order they were given: those it opens with, then the
        // text's, as the message has them.
        const ids = richFileIds(message.rich_message?.blocks ?? [])
        if (ids.length !== all.length) return
        for (const [i, id] of ids.entries())
          this.#remember(all[i]!, kinds[i]!, id)
      },
    }
  }

  /**
   * What a rich message of these media lacks: the photos and videos
   * Telegram has no file id of yet, with how each goes. Undefined when they
   * are no rich message's media at all, or too much to upload for one
   * (`richMedia`).
   */
  missing(
    assets: readonly Sendable[],
  ): { asset: Sendable; kind: Representation }[] | undefined {
    if (assets.length === 0 || assets.length > RICH_MEDIA) return undefined
    const kinds = assets.map(representation)
    if (kinds.includes('document')) return undefined
    const missing = assets
      .map((asset, i) => ({ asset, kind: kinds[i]! }))
      .filter(({ asset, kind }) => !this.#cached(asset, kind))
    const size = missing.reduce((sum, { asset }) => sum + asset.size, 0)
    return size > RICH_UPLOAD ? undefined : missing
  }

  /** Whether the remote medium grew past `MAX_UPLOAD` as it was streamed. */
  tooLarge(asset: Sendable): boolean {
    return !!asset.remote && this.#tooLarge.has(asset.remote.url)
  }

  /** Drop these media's file ids, as Telegram refused one of them. */
  forget(assets: readonly Sendable[]): void {
    for (const asset of assets) {
      const kind = representation(asset)
      const cached = this.#cached(asset, kind)
      if (cached) this.#forget(asset, kind, cached)
    }
  }

  /**
   * Upload photos and videos to the storage chat, silently, only to learn
   * their file ids: one as itself, several as an album.
   */
  async store(
    chatId: string,
    items: readonly { asset: Sendable; kind: 'photo' | 'video' }[],
  ): Promise<void> {
    const api = this.#s.api
    const silent = { disable_notification: true }
    const assets = items.map((i) => i.asset)
    const kinds = items.map((i) => i.kind)
    if (items.length === 1) {
      const [{ asset, kind }] = items as [(typeof items)[number]]
      const file = this.#file(asset)
      const size = kind === 'video' ? videoSize(asset) : undefined
      const message =
        kind === 'video'
          ? await api.sendVideo(chatId, file, {
              ...silent,
              supports_streaming: true,
              ...size,
            })
          : await api.sendPhoto(chatId, file, silent)
      this.#learn(assets, kinds, [message])
      return
    }
    const media = items.map(({ asset, kind }) => {
      const { cached: _, ...input } = this.#input(asset, kind, false)
      return input
    })
    const messages = await api.sendMediaGroup(
      chatId,
      media as Parameters<Api['sendMediaGroup']>[1],
      silent,
    )
    this.#learn(assets, kinds, messages)
  }

  /**
   * Send one media item, with a caption and keyboard if given; photos and
   * videos Telegram refuses go as files.
   */
  async sendItem(
    target: Target,
    asset: Sendable,
    caption: Captioned = {},
  ): Promise<Message> {
    const kind = representation(asset)
    try {
      return await this.#sendOne(target, asset, kind, caption, true)
    } catch (error) {
      if (kind !== 'document' && isBadRequest(error))
        return this.#sendOne(target, asset, 'document', caption, true)
      throw error
    }
  }

  /**
   * Turn a message the bot sent (a text or rich one) into this media item,
   * with a caption and keyboard if given; without a keyboard, the
   * message's goes. Telegram's refusal is the caller's to handle.
   */
  async editItem(
    chatId: string,
    messageId: number,
    asset: Sendable,
    caption: Captioned = {},
  ): Promise<void> {
    const kind = representation(asset)
    for (const useCache of [true, false]) {
      const { cached, ...input } = this.#input(asset, kind, useCache)
      try {
        const message = await this.#s.api.editMessageMedia(
          chatId,
          messageId,
          { ...input, ...captionFields(caption) } as InputMedia,
          { reply_markup: caption.keyboard ?? { inline_keyboard: [] } },
        )
        if (message !== true) this.#learn([asset], [kind], [message])
        return
      } catch (error) {
        if (!cached || !isInvalidFileId(error)) throw error
        this.#forget(asset, kind, cached)
      }
    }
  }

  async #sendGroup(
    target: Target,
    assets: Sendable[],
    kinds: Representation[],
    useCache: boolean,
  ): Promise<Message[]> {
    const inputs = assets.map((asset, i) =>
      this.#input(asset, kinds[i]!, useCache),
    )
    try {
      const messages = await this.#s.api.sendMediaGroup(
        target.chatId,
        inputs.map(({ cached: _, ...media }) => media) as Parameters<
          Api['sendMediaGroup']
        >[1],
        target.replyTo
          ? { reply_parameters: { message_id: target.replyTo } }
          : {},
      )
      this.#learn(assets, kinds, messages)
      return messages
    } catch (error) {
      if (useCache && inputs.some((i) => i.cached) && isInvalidFileId(error)) {
        for (const [i, input] of inputs.entries())
          if (input.cached) this.#forget(assets[i]!, kinds[i]!, input.cached)
        return this.#sendGroup(target, assets, kinds, false)
      }
      throw error
    }
  }

  /** Send an album; one Telegram refuses goes again as files. */
  async sendAlbum(target: Target, assets: Sendable[]): Promise<Message[]> {
    const webm = assets.some((a) => a.mime === 'video/webm')
    const kinds = assets.map((a) => (webm ? 'document' : representation(a)))
    try {
      return await this.#sendGroup(target, assets, kinds, true)
    } catch (error) {
      if (!webm && isBadRequest(error))
        return this.#sendGroup(
          target,
          assets,
          assets.map(() => 'document' as const),
          true,
        )
      throw error
    }
  }
}
