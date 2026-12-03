import { collectionHref } from './share'
import type { Asset, Collection, Entity } from './api'

// What a Telegram post has that the shared post card does not show by
// itself: where it was forwarded from, what it replies to, its link
// preview, its reactions, and the files attached to it.

const text = (value: unknown) =>
  typeof value === 'string' && value ? value : undefined
const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
const WEB = /^https?:\/\//i
const https = (value: unknown) => {
  const url = text(value)
  return url && WEB.test(url) && URL.canParse(url) ? url : undefined
}

/** The Telegram post a collection is of, if it is one. */
export function telegramPost(collection: Collection): Entity | undefined {
  const root = collection.graph?.entities.find(
    (entity) => entity.key === collection.graph?.root,
  )
  return root?.type === 'telegram.post' ? root : undefined
}

export interface PostOrigin {
  /**
   * Who it was forwarded from, as far as the post says, and the post it
   * forwards: saved here, else on Telegram. A user's message, a group's or
   * a hidden sender's has a name alone.
   */
  forwarded?: { name: string; href?: string }
  /**
   * The post it replies to, when no card shows it (a capture from before
   * replies were kept by reference): its link and the text it quotes.
   */
  reply?: { href: string; quote?: string }
  /** The text it quotes of the post it replies to, shown in a card. */
  quote?: string
}

/** Whether the collection's post shows the post it replies to as a card. */
export function hasReplyCard(collection: Collection): boolean {
  const graph = collection.graph
  return !!graph?.relations.some(
    (relation) => relation.source === graph.root && relation.type === 'replied',
  )
}

/**
 * The collection of the post a forward reposts (its `reposted` relation),
 * when that post is saved here.
 */
export function savedOriginal(collection: Collection): string | undefined {
  const graph = collection.graph
  const relation = graph?.relations.find(
    (item) => item.source === graph.root && item.type === 'reposted',
  )
  const id = graph?.entities.find(
    (entity) => entity.key === relation?.target,
  )?.saved_collection_id
  return id ? collectionHref(id) : undefined
}

/**
 * Where a post came from: forwarded (from the post saved at `original`,
 * when it is), or in reply to another, which `card` says is shown as a
 * card of its own.
 */
export function postOrigin(
  post: Entity,
  card = false,
  original?: string,
): PostOrigin {
  const origin: PostOrigin = {}
  const from = record(post.data.forwarded_from)
  if (from) {
    const username = text(from.username)
    const name = text(from.name) ?? (username ? `@${username}` : undefined)
    // Only a channel's post has an address of its own.
    const href = original ?? https(from.url)
    if (name) origin.forwarded = { name, ...(href ? { href } : {}) }
  }
  const reply = record(post.data.reply_to)
  const href = https(reply?.url)
  const quote = text(reply?.quote)
  if (card) {
    if (quote) origin.quote = quote
  } else if (href) origin.reply = { href, ...(quote ? { quote } : {}) }
  return origin
}

export interface LinkPreview {
  url: string
  site?: string
  title?: string
  description?: string
}

export function linkPreview(post: Entity): LinkPreview | undefined {
  const preview = record(post.data.link_preview)
  const url = https(preview?.url)
  if (!url || !preview) return
  return {
    url,
    site: text(preview.site_name),
    title: text(preview.title),
    description: text(preview.description),
  }
}

export interface Reaction {
  /**
   * The emoji, or a star for a paid one; a custom emoji its saved image
   * (`emoji`), or a dot while it is not saved.
   */
  label: string
  count: number
  emoji?: CustomEmoji
}

/**
 * A pictograph drawn as text by default, with nothing after it that asks
 * for either style or tones or joins it: ❤, ☺, ✔ (not ©, ® or ™, which stay
 * text).
 */
const TEXT_PICTOGRAPH =
  /(?![©®™])(?=\P{Emoji_Presentation})(\p{Extended_Pictographic})(?![\u{FE0E}\u{FE0F}\u{200D}\p{Emoji_Modifier}])/gu

/**
 * A reaction's emoji as Telegram draws it, always as an emoji: Telegram
 * sends some without the variation selector (❤), which fonts draw as
 * text, so it is asked for (❤️).
 */
export const asEmoji = (text: string) =>
  text.replaceAll(TEXT_PICTOGRAPH, '$1\u{FE0F}')

/** A post's reactions, the most given first. */
export function reactions(post: Entity): Reaction[] {
  const list = post.data.reactions
  if (!Array.isArray(list)) return []
  const saved = customEmoji(post)
  return list
    .flatMap((item) => {
      const reaction = record(item)
      const count = reaction?.count
      if (typeof count !== 'number' || count <= 0) return []
      const emoji = saved.get(text(reaction?.custom_emoji_id) ?? '')
      const label = asEmoji(
        text(reaction?.emoji) ?? (reaction?.paid ? '⭐' : emoji?.alt || '•'),
      )
      return [{ label, count, ...(emoji ? { emoji } : {}) }]
    })
    .toSorted((a, b) => b.count - a.count)
}

/** A list row's few reactions: the most given, and how many kinds more. */
export function topReactions(list: readonly Reaction[], most = 3) {
  return { shown: list.slice(0, most), more: Math.max(0, list.length - most) }
}

/** A document that is neither image nor video: listed, not shown. */
export const isFile = (asset: Asset) => asset.kind === 'file'

/**
 * The assets a gallery shows: every one that is not a file, nor media the
 * platform no longer serves, which is only counted (`UnavailableMedia`).
 */
export const galleryAssets = (assets: readonly Asset[] = []) =>
  assets.filter((asset) => !isFile(asset) && asset.state !== 'unavailable')

/** What the post says of one of its files. */
export interface FileInfo {
  type?: string
  name?: string
  mime?: string
  size?: number
  duration?: number
  title?: string
  performer?: string
}

/**
 * The files of a collection with what its post says of each: the post's
 * `media` lists its content media in the order of its assets.
 */
export function postFiles(
  collection: Collection,
): { asset: Asset; info: FileInfo }[] {
  const assets = collection.assets ?? []
  const media = telegramPost(collection)?.data.media
  const infos = Array.isArray(media) ? media : []
  return assets.flatMap((asset, index) => {
    if (!isFile(asset)) return []
    const info = record(infos[index]) ?? {}
    return [
      {
        asset,
        info: {
          type: text(info.type),
          name: asset.file_name ?? text(info.file_name),
          mime: asset.mime ?? text(info.mime),
          size:
            asset.size ||
            asset.source_size ||
            (typeof info.size === 'number' ? info.size : undefined),
          duration:
            typeof info.duration === 'number' ? info.duration : undefined,
          title: text(info.title),
          performer: text(info.performer),
        },
      },
    ]
  })
}

/** A length of sound or film as a clock reads it: 1:05, 1:02:03. */
export function clock(seconds: number) {
  const total = Math.max(0, Math.round(seconds))
  const s = String(total % 60).padStart(2, '0')
  const minutes = Math.floor(total / 60)
  return minutes < 60
    ? `${minutes}:${s}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${s}`
}

/** What kind of file it is, in a word. */
export function fileKind(info: FileInfo) {
  if (info.type === 'voice') return '语音'
  if (info.type === 'audio') return '音频'
  if (info.type === 'video' || info.type === 'round') return '视频'
  if (info.type === 'sticker') return '贴纸'
  return '文件'
}

/** A custom emoji as the text shows it: its saved image, video or Lottie. */
export interface CustomEmoji {
  url: string
  video: boolean
  /** An animated (Lottie, `.tgs`) one: `url` is the gzipped animation. */
  lottie?: true
  /** Its still, shown before an animation plays and instead of it. */
  poster?: string
  /** The emoji it stands for, said and shown while it loads. */
  alt: string
}

/**
 * The custom emoji of a post that are saved, by document id: the post's
 * `custom_emoji` names its `emoji` assets in order.
 */
export function customEmoji(entity?: Entity): Map<string, CustomEmoji> {
  const out = new Map<string, CustomEmoji>()
  const ids = entity?.data.custom_emoji
  if (!Array.isArray(ids)) return out
  const assets = (entity?.assets ?? [])
    .filter((asset) => asset.purpose === 'emoji')
    .toSorted((a, b) => a.position - b.position)
  ids.forEach((id, index) => {
    const asset = assets[index]
    if (typeof id !== 'string' || asset?.state !== 'ready' || !asset.url) return
    out.set(id, {
      url: asset.url,
      video: asset.kind === 'video',
      ...(asset.kind === 'file' ? { lottie: true as const } : {}),
      ...(asset.kind === 'file' && asset.thumbnail_url
        ? { poster: asset.thumbnail_url }
        : {}),
      alt: asset.alt_text ?? '',
    })
  })
  return out
}
