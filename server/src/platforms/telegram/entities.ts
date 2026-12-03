import { Buffer } from 'node:buffer'
import {
  Entity,
  FetchResponse,
  RelatedTarget,
  ResolveResponse,
  Resource,
  Visibility,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'
import { MAX_CHOICES, readPoll, votesKey, type ParsedPoll } from './poll.ts'
import { channelLink, postId, postLink, usernamePattern } from './resolve.ts'
import type { TL } from './api.ts'

export const version = '0.1.0'

const nonnegative = { type: 'integer', minimum: 0 }
const text = { type: 'string' }
export const entityTypes = Object.entries({
  'telegram.post': {
    type: 'object',
    required: ['text'],
    properties: {
      text,
      // Formatting of `text`, offsets in UTF-16 code units as Telegram
      // counts them (and JavaScript strings index).
      entities: { type: 'array' },
      published_at: { type: 'string', format: 'date-time' },
      edited_at: { type: 'string', format: 'date-time' },
      views: nonnegative,
      forwards: nonnegative,
      replies: nonnegative,
      reactions: { type: 'array' },
      // The custom emoji its text and reactions use, by document id, in the
      // order of the post's `emoji` resources.
      custom_emoji: { type: 'array', items: { type: 'string' } },
      // What each content media item is, in the order of the post's
      // content resources.
      media: { type: 'array' },
      // The ids of an album's messages, the post's own first.
      message_ids: { type: 'array', items: { type: 'integer' } },
      forwarded_from: { type: 'object' },
      reply_to: { type: 'object' },
      link_preview: { type: 'object' },
      author_signature: text,
      // The poll's question and choices; its votes are flat counts beside
      // the others, by the choice's position (`poll.ts`).
      poll: { type: 'object' },
      ...Object.fromEntries(
        Array.from({ length: MAX_CHOICES }, (_, i) => [
          votesKey(i + 1),
          nonnegative,
        ]),
      ),
      poll_voters: nonnegative,
      poll_final: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'telegram.profile': {
    type: 'object',
    required: ['username', 'name', 'metadata'],
    properties: {
      // Empty for a private channel, which has none.
      username: text,
      name: text,
      avatar_url: text,
      metadata: { type: 'object' },
    },
    additionalProperties: false,
  },
}).map(([name, schema]) => ({
  name,
  jsonSchema: Buffer.from(
    JSON.stringify({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...schema,
    }),
  ),
  // Views, forwards, comments and reactions are observations, not content:
  // the core keeps them with each capture and leaves them out of versions.
  metricPaths:
    name === 'telegram.post'
      ? [
          '/views',
          '/forwards',
          '/replies',
          '/reactions',
          ...Array.from(
            { length: MAX_CHOICES },
            (_, i) => `/${votesKey(i + 1)}`,
          ),
          '/poll_voters',
          '/poll_final',
        ]
      : ['/metadata/followers'],
  volatilePaths: [],
  keptPaths: [],
}))

/** A channel's media address: the message that holds a file, and which. */
export function mediaURL(
  channel: Channel,
  message: number,
  file: string,
  thumb?: string,
): string {
  const url = new URL(postLink(channel.id, message))
  url.searchParams.set('file', file)
  if (thumb) url.searchParams.set('thumb', thumb)
  if (channel.username) url.searchParams.set('via', channel.username)
  return url.href
}

/**
 * A custom emoji's address. Any account reads it by its document id; the
 * post that used it says which channel it belongs with.
 */
export function emojiURL(
  channel: Channel,
  message: number,
  emoji: string,
  thumb?: string,
): string {
  const url = new URL(postLink(channel.id, message))
  url.searchParams.set('emoji', emoji)
  if (thumb) url.searchParams.set('thumb', thumb)
  return url.href
}

/** A channel photo's address: which photo, where, and at what size. */
export function photoURL(channel: Channel, big: boolean): string | undefined {
  const photo = channel.photo
  if (!photo) return
  const url = new URL(channelLink(channel.id))
  url.searchParams.set('photo', photo.id)
  url.searchParams.set('dc', String(photo.dc))
  if (!big) url.searchParams.set('size', 'small')
  if (channel.username) url.searchParams.set('via', channel.username)
  return url.href
}

export function timestamp(seconds: unknown): string {
  return typeof seconds === 'number' && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : ''
}
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

/** What the capture needs of a `Channel`, read once. */
export interface Channel {
  id: string
  accessHash: string
  title: string
  /** Lower case as Telegram matches it; '' for a private channel. */
  username: string
  /** Its photo, where it has one. */
  photo?: { id: string; dc: number }
  verified: boolean
  scam: boolean
  fake: boolean
  /** A broadcast channel, which is all v1 captures; not a group. */
  broadcast: boolean
  createdAt: string
}

/** A chat's or user's username: several may be held, one is `active`. */
export function usernameOf(peer: TL | undefined): string {
  return (
    string(peer?.username) ??
    (Array.isArray(peer?.usernames)
      ? string(peer.usernames.find((u: TL) => u?.active)?.username)
      : undefined) ??
    ''
  ).toLowerCase()
}

/** Read a `Channel` as returned in a response's `chats`. */
export function readChannel(chat: TL | undefined): Channel | undefined {
  if (chat?.className !== 'Channel') return
  const id = string(chat.id)
  const accessHash = string(chat.accessHash)
  if (!id || !accessHash) return
  const username = usernameOf(chat)
  const photo =
    chat.photo?.className === 'ChatPhoto' &&
    string(chat.photo.photoId) &&
    Number.isInteger(chat.photo.dcId)
      ? { id: chat.photo.photoId as string, dc: chat.photo.dcId as number }
      : undefined
  return {
    id,
    accessHash,
    title: typeof chat.title === 'string' ? chat.title : '',
    username,
    ...(photo ? { photo } : {}),
    verified: chat.verified === true,
    scam: chat.scam === true,
    fake: chat.fake === true,
    broadcast: chat.broadcast === true && chat.megagroup !== true,
    createdAt: timestamp(chat.date),
  }
}

/** What a `ChannelFull` adds to its `Channel`. */
export interface ChannelInfo {
  about?: string
  subscribers?: number
  pinned?: number
}

export function readFull(full: TL | undefined): ChannelInfo {
  if (full?.className !== 'ChannelFull') return {}
  const about = typeof full.about === 'string' ? full.about : undefined
  const subscribers = count(full.participantsCount)
  const pinned = count(full.pinnedMsgId)
  return {
    ...(about === undefined ? {} : { about }),
    ...(subscribers === undefined ? {} : { subscribers }),
    ...(pinned ? { pinned } : {}),
  }
}

/** The channel's public address, or its address by id when private. */
export const channelURL = (channel: Channel) =>
  channel.username
    ? `https://t.me/${channel.username}`
    : channelLink(channel.id)

const visibilityOf = (channel: Channel) =>
  channel.username
    ? Visibility.VISIBILITY_PUBLIC
    : Visibility.VISIBILITY_PRIVATE

/**
 * Add the channel's profile entity to a result. With `info` it is the
 * whole profile (description, subscribers); without, what a `Channel`
 * object alone says.
 */
export function attachProfile(
  result: FetchResponse,
  channel: Channel,
  info: ChannelInfo | undefined,
  key: string,
  contextOnly: boolean,
): Entity {
  const metadata: Record<string, unknown> = {
    // No username: only its members can read it.
    protected: !channel.username,
    verified: channel.verified,
    url: channelURL(channel),
  }
  if (info?.about !== undefined) metadata.description = info.about
  if (info?.subscribers !== undefined) metadata.followers = info.subscribers
  if (channel.scam) metadata.scam = true
  if (channel.fake) metadata.fake = true
  if (channel.createdAt) metadata.created_at = channel.createdAt
  const data: Record<string, unknown> = {
    username: channel.username,
    name: channel.title,
    metadata,
  }
  const entity = Entity.fromPartial({
    key,
    type: 'telegram.profile',
    externalId: channel.id,
    contextOnly,
  })
  const avatar = photoURL(channel, true)
  if (avatar) {
    data.avatar_url = avatar
    entity.resourceIndices.push(result.resources.length)
    result.resources.push(
      Resource.fromPartial({
        url: avatar,
        kind: 'image',
        purpose: 'avatar',
        immutableKey: `telegram:photo:${channel.photo!.id}`,
        thumbnailUrl: photoURL(channel, false),
      }),
    )
  }
  entity.dataJson = Buffer.from(JSON.stringify(data))
  result.graph!.entities.push(entity)
  return entity
}

/** An @username in plain text, as the web links one (`platforms.ts`). */
const MENTION = /(?<![\w@./])@([a-z]\w{3,31})\b/gi

/** The usernames a text's own `MessageEntityMention`s name. */
function mentionedIn(text: string, entities: unknown): string[] {
  return (Array.isArray(entities) ? entities : []).flatMap((raw: TL) => {
    const offset = count(raw?.offset)
    const size = count(raw?.length)
    if (
      raw?.className !== 'MessageEntityMention' ||
      offset === undefined ||
      !size
    )
      return []
    const name = text.slice(offset, offset + size).replace(/^@/, '')
    return usernamePattern.test(name) ? [name] : []
  })
}

/**
 * Record the accounts a text mentions by username, so the web links each
 * to its saved profile here (`linkHandles`, by who goes by the name now,
 * on Telegram only) or else to t.me: a context-only `telegram.profile`
 * known by its handle (`handle:<username>`), and a `mentions` relation.
 * They are not captured: finding a username is among the calls Telegram
 * limits most, and many mentioned are people, not channels.
 */
function attachMentions(
  result: FetchResponse,
  source: string,
  usernames: readonly string[],
  own: string,
) {
  const graph = result.graph!
  const seen = new Set([own])
  for (const name of usernames) {
    const lower = name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    const key = `mention_${seen.size - 1}`
    graph.entities.push(
      Entity.fromPartial({
        key,
        type: 'telegram.profile',
        externalId: `handle:${lower}`,
        contextOnly: true,
        dataJson: Buffer.from(
          JSON.stringify({ username: lower, name, metadata: {} }),
        ),
      }),
    )
    graph.relations.push({ source, target: key, type: 'mentions' })
  }
}

/** A channel as its own capture describes it. */
export function profileResult(
  channel: Channel,
  info: ChannelInfo,
  requested: string,
): FetchResponse {
  const result = FetchResponse.fromPartial({
    externalId: requested,
    adapterVersion: version,
    visibility: visibilityOf(channel),
    textKind: 'profile',
    text: info.about ?? '',
    authorName: channel.title,
    graph: { root: 'author' },
  })
  attachProfile(result, channel, info, 'author', false)
  // Its description has no entities: its @usernames are found as written.
  attachMentions(
    result,
    'author',
    [...(info.about ?? '').matchAll(MENTION)].map((match) => match[1]!),
    channel.username,
  )
  result.summary = `${channel.title}：${info.about || (channel.username ? `@${channel.username}` : '')}`
  result.canonicalTarget = ResolveResponse.fromPartial({
    url: channelURL(channel),
    platform: 'telegram',
    kind: 'profile',
    externalId: channel.id,
    refreshOnSubmit: true,
    collection: true,
  })
  return result
}

/** One formatted stretch of a post's text. */
export interface TextEntity {
  type: string
  offset: number
  length: number
  url?: string
  language?: string
  user_id?: string
  custom_emoji_id?: string
  collapsed?: true
}

// `MessageEntity*` class names, as the post data names them.
const ENTITY_TYPES: Record<string, string> = {
  MessageEntityBold: 'bold',
  MessageEntityItalic: 'italic',
  MessageEntityUnderline: 'underline',
  MessageEntityStrike: 'strike',
  MessageEntitySpoiler: 'spoiler',
  MessageEntityCode: 'code',
  MessageEntityPre: 'pre',
  MessageEntityBlockquote: 'blockquote',
  MessageEntityTextUrl: 'text_link',
  MessageEntityUrl: 'url',
  MessageEntityMention: 'mention',
  MessageEntityMentionName: 'mention_name',
  MessageEntityHashtag: 'hashtag',
  MessageEntityCashtag: 'cashtag',
  MessageEntityBotCommand: 'bot_command',
  MessageEntityEmail: 'email',
  MessageEntityPhone: 'phone',
  MessageEntityBankCard: 'bank_card',
  MessageEntityCustomEmoji: 'custom_emoji',
}

function readEntities(message: TL, shift: number, length: number) {
  const entities: TextEntity[] = []
  for (const raw of Array.isArray(message.entities) ? message.entities : []) {
    const type = ENTITY_TYPES[raw?.className]
    const offset = count(raw?.offset)
    const size = count(raw?.length)
    if (!type || offset === undefined || !size || offset + size > length)
      continue
    const entity: TextEntity = { type, offset: offset + shift, length: size }
    if (type === 'text_link' && string(raw.url)) entity.url = raw.url
    if (type === 'pre' && string(raw.language)) entity.language = raw.language
    if (type === 'mention_name' && string(raw.userId))
      entity.user_id = raw.userId
    if (type === 'custom_emoji' && string(raw.documentId))
      entity.custom_emoji_id = raw.documentId
    if (type === 'blockquote' && raw.collapsed === true) entity.collapsed = true
    entities.push(entity)
  }
  return entities
}

/** What one content media item of a post is. */
export interface MediaInfo {
  type:
    | 'photo'
    | 'video'
    | 'gif'
    | 'round'
    | 'audio'
    | 'voice'
    | 'sticker'
    | 'document'
  file_name?: string
  mime?: string
  /** Bytes. */
  size?: number
  /** Seconds. */
  duration?: number
  title?: string
  performer?: string
  spoiler?: true
}

interface Sized {
  type: string
  w: number
  h: number
  bytes: number
}

/** The downloadable sizes of a photo or of a document's thumbnails. */
function sizes(list: unknown): Sized[] {
  const out: Sized[] = []
  for (const size of Array.isArray(list) ? list : []) {
    if (
      (size?.className !== 'PhotoSize' &&
        size?.className !== 'PhotoSizeProgressive') ||
      !string(size.type) ||
      !count(size.w) ||
      !count(size.h)
    )
      continue
    const bytes =
      size.className === 'PhotoSize'
        ? count(size.size)
        : Array.isArray(size.sizes)
          ? Math.max(0, ...size.sizes.filter((n: unknown) => count(n)))
          : 0
    out.push({ type: size.type, w: size.w, h: size.h, bytes: bytes ?? 0 })
  }
  return out.toSorted((a, b) => a.w * a.h - b.w * b.h)
}

/** A thumbnail is at least this wide, where the platform has one. */
const THUMBNAIL_WIDTH = 320
const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm'])

interface Media {
  resource: Resource
  info: MediaInfo
}

function photoMedia(
  channel: Channel,
  message: TL,
  media: TL,
): Media | undefined {
  const photo = media.photo
  const id = photo?.className === 'Photo' ? string(photo.id) : undefined
  const all = sizes(photo?.sizes)
  const largest = all.at(-1)
  if (!id || !largest) return
  // The smallest size wide enough, when it is not the photo itself.
  const thumb = all.find(
    (size) => size.w >= THUMBNAIL_WIDTH && size !== largest,
  )
  return {
    resource: Resource.fromPartial({
      url: mediaURL(channel, message.id, id),
      kind: 'image',
      immutableKey: `telegram:photo:${id}`,
      width: largest.w,
      height: largest.h,
      ...(thumb
        ? { thumbnailUrl: mediaURL(channel, message.id, id, thumb.type) }
        : {}),
    }),
    info: {
      type: 'photo',
      ...(largest.bytes ? { size: largest.bytes } : {}),
      ...(media.spoiler === true ? { spoiler: true as const } : {}),
    },
  }
}

function documentMedia(
  channel: Channel,
  message: TL,
  media: TL,
): Media | undefined {
  const document = media.document
  const id =
    document?.className === 'Document' ? string(document.id) : undefined
  if (!id) return
  const attributes: TL[] = Array.isArray(document.attributes)
    ? document.attributes
    : []
  const attribute = (name: string) =>
    attributes.find((a) => a?.className === `DocumentAttribute${name}`)
  const video = attribute('Video')
  const audio = attribute('Audio')
  const mime = string(document.mimeType) ?? 'application/octet-stream'
  const type: MediaInfo['type'] = attribute('Sticker')
    ? 'sticker'
    : attribute('Animated')
      ? 'gif'
      : video
        ? video.roundMessage === true
          ? 'round'
          : 'video'
        : audio
          ? audio.voice === true
            ? 'voice'
            : 'audio'
          : 'document'
  // What the web shows as an image or plays as a video; anything else,
  // and a video in a container browsers do not play, is a file.
  const kind = IMAGE_TYPES.has(mime)
    ? 'image'
    : VIDEO_TYPES.has(mime) && (video || type === 'gif')
      ? 'video'
      : 'file'
  const shape = video ?? attribute('ImageSize')
  const thumb = sizes(document.thumbs).at(-1)
  const size = Number(document.size)
  const duration = Number(video?.duration ?? audio?.duration)
  const fileName = string(attribute('Filename')?.fileName)
  return {
    resource: Resource.fromPartial({
      url: mediaURL(channel, message.id, id),
      kind,
      immutableKey: `telegram:document:${id}`,
      width: count(shape?.w) ?? 0,
      height: count(shape?.h) ?? 0,
      ...(thumb
        ? { thumbnailUrl: mediaURL(channel, message.id, id, thumb.type) }
        : {}),
      ...(fileName ? { fileName } : {}),
    }),
    info: {
      type,
      ...(fileName ? { file_name: fileName } : {}),
      mime,
      ...(Number.isSafeInteger(size) && size >= 0 ? { size } : {}),
      ...(Number.isFinite(duration) && duration >= 0 ? { duration } : {}),
      ...(string(audio?.title) ? { title: audio!.title } : {}),
      ...(string(audio?.performer) ? { performer: audio!.performer } : {}),
      ...(media.spoiler === true ? { spoiler: true as const } : {}),
    },
  }
}

// Message content the capture does not keep, as the warning names it.
const UNSUPPORTED: Record<string, string> = {
  MessageMediaGeo: '位置',
  MessageMediaGeoLive: '实时位置',
  MessageMediaVenue: '地点',
  MessageMediaContact: '联系人',
  MessageMediaGame: '游戏',
  MessageMediaInvoice: '账单',
  MessageMediaDice: '骰子',
  MessageMediaStory: '故事',
  MessageMediaGiveaway: '抽奖',
  MessageMediaGiveawayResults: '抽奖结果',
  MessageMediaPaidMedia: '付费媒体',
  MessageMediaToDo: '清单',
}

function linkPreview(media: TL): Record<string, string> | undefined {
  const page = media.webpage
  const url = page?.className === 'WebPage' ? string(page.url) : undefined
  if (!url) return
  return {
    url,
    ...(string(page.siteName) ? { site_name: page.siteName } : {}),
    ...(string(page.title) ? { title: page.title } : {}),
    ...(string(page.description) ? { description: page.description } : {}),
  }
}

/** The chats and users a response names its peers by. */
export interface Peers {
  chats: TL[]
  users: TL[]
}

const peerId = (peer: TL | undefined) =>
  string(peer?.channelId) ?? string(peer?.userId) ?? string(peer?.chatId)

/**
 * Where a forwarded post came from, as far as its header says. A header
 * has no text of its own (a comment on a forward is a message of its own),
 * so a forward is a repost, never a quote. Only a channel's post names a
 * post to point at (`original`): a user's message, a group's, or one whose
 * sender hides it leaves a name alone.
 */
function forwardedFrom(header: TL | undefined, peers: Peers, channel: Channel) {
  if (header?.className !== 'MessageFwdHeader') return
  const from: Record<string, unknown> = {}
  let original: Original | undefined
  const id = peerId(header.fromId)
  if (header.fromId?.className === 'PeerChannel' && id) {
    const chat = peers.chats.find((c) => c?.id === id)
    const username = usernameOf(chat)
    from.channel_id = id
    if (string(chat?.title)) from.name = chat!.title
    if (username) from.username = username
    const post = count(header.channelPost)
    if (post) {
      from.post_id = post
      from.url = username
        ? `https://t.me/${username}/${post}`
        : postLink(id, post)
      if (chat?.megagroup !== true)
        original = {
          id: postId(id, post),
          channel: id,
          username,
          name: string(chat?.title) ?? '',
          readable: readableBy(chat, id, post, channel),
        }
    }
  } else if (header.fromId?.className === 'PeerUser' && id) {
    const user = peers.users.find((u) => u?.id === id)
    const name = [user?.firstName, user?.lastName].filter(string).join(' ')
    from.user_id = id
    if (name) from.name = name
    if (usernameOf(user)) from.username = usernameOf(user)
  }
  // An account that hides its forwards leaves only a name.
  if (!from.name && string(header.fromName)) from.name = header.fromName
  if (string(header.postAuthor)) from.signature = header.postAuthor
  const date = timestamp(header.date)
  if (date) from.date = date
  return Object.keys(from).length ? { data: from, original } : undefined
}

/** The channel post a forward reposts. */
interface Original {
  id: string
  channel: string
  username: string
  name: string
  /** Its address for a capture, when an account can read it. */
  readable?: string
}

/**
 * Where an account reads the post a forward came from: a public channel by
 * its username (any account can), the forwarding channel itself, or a
 * private one only when this account is in it (its `chats` entry is whole
 * and not left); otherwise nothing, and the post stays a reference.
 */
function readableBy(
  chat: TL | undefined,
  id: string,
  post: number,
  channel: Channel,
): string | undefined {
  if (id === channel.id)
    return channel.username
      ? `https://t.me/${channel.username}/${post}`
      : postLink(id, post)
  const username = usernameOf(chat)
  if (username) return `https://t.me/${username}/${post}`
  if (chat?.className === 'Channel' && chat.left !== true && chat.min !== true)
    return postLink(id, post)
}

/**
 * The post a forward reposts, kept by reference as X keeps a reposted
 * post: its content is its own capture's, submitted as related when an
 * account can read it. Its author is the channel it was posted in.
 */
function referOriginal(
  result: FetchResponse,
  original: Original,
  author: Entity,
) {
  const graph = result.graph!
  graph.entities.push(
    Entity.fromPartial({
      key: 'original',
      type: 'telegram.post',
      externalId: original.id,
      contextOnly: true,
      dataJson: Buffer.from(JSON.stringify({ text: '' })),
    }),
  )
  graph.relations.push({
    source: 'post',
    target: 'original',
    type: 'reposted',
  })
  let by = author.key
  if (original.channel !== author.externalId) {
    by = 'original_author'
    graph.entities.push(
      Entity.fromPartial({
        key: by,
        type: 'telegram.profile',
        externalId: original.channel,
        contextOnly: true,
        dataJson: Buffer.from(
          JSON.stringify({
            username: original.username,
            name: original.name,
            metadata: {
              protected: !original.username,
              url: original.username
                ? `https://t.me/${original.username}`
                : channelLink(original.channel),
            },
          }),
        ),
      }),
    )
  }
  graph.relations.push({
    source: 'original',
    target: by,
    type: 'authored_by',
  })
  if (original.readable)
    result.relatedTargets.push(
      RelatedTarget.fromPartial({
        url: original.readable,
        // As a post replied to: each read is a limited call, and the
        // original seldom changes.
        refreshAfterSeconds: 3600,
      }),
    )
}

/** The post a post replies to: in this channel unless the header says. */
function replyTo(header: TL | undefined, channel: Channel) {
  if (header?.className !== 'MessageReplyHeader') return
  const message = count(header.replyToMsgId)
  if (!message) return
  const other = peerId(header.replyToPeerId)
  const id = other && other !== channel.id ? other : channel.id
  const quote = string(header.quoteText)
  return {
    id: postId(id, message),
    url: postLink(id, message),
    /** The channel's own post, whose author is the post's. */
    own: id === channel.id,
    data: {
      post_id: postId(id, message),
      url:
        id === channel.id && channel.username
          ? `https://t.me/${channel.username}/${message}`
          : postLink(id, message),
      ...(quote ? { quote } : {}),
    },
  }
}

/**
 * The post replied to, kept by reference as X keeps a quoted post: its
 * content is its own capture's, submitted as related. A post of the same
 * channel is the same author's.
 */
function referReply(
  result: FetchResponse,
  reply: NonNullable<ReturnType<typeof replyTo>>,
  author: string,
) {
  const graph = result.graph!
  graph.entities.push(
    Entity.fromPartial({
      key: 'replied',
      type: 'telegram.post',
      externalId: reply.id,
      contextOnly: true,
      dataJson: Buffer.from(JSON.stringify({ text: '' })),
    }),
  )
  graph.relations.push({ source: 'post', target: 'replied', type: 'replied' })
  if (reply.own)
    graph.relations.push({
      source: 'replied',
      target: author,
      type: 'authored_by',
    })
  result.relatedTargets.push(
    RelatedTarget.fromPartial({
      url: reply.url,
      // Each read is a call Telegram limits per account; a post replied to
      // seldom changes.
      refreshAfterSeconds: 3600,
    }),
  )
}

function reactions(message: TL) {
  const results = message.reactions?.results
  if (!Array.isArray(results)) return
  const out: Record<string, unknown>[] = []
  for (const result of results) {
    const number = count(result?.count)
    const reaction = result?.reaction
    if (number === undefined || !reaction) continue
    if (reaction.className === 'ReactionEmoji' && string(reaction.emoticon))
      out.push({ emoji: reaction.emoticon, count: number })
    else if (
      reaction.className === 'ReactionCustomEmoji' &&
      string(reaction.documentId)
    )
      out.push({ custom_emoji_id: reaction.documentId, count: number })
    else if (reaction.className === 'ReactionPaid')
      out.push({ paid: true, count: number })
  }
  return out
}

/**
 * The custom emoji a post's messages use, by document id, each once in the
 * order they come: in the text, then in the reactions.
 */
export function customEmojiIds(messages: readonly TL[]): string[] {
  const ids = new Set<string>()
  const sorted = messages.toSorted((a, b) => a.id - b.id)
  for (const message of sorted)
    for (const entity of Array.isArray(message.entities)
      ? message.entities
      : [])
      if (
        entity?.className === 'MessageEntityCustomEmoji' &&
        string(entity.documentId)
      )
        ids.add(entity.documentId)
  for (const result of sorted[0]?.reactions?.results ?? []) {
    const reaction = result?.reaction
    if (
      reaction?.className === 'ReactionCustomEmoji' &&
      string(reaction.documentId)
    )
      ids.add(reaction.documentId)
  }
  return [...ids]
}

/**
 * A custom emoji's document cut down to what its media needs, for a
 * listed post's prefetch: no file reference or thumbnail bytes.
 */
export function emojiForPrefetch(document: TL): TL {
  return {
    className: document.className,
    id: document.id,
    mimeType: document.mimeType,
    size: document.size,
    thumbs: (Array.isArray(document.thumbs) ? document.thumbs : [])
      .filter((t: TL) => t?.className === 'PhotoSize')
      .map(({ className, type, w, h, size }: TL) => ({
        className,
        type,
        w,
        h,
        size,
      })),
    attributes: (Array.isArray(document.attributes)
      ? document.attributes
      : []
    ).flatMap((a: TL): TL[] =>
      a?.className === 'DocumentAttributeCustomEmoji'
        ? [{ className: a.className, alt: a.alt }]
        : a?.className === 'DocumentAttributeImageSize' ||
            a?.className === 'DocumentAttributeVideo'
          ? [{ className: a.className, w: a.w, h: a.h }]
          : [],
    ),
  }
}

/**
 * A custom emoji as a resource of its post: a WebP is the image, a WebM
 * the video (its thumbnail the poster), an animated one (Lottie, `.tgs`)
 * the file the web plays, its thumbnail the still shown before and
 * instead of it.
 */
function emojiResource(
  channel: Channel,
  message: number,
  document: TL,
): Resource | undefined {
  const id = string(document?.id)
  if (document?.className !== 'Document' || !id) return
  const mime = string(document.mimeType) ?? ''
  const thumb = sizes(document.thumbs).at(-1)
  const alt =
    string(
      (Array.isArray(document.attributes) ? document.attributes : []).find(
        (a: TL) => a?.className === 'DocumentAttributeCustomEmoji',
      )?.alt,
    ) ?? ''
  const base = {
    purpose: 'emoji',
    altText: alt,
    width: thumb?.w ?? 0,
    height: thumb?.h ?? 0,
  }
  if (mime === 'image/webp')
    return Resource.fromPartial({
      ...base,
      url: emojiURL(channel, message, id),
      kind: 'image',
      immutableKey: `telegram:document:${id}`,
    })
  if (mime === 'video/webm')
    return Resource.fromPartial({
      ...base,
      url: emojiURL(channel, message, id),
      kind: 'video',
      immutableKey: `telegram:document:${id}`,
      ...(thumb
        ? { thumbnailUrl: emojiURL(channel, message, id, thumb.type) }
        : {}),
    })
  if (mime === 'application/x-tgsticker')
    return Resource.fromPartial({
      ...base,
      url: emojiURL(channel, message, id),
      kind: 'file',
      immutableKey: `telegram:document:${id}`,
      ...(thumb
        ? { thumbnailUrl: emojiURL(channel, message, id, thumb.type) }
        : {}),
    })
}

/** A message that is a post: not empty (deleted), not a service notice. */
export const isPost = (message: TL | undefined): message is TL =>
  message?.className === 'Message' && Number.isInteger(message.id)

/** When the post's content last changed: its last shown edit, or its date. */
export function editedAt(messages: readonly TL[]): string {
  const edits = messages
    .filter((m) => m.editHide !== true)
    .map((m) => count(m.editDate) ?? 0)
  return timestamp(Math.max(0, ...edits))
}

/** The kinds of media a post's messages hold, as a listing names them. */
export function mediaTypes(
  channel: Channel,
  messages: readonly TL[],
): string[] {
  const kinds = new Set<string>()
  // In the order the post shows them, however the listing came.
  for (const message of messages.toSorted((a, b) => a.id - b.id)) {
    const media = message.media
    const item =
      media?.className === 'MessageMediaPhoto'
        ? photoMedia(channel, message, media)
        : media?.className === 'MessageMediaDocument'
          ? documentMedia(channel, message, media)
          : undefined
    if (item) kinds.add(item.resource.kind)
  }
  return [...kinds]
}

/**
 * A post: one message, or the messages of an album (the same
 * `groupedId`) in id order, the lowest of which names it. `info` makes the
 * author the channel's whole profile.
 */
export function postResult(
  channel: Channel,
  info: ChannelInfo | undefined,
  album: readonly TL[],
  peers: Peers,
  requested: string,
  /** The documents of the custom emoji it uses, as far as they were read. */
  emoji: readonly TL[] = [],
): FetchResponse {
  const messages = album.toSorted((a, b) => a.id - b.id)
  const first = messages[0]
  if (!first) throw new ProviderError(status.UNAVAILABLE, 'Telegram 动态无效')
  const id = postId(channel.id, first.id)
  const result = FetchResponse.fromPartial({
    externalId: requested,
    adapterVersion: version,
    visibility: visibilityOf(channel),
    textKind: 'post_text',
    publishedAt: timestamp(first.date),
    authorName: channel.title,
    graph: {
      root: 'post',
      entities: [{ key: 'post', type: 'telegram.post', externalId: id }],
    },
  })
  // An album's caption is usually its first message's; any others follow.
  let body = ''
  const entities: TextEntity[] = []
  const media: MediaInfo[] = []
  const unsupported = new Set<string>()
  let preview: Record<string, string> | undefined
  let poll: ParsedPoll | undefined
  const root = result.graph!.entities[0]!
  for (const message of messages) {
    const caption = typeof message.message === 'string' ? message.message : ''
    if (caption) {
      if (body) body += '\n\n'
      entities.push(...readEntities(message, body.length, caption.length))
      body += caption
    }
    const attached = message.media
    if (!attached) continue
    const item =
      attached.className === 'MessageMediaPhoto'
        ? photoMedia(channel, message, attached)
        : attached.className === 'MessageMediaDocument'
          ? documentMedia(channel, message, attached)
          : undefined
    if (item) {
      root.resourceIndices.push(result.resources.length)
      result.resources.push(item.resource)
      media.push(item.info)
    } else if (attached.className === 'MessageMediaWebPage')
      preview ??= linkPreview(attached)
    else if (attached.className === 'MessageMediaPoll')
      poll ??= readPoll(attached)
    else if (attached.className !== 'MessageMediaEmpty')
      unsupported.add(UNSUPPORTED[attached.className] ?? '未知类型')
  }
  if (unsupported.size) {
    result.incomplete = true
    result.warnings.push(`不支持此类内容：${[...unsupported].join('、')}。`)
  }
  if (poll?.warnings.length) {
    result.incomplete = true
    result.warnings.push(...poll.warnings)
  }
  const data: Record<string, unknown> = { text: body }
  if (entities.length) data.entities = entities
  if (result.publishedAt) data.published_at = result.publishedAt
  const edited = editedAt(messages)
  if (edited) data.edited_at = edited
  // An album's counts are its first message's, as Telegram shows them.
  for (const [key, value] of [
    ['views', first.views],
    ['forwards', first.forwards],
    ['replies', first.replies?.replies],
  ] as const) {
    const n = count(value)
    if (n !== undefined) data[key] = n
  }
  const reacted = reactions(first)
  if (reacted) data.reactions = reacted
  if (media.length) data.media = media
  if (messages.length > 1) data.message_ids = messages.map((m) => m.id)
  const forwarded = forwardedFrom(first.fwdFrom, peers, channel)
  if (forwarded) data.forwarded_from = forwarded.data
  const reply = replyTo(first.replyTo, channel)
  if (reply) data.reply_to = reply.data
  if (preview) data.link_preview = preview
  if (poll?.poll) {
    data.poll = poll.poll
    Object.assign(data, poll.counts)
    if (poll.final !== undefined) data.poll_final = poll.final
  }
  if (string(first.postAuthor)) data.author_signature = first.postAuthor
  const documents = new Map(emoji.map((document) => [document?.id, document]))
  const shown: string[] = []
  for (const emojiId of customEmojiIds(messages)) {
    const resource = emojiResource(
      channel,
      first.id,
      documents.get(emojiId) ?? {},
    )
    if (!resource) continue
    root.resourceIndices.push(result.resources.length)
    result.resources.push(resource)
    shown.push(emojiId)
  }
  if (shown.length) data.custom_emoji = shown
  root.dataJson = Buffer.from(JSON.stringify(data))
  result.text = body

  const author = attachProfile(result, channel, info, 'author', true)
  result.graph!.relations.push({
    source: 'post',
    target: author.key,
    type: 'authored_by',
  })
  result.relatedTargets.push(
    RelatedTarget.fromPartial({
      url: channelLink(channel.id),
      refreshAfterSeconds: 3600,
    }),
  )
  if (reply && reply.id !== id) referReply(result, reply, author.key)
  if (forwarded?.original && forwarded.original.id !== id)
    referOriginal(result, forwarded.original, author)
  attachMentions(
    result,
    'post',
    messages.flatMap((message) =>
      mentionedIn(
        typeof message.message === 'string' ? message.message : '',
        message.entities,
      ),
    ),
    channel.username,
  )
  // A poll posted alone is said by its question.
  result.summary = [channel.title, body || poll?.poll?.question]
    .filter(Boolean)
    .join('：')
  result.canonicalTarget = ResolveResponse.fromPartial({
    url: channel.username
      ? `https://t.me/${channel.username}/${first.id}`
      : postLink(channel.id, first.id),
    platform: 'telegram',
    kind: 'post',
    externalId: id,
  })
  return result
}
