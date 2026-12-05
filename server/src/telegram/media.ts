import { and, eq } from 'drizzle-orm'
import { GrammyError, InputFile, type Api } from 'grammy'
import { telegramMedia } from '#db/schema.ts'
import type { BlobStore } from '#blob/store.ts'
import type { Database } from '#db/client.ts'
import type { AssetView } from '#library/views.ts'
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
}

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

/** The media a rich message carries, and how to learn their file ids. */
export interface RichMedia {
  blocks: InputRichBlock[]
  learn: (message: Message) => void
}

/** The file ids of a rich message's photos and videos, in order. */
function richFileIds(blocks: readonly RichBlock[]): string[] {
  return blocks.flatMap((block) => {
    if (block.type === 'photo')
      return block.photo
        .toSorted((a, b) => b.width * b.height - a.width * a.height)
        .slice(0, 1)
        .map((p) => p.file_id)
    if (block.type === 'video') return [block.video.file_id]
    if (block.type === 'collage' || block.type === 'slideshow')
      return richFileIds(block.blocks)
    return []
  })
}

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

export function representation(asset: AssetView): Representation {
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
  asset: Pick<AssetView, 'width' | 'height'>,
): { width: number; height: number } | undefined {
  const { width, height } = asset
  if (!width || !height || width > 65_535 || height > 65_535) return undefined
  return { width, height }
}

export class Media {
  readonly #s: MediaSender

  constructor(sender: MediaSender) {
    this.#s = sender
  }

  #cached(hash: string, kind: Representation): string | undefined {
    return this.#s.db
      .select({ fileId: telegramMedia.fileId })
      .from(telegramMedia)
      .where(
        and(
          eq(telegramMedia.botId, this.#s.botId),
          eq(telegramMedia.hash, hash),
          eq(telegramMedia.representation, kind),
        ),
      )
      .get()?.fileId
  }

  #remember(hash: string, kind: Representation, fileId: string): void {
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

  #forget(hash: string, kind: Representation, fileId: string): void {
    this.#s.db
      .delete(telegramMedia)
      .where(
        and(
          eq(telegramMedia.botId, this.#s.botId),
          eq(telegramMedia.hash, hash),
          eq(telegramMedia.representation, kind),
          eq(telegramMedia.fileId, fileId),
        ),
      )
      .run()
  }

  #file(asset: AssetView): InputFile {
    const blobs = this.#s.blobs
    const name = `${asset.sha256}${EXTENSIONS[asset.mime ?? ''] ?? '.jpg'}`
    return new InputFile(() => blobs.read(asset.sha256!), name)
  }

  /** One media message input, from the cache or as an upload. */
  #input(asset: AssetView, kind: Representation, useCache: boolean) {
    const cached = useCache ? this.#cached(asset.sha256!, kind) : undefined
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

  #learn(assets: AssetView[], kinds: Representation[], messages: Message[]) {
    if (messages.length !== assets.length) return
    for (const [i, message] of messages.entries()) {
      const fileId =
        message.video?.file_id ??
        message.document?.file_id ??
        message.photo?.toSorted(
          (a, b) => b.width * b.height - a.width * a.height,
        )[0]?.file_id
      if (fileId) this.#remember(assets[i]!.sha256!, kinds[i]!, fileId)
    }
  }

  async #sendOne(
    target: Target,
    asset: AssetView,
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
        this.#forget(asset.sha256!, kind, input.cached)
        return this.#sendOne(target, asset, kind, caption, false)
      }
      throw error
    }
  }

  /**
   * Photos and videos as the media of a rich message: one block, or
   * collages (`collages`). None when they don't fit one:
   * files, GIFs and WebM (sent as documents), more than `RICH_MEDIA`, or
   * too much to upload at once. With `uploaded`, only media Telegram
   * already has (an inline result can upload nothing).
   */
  richMedia(
    assets: readonly AssetView[],
    { uploaded = false } = {},
  ): RichMedia | undefined {
    if (assets.length === 0 || assets.length > RICH_MEDIA) return undefined
    const kinds = assets.map(representation)
    if (kinds.includes('document')) return undefined
    let upload = 0
    let uncached = false
    const blocks = assets.map((asset, i): InputRichBlock => {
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
    return {
      blocks:
        blocks.length === 1
          ? blocks
          : collages(blocks).map((group): InputRichBlock => ({
              type: 'collage',
              blocks: group,
            })),
      learn: (message) => {
        const ids = richFileIds(message.rich_message?.blocks ?? [])
        if (ids.length !== assets.length) return
        for (const [i, id] of ids.entries())
          this.#remember(assets[i]!.sha256!, kinds[i]!, id)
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
    assets: readonly AssetView[],
  ): { asset: AssetView; kind: Representation }[] | undefined {
    if (assets.length === 0 || assets.length > RICH_MEDIA) return undefined
    const kinds = assets.map(representation)
    if (kinds.includes('document')) return undefined
    const missing = assets
      .map((asset, i) => ({ asset, kind: kinds[i]! }))
      .filter(({ asset, kind }) => !this.#cached(asset.sha256!, kind))
    const size = missing.reduce((sum, { asset }) => sum + asset.size, 0)
    return size > RICH_UPLOAD ? undefined : missing
  }

  /** Drop these media's file ids, as Telegram refused one of them. */
  forget(assets: readonly AssetView[]): void {
    for (const asset of assets) {
      const kind = representation(asset)
      const cached = this.#cached(asset.sha256!, kind)
      if (cached) this.#forget(asset.sha256!, kind, cached)
    }
  }

  /**
   * Upload photos and videos to the storage chat, silently, only to learn
   * their file ids: one as itself, several as an album.
   */
  async store(
    chatId: string,
    items: readonly { asset: AssetView; kind: 'photo' | 'video' }[],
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
    asset: AssetView,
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
    asset: AssetView,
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
        this.#forget(asset.sha256!, kind, cached)
      }
    }
  }

  async #sendGroup(
    target: Target,
    assets: AssetView[],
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
          if (input.cached)
            this.#forget(assets[i]!.sha256!, kinds[i]!, input.cached)
        return this.#sendGroup(target, assets, kinds, false)
      }
      throw error
    }
  }

  /** Send an album; one Telegram refuses goes again as files. */
  async sendAlbum(target: Target, assets: AssetView[]): Promise<Message[]> {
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
