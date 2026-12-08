import { Buffer } from 'node:buffer'
import { pastCutoff, recordPinnedPosts } from '../listing.ts'
import {
  busyKey,
  isProviderFailure,
  rateLimitedKey,
  type MediaRequest,
  type OpenedMedia,
} from '../platform.ts'
import {
  RelatedTarget,
  SourceResponse,
  Visibility,
  type CheckConnectionResponse,
  type FetchRequest,
  type FetchResponse,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { recovered, sourceLeftOut } from '../upstream.ts'
import { decodeCredential, type SessionCredential } from './credential.ts'
import {
  customEmojiIds,
  editedAt,
  emojiForPrefetch,
  isPost,
  mediaTypes,
  postResult,
  profileResult,
  readChannel,
  readFull,
  timestamp,
  type Channel,
  type ChannelInfo,
} from './entities.ts'
import { gone, NEEDS_ACCOUNT, ProviderError } from './errors.ts'
import {
  HANDLE,
  hosts,
  parseLink,
  postId,
  postLink,
  usernamePattern,
} from './resolve.ts'
import type {
  ChannelRef,
  MediaTarget,
  TelegramApi,
  TelegramConnector,
  TL,
} from './api.ts'
import type { PeerStore } from './peers.ts'

/** The most messages one history request returns. */
const HISTORY_LIMIT = 100
/** History requests one page of a capture may make. */
const MAX_REQUESTS = 6
/** An album holds at most this many messages, with consecutive ids. */
const ALBUM_MAX = 10
/** A channel's description and counts are read again after this long. */
const INFO_TTL = 10 * 60_000
/** `capture.prefetch/1` hands back at most 64 KiB. */
const MAX_PREFETCH = 60 << 10
const MAX_SOURCES = 12
const MAX_SOURCE_BYTES = 4 << 20
/**
 * A file this large is one Telegram's client downloads in its "large"
 * queue, two at a time per account and data centre by Telegram's app
 * config; the others wait inside the library while their download's time
 * runs out. So an account reads at most `LARGE_AT_ONCE` of them, and the
 * next waits its turn as a job (`busyKey`) instead.
 */
const LARGE_FILE = 20 << 20
const LARGE_AT_ONCE = 2

const source = (
  method: string,
  params: Record<string, unknown>,
  body: unknown,
) =>
  SourceResponse.fromPartial({
    body: Buffer.from(JSON.stringify(body)),
    contentType: 'application/json',
    // Not an address anything opens: the method and what it was asked.
    sourceUrl: `mtproto://telegram/${method}?${new URLSearchParams(
      Object.entries(params).map(([key, value]) => [key, String(value)]),
    )}`,
    // Read through an account, whatever the channel.
    visibility: Visibility.VISIBILITY_PRIVATE,
  })

/** What a capture is of: the channel, and the message of a post. */
interface Target {
  id?: string
  /** The username the address names, which may have changed hands since. */
  username?: string
  message?: number
}

const invalid = () => new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')

/** Read a request's target from its identity, and its address's username. */
export function targetOf(
  req: Pick<FetchRequest, 'url' | 'kind' | 'externalId'>,
) {
  const link = parseLink(req.url)
  const named = 'username' in link.channel ? link.channel.username : undefined
  const target: Target = named ? { username: named } : {}
  const external = req.externalId
  if (req.kind === 'profile') {
    if (/^\d+$/.test(external)) target.id = external
    else if (
      !external.startsWith(HANDLE) ||
      external.slice(HANDLE.length) !== named
    )
      throw invalid()
    return target
  }
  if (req.kind !== 'post') throw invalid()
  const byId = /^(\d+):(\d+)$/.exec(external)
  if (byId) return { ...target, id: byId[1]!, message: Number(byId[2]) }
  const byName = /^handle:(\w+):(\d+)$/.exec(external)
  if (!byName || byName[1] !== named) throw invalid()
  return { ...target, message: Number(byName[2]) }
}

interface Cursor {
  channel: string
  /** Messages before this id are still to read. */
  offset: number
}

function continuation(raw: string, channel: string): Cursor | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      value.channel !== channel ||
      !Number.isSafeInteger(value.offset) ||
      value.offset < 1
    )
      throw new Error('cursor')
    return value
  } catch {
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      'Telegram 列表已变化，请从频道链接重新开始',
    )
  }
}

/** A timeline's messages as posts: an album's messages together. */
function groupPosts(messages: readonly TL[]): TL[][] {
  const posts: TL[][] = []
  const albums = new Map<string, TL[]>()
  for (const message of messages) {
    if (!isPost(message)) continue
    const group =
      typeof message.groupedId === 'string' ? message.groupedId : undefined
    const album = group ? albums.get(group) : undefined
    if (album) album.push(message)
    else {
      const post = [message]
      if (group) albums.set(group, post)
      posts.push(post)
    }
  }
  return posts
}

/** What a post's prefetch holds: enough to build it without asking. */
interface Prefetch {
  v: 1
  channel: TL
  full?: TL
  messages: TL[]
  chats: TL[]
  users: TL[]
  /** The documents of its custom emoji (`emojiForPrefetch`). */
  emoji?: TL[]
}

/** Custom emoji documents one request may ask for. */
const EMOJI_BATCH = 200

/** The peers a post's forward headers name, cut down to their names. */
function namedPeers(messages: readonly TL[], page: TL) {
  const ids = new Set(
    messages.flatMap((m) => {
      const from = m.fwdFrom?.fromId
      return [from?.channelId, from?.userId].filter(
        (id): id is string => typeof id === 'string',
      )
    }),
  )
  const pick = (list: unknown, fields: string[]) =>
    (Array.isArray(list) ? list : [])
      .filter((item: TL) => ids.has(item?.id))
      .map((item: TL) =>
        Object.fromEntries(
          fields.flatMap((f) => (item[f] === undefined ? [] : [[f, item[f]]])),
        ),
      )
  return {
    // Whether the account is in a private channel decides whether the
    // post forwarded from it can be captured (`entities.ts`).
    chats: pick(page.chats, [
      'className',
      'id',
      'title',
      'username',
      'usernames',
      'left',
      'min',
      'megagroup',
    ]),
    users: pick(page.users, [
      'className',
      'id',
      'firstName',
      'lastName',
      'username',
    ]),
  }
}

export class CaptureStrategy {
  readonly #connector: TelegramConnector
  readonly #peers: PeerStore
  readonly #infos = new Map<
    string,
    { channel: Channel; raw: TL; full: TL; at: number }
  >()
  /** Large files being read, by account. */
  readonly #large = new Map<string, number>()

  constructor(connector: TelegramConnector, peers: PeerStore) {
    this.#connector = connector
    this.#peers = peers
  }

  async check(
    credential: SessionCredential,
    signal: AbortSignal,
  ): Promise<CheckConnectionResponse> {
    const api = await this.#connector.connect(credential, signal)
    const user = await api.self()
    if (user?.className !== 'User' || typeof user.id !== 'string')
      throw new ProviderError(status.UNAUTHENTICATED, 'Telegram 登录已失效')
    return {
      accountId: user.id,
      username: typeof user.username === 'string' ? user.username : '',
    }
  }

  /** Whether an asset's address names a file only an account can read. */
  handles(url: string): boolean {
    try {
      const { hostname, searchParams } = new URL(url)
      return (
        hosts.includes(hostname) &&
        (searchParams.has('file') ||
          searchParams.has('photo') ||
          searchParams.has('emoji'))
      )
    } catch {
      return false
    }
  }

  async open(req: MediaRequest, signal: AbortSignal): Promise<OpenedMedia> {
    // Telegram's files are read through an account, always lent here.
    const { connectionId } = req
    if (!connectionId)
      throw new ProviderError(status.INVALID_ARGUMENT, '采集来源或账号无效')
    const url = new URL(req.url)
    const link = parseLink(`${url.origin}${url.pathname}`)
    if (!('id' in link.channel))
      throw new ProviderError(status.INVALID_ARGUMENT, '媒体地址无效')
    const via = url.searchParams.get('via') ?? ''
    const file = url.searchParams.get('file')
    const photo = url.searchParams.get('photo')
    const dc = Number(url.searchParams.get('dc'))
    const api = await this.#connector.connect(
      decodeCredential(req.credential),
      signal,
    )
    // A custom emoji is any account's to read, whatever the channel.
    const emoji = url.searchParams.get('emoji')
    if (emoji && /^\d+$/.test(emoji))
      return api.open(
        {
          emoji,
          ...(url.searchParams.get('thumb')
            ? { thumb: url.searchParams.get('thumb')! }
            : {}),
        },
        signal,
      )
    const read = async (retry: boolean): Promise<OpenedMedia> => {
      const channel = await this.#resolve(api, connectionId, {
        id: (link.channel as { id: string }).id,
        ...(usernamePattern.test(via) ? { username: via.toLowerCase() } : {}),
      })
      let target: MediaTarget
      if (file && link.message)
        target = {
          channel,
          message: link.message,
          file,
          ...(url.searchParams.get('thumb')
            ? { thumb: url.searchParams.get('thumb')! }
            : {}),
        }
      else if (photo && Number.isInteger(dc) && dc > 0)
        target = {
          channel,
          photo,
          dc,
          big: url.searchParams.get('size') !== 'small',
        }
      else throw new ProviderError(status.INVALID_ARGUMENT, '媒体地址无效')
      try {
        const opened = await api.open(target, signal)
        return {
          ...opened,
          body: this.#turn(connectionId, opened.size, opened.body),
        }
      } catch (error) {
        // A hash kept from before may have gone stale: learn it again.
        if (!retry || !this.#stale(error)) throw error
        this.#peers.forget(connectionId, channel.id)
        return read(false)
      }
    }
    return read(true)
  }

  /**
   * A file's bytes, a large one only while the account reads fewer than
   * `LARGE_AT_ONCE` others. Counted from its first read to its end: a body
   * never read takes no turn.
   */
  async *#turn(
    connectionId: string,
    size: number | undefined,
    body: AsyncIterable<Uint8Array>,
  ): AsyncGenerator<Uint8Array> {
    if (size === undefined || size <= LARGE_FILE) {
      yield* body
      return
    }
    const reading = this.#large.get(connectionId) ?? 0
    if (reading >= LARGE_AT_ONCE) {
      const error = new ProviderError(
        status.UNAVAILABLE,
        '采集账号正在下载其他大文件',
      )
      error.metadata.set(busyKey, '1')
      throw error
    }
    this.#large.set(connectionId, reading + 1)
    try {
      yield* body
    } finally {
      const left = (this.#large.get(connectionId) ?? 1) - 1
      if (left > 0) this.#large.set(connectionId, left)
      else this.#large.delete(connectionId)
    }
  }

  async fetch(
    req: FetchRequest,
    signal: AbortSignal,
    credential?: SessionCredential,
  ): Promise<FetchResponse> {
    if (req.pageCursor && (req.kind !== 'profile' || req.automatic))
      throw new ProviderError(status.INVALID_ARGUMENT, '翻页信息无效')
    const target = targetOf(req)
    const sources: SourceResponse[] = []
    // A post its channel's timeline listed needs no request, so no account
    // either: a page's posts are not held up one behind the other.
    let result =
      req.kind === 'post' ? this.#listed(req, target, sources) : undefined
    if (!result) {
      if (!credential) {
        const error = new ProviderError(
          status.FAILED_PRECONDITION,
          NEEDS_ACCOUNT,
        )
        if (req.credentialDeferred)
          error.metadata.set('credential-required', '1')
        throw error
      }
      result =
        req.kind === 'post'
          ? await this.#post(req, target, credential, signal, sources)
          : await this.#profile(req, target, credential, signal, sources)
    }
    result.providerId = req.providerId
    result.textSource = 'telegram-session'
    let bytes = 0
    result.sourceResponses = sources.filter((s, index) => {
      bytes += s.body.length
      if (index < MAX_SOURCES && bytes <= MAX_SOURCE_BYTES) return true
      sourceLeftOut(s.body.length)
      return false
    })
    return result
  }

  /**
   * The documents of custom emoji, by id. A failure leaves them out: the
   * posts show the emoji they stand for, and a later capture reads them.
   */
  async #emoji(
    api: TelegramApi,
    ids: readonly string[],
    sources: SourceResponse[],
  ): Promise<TL[]> {
    const documents: TL[] = []
    for (let i = 0; i < ids.length; i += EMOJI_BATCH) {
      const batch = ids.slice(i, i + EMOJI_BATCH)
      try {
        const answer = await api.customEmoji(batch)
        sources.push(
          source(
            'messages.getCustomEmojiDocuments',
            { document_id: batch.join(',') },
            answer,
          ),
        )
        documents.push(...answer)
      } catch (error) {
        if (!isProviderFailure(error)) throw error
        recovered(error)
        break
      }
    }
    return documents
  }

  /** A failure that says a kept access hash no longer works. */
  #stale(error: unknown): boolean {
    return (
      isProviderFailure(error) &&
      error.code === status.PERMISSION_DENIED &&
      !error.metadata.get(rateLimitedKey).length
    )
  }

  /**
   * The channel as requests name it. By id: what the account learned
   * before, else by the username its address carries, else among the
   * channels the account is in (how a private one is found). By username
   * alone: what was learned, else asked.
   */
  async #resolve(
    api: TelegramApi,
    connectionId: string,
    target: Target,
  ): Promise<ChannelRef> {
    const keep = (chat: TL | undefined): Channel | undefined => {
      const channel = readChannel(chat)
      if (channel)
        this.#peers.put(connectionId, {
          id: channel.id,
          accessHash: channel.accessHash,
          username: channel.username,
        })
      return channel
    }
    const ask = async (username: string): Promise<Channel> => {
      const resolved = await api.resolveUsername(username)
      const id =
        resolved?.peer?.className === 'PeerChannel'
          ? resolved.peer.channelId
          : undefined
      const channel = keep(
        (resolved?.chats as TL[] | undefined)?.find((c) => c?.id === id),
      )
      if (!channel?.broadcast)
        throw new ProviderError(
          status.FAILED_PRECONDITION,
          '这个链接不是频道：只支持频道，不支持群组、机器人和用户',
        )
      return channel
    }
    if (!target.id) {
      if (!target.username) throw invalid()
      return (
        this.#peers.byUsername(connectionId, target.username) ??
        (await ask(target.username))
      )
    }
    const known = this.#peers.get(connectionId, target.id)
    if (known) return known
    if (target.username) {
      try {
        const channel = await ask(target.username)
        if (channel.id === target.id) return channel
      } catch (error) {
        // The username may be another's by now; the id still names it.
        if (
          !isProviderFailure(error) ||
          (error.code !== status.NOT_FOUND &&
            error.code !== status.FAILED_PRECONDITION)
        )
          throw error
        recovered(error)
      }
    }
    const joined = (await api.joinedChannels())
      .map(keep)
      .find((channel) => channel?.id === target.id)
    if (!joined)
      throw new ProviderError(
        status.PERMISSION_DENIED,
        '采集账号看不到这个频道：私有频道需要账号先加入',
      )
    return joined
  }

  /** The channel's whole profile, asked for at most every `INFO_TTL`. */
  async #info(
    api: TelegramApi,
    connectionId: string,
    ref: ChannelRef,
    sources: SourceResponse[] | undefined,
    fresh: boolean,
  ) {
    const key = `${connectionId}\0${ref.id}`
    const kept = this.#infos.get(key)
    if (kept && !fresh && Date.now() - kept.at < INFO_TTL) return kept
    const answer = await api.fullChannel(ref)
    sources?.push(
      source('channels.getFullChannel', { channel: ref.id }, answer),
    )
    const raw = (answer?.chats as TL[] | undefined)?.find(
      (c) => c?.id === ref.id,
    )
    const channel = readChannel(raw)
    if (!channel || !raw || answer.fullChat?.className !== 'ChannelFull')
      throw new ProviderError(status.UNAVAILABLE, 'Telegram 频道资料无效')
    if (!channel.broadcast)
      throw new ProviderError(
        status.FAILED_PRECONDITION,
        '这个链接不是频道：只支持频道，不支持群组',
      )
    // The username may have changed since the hash was learned.
    this.#peers.put(connectionId, {
      id: channel.id,
      accessHash: channel.accessHash,
      username: channel.username,
    })
    const info = { channel, raw, full: answer.fullChat as TL, at: Date.now() }
    this.#infos.set(key, info)
    if (this.#infos.size > 500)
      this.#infos.delete(this.#infos.keys().next().value!)
    return info
  }

  /**
   * Resolve the target and read its channel, once more from scratch when
   * what was kept of it no longer works or names another channel.
   */
  async #channel(
    api: TelegramApi,
    req: FetchRequest,
    target: Target,
    sources: SourceResponse[] | undefined,
    fresh: boolean,
  ) {
    const connectionId = req.connectionId
    const read = async (retry: boolean) => {
      const ref = await this.#resolve(api, connectionId, target)
      try {
        const info = await this.#info(api, connectionId, ref, sources, fresh)
        // Kept under a username that has moved to another channel since.
        if (
          !target.id &&
          target.username &&
          info.channel.username !== target.username
        )
          throw new ProviderError(
            status.PERMISSION_DENIED,
            '这个用户名已不属于原来的频道',
          )
        return info
      } catch (error) {
        if (!retry || !this.#stale(error)) throw error
        this.#peers.forget(connectionId, ref.id)
        this.#infos.delete(`${connectionId}\0${ref.id}`)
        return
      }
    }
    return (await read(true)) ?? (await read(false))!
  }

  async #profile(
    req: FetchRequest,
    target: Target,
    credential: SessionCredential,
    signal: AbortSignal,
    sources: SourceResponse[],
  ): Promise<FetchResponse> {
    const api = await this.#connector.connect(credential, signal)
    const info = await this.#channel(api, req, target, sources, true)
    const details = readFull(info.full)
    const result = profileResult(info.channel, details, req.externalId)
    const cursor = continuation(req.pageCursor, info.channel.id)
    result.maxBatchSize = 1000
    if (!req.automatic)
      await this.#timeline(result, api, info, details, cursor, req, sources)
    return result
  }

  async #timeline(
    result: FetchResponse,
    api: TelegramApi,
    info: { channel: Channel; raw: TL; full: TL },
    details: ChannelInfo,
    cursor: Cursor | undefined,
    req: FetchRequest,
    sources: SourceResponse[],
  ): Promise<void> {
    const { channel } = info
    const wanted = Math.min(req.pageSize || HISTORY_LIMIT, HISTORY_LIMIT)
    // The channel's pinned post is part of its profile; a first page says
    // whether there is one.
    if (!cursor)
      recordPinnedPosts(
        result,
        details.pinned ? [postId(channel.id, details.pinned)] : [],
      )
    let offset = cursor?.offset ?? 0
    let ended = false
    let members = 0
    for (let request = 0; request < MAX_REQUESTS && !ended; request++) {
      try {
        // As many as are still wanted: a page lists what it was asked for.
        const limit = Math.min(HISTORY_LIMIT, Math.max(wanted - members, 1))
        const read = async (offsetId: number, size: number) => {
          const answer = await api.history(channel, {
            offsetId,
            limit: size,
          })
          sources.push(
            source(
              'messages.getHistory',
              { channel: channel.id, offset_id: offsetId, limit: size },
              answer,
            ),
          )
          const list: TL[] = Array.isArray(answer?.messages)
            ? answer.messages.filter((m: TL) => Number.isInteger(m?.id))
            : []
          return { answer, list }
        }
        const page = await read(offset, limit)
        let messages = page.list
        if (!messages.length) {
          ended = true
          break
        }
        ended = messages.length < limit
        // An answer may end inside an album: its other messages, which
        // follow at once, are read too, so the album is listed whole.
        const last = messages.at(-1)!
        const peers = { chats: [page.answer.chats], users: [page.answer.users] }
        if (!ended && typeof last.groupedId === 'string') {
          const more = await read(last.id, ALBUM_MAX)
          const rest: TL[] = []
          for (const message of more.list) {
            if (message.groupedId !== last.groupedId) break
            rest.push(message)
          }
          messages = [...messages, ...rest]
          peers.chats.push(more.answer.chats)
          peers.users.push(more.answer.users)
          // Nothing but the album's rest was left.
          ended =
            more.list.length < ALBUM_MAX && rest.length === more.list.length
        }
        const named = {
          chats: peers.chats.flatMap((list) =>
            Array.isArray(list) ? list : [],
          ),
          users: peers.users.flatMap((list) =>
            Array.isArray(list) ? list : [],
          ),
        }
        const posts = groupPosts(messages)
        offset = Math.min(...messages.map((m) => m.id))
        // The page's custom emoji in one request, handed to each post.
        const emoji = new Map(
          (
            await this.#emoji(
              api,
              [...new Set(posts.flatMap((post) => customEmojiIds(post)))],
              sources,
            )
          ).map((document) => [document.id as string, document]),
        )
        const listed: RelatedTarget[] = []
        for (const post of posts) {
          const first = post.toSorted((a, b) => a.id - b.id)[0]!
          const publishedAt = timestamp(first.date)
          const entry = { listedAt: publishedAt, pinned: false }
          listed.push(RelatedTarget.fromPartial(entry))
          const prefetch = this.#prefetch(
            info,
            post,
            named,
            customEmojiIds(post).flatMap((id) => {
              const document = emoji.get(id)
              return document ? [emojiForPrefetch(document)] : []
            }),
          )
          result.relatedTargets.push(
            RelatedTarget.fromPartial({
              url: postLink(channel.id, first.id),
              publishedAt,
              ...entry,
              mediaTypes: mediaTypes(channel, post),
              // A forward is the channel's own message of another's post, a
              // quote: not dropped with the originals as an X repost, which
              // is the original itself, is.
              postType: first.fwdFrom ? 'quote' : 'post',
              updatedAt: editedAt(post) || publishedAt,
              ...(prefetch ? { prefetch } : {}),
            }),
          )
          members++
        }
        if (members >= wanted) break
        // Past the date cutoff the rest is older still; the cursor stays.
        if (req.since && pastCutoff(listed, req.since)) break
        if (request === MAX_REQUESTS - 1 && !ended) {
          result.incomplete = true
          result.warnings.push('已达单次 Telegram 翻页上限。')
        }
      } catch (error) {
        if (!isProviderFailure(error)) throw error
        // A rate limit before any post was read: the job waits for its end
        // and reads them whole (`capture/rate-limits.ts`).
        if (!members && error.metadata.get(rateLimitedKey)[0] === '1')
          throw error
        if (!members && error.code !== status.UNAVAILABLE) throw error
        result.incomplete = true
        result.interrupted = true
        result.interruption = error
        result.warnings.push(`动态获取中断：${error.message}。`)
        recovered(error)
        break
      }
    }
    if (!ended && offset > 1)
      result.nextPageCursor = JSON.stringify({
        channel: channel.id,
        offset,
      } satisfies Cursor)
  }

  /** What the capture of a listed post needs, if it is small enough. */
  #prefetch(
    info: { raw: TL; full: TL },
    post: readonly TL[],
    page: TL,
    emoji: TL[],
  ): Buffer | undefined {
    const { about, participantsCount, pinnedMsgId } = info.full
    const value: Prefetch = {
      v: 1,
      channel: info.raw,
      full: {
        className: 'ChannelFull',
        ...(about === undefined ? {} : { about }),
        ...(participantsCount === undefined ? {} : { participantsCount }),
        ...(pinnedMsgId === undefined ? {} : { pinnedMsgId }),
      },
      messages: [...post],
      ...namedPeers(post, page),
      ...(emoji.length ? { emoji } : {}),
    }
    const bytes = Buffer.from(JSON.stringify(value))
    return bytes.length <= MAX_PREFETCH ? bytes : undefined
  }

  async #post(
    req: FetchRequest,
    target: Target,
    credential: SessionCredential,
    signal: AbortSignal,
    sources: SourceResponse[],
  ): Promise<FetchResponse> {
    const message = target.message!
    const api = await this.#connector.connect(credential, signal)
    const info = await this.#channel(api, req, target, sources, false)
    const { channel } = info
    // An album's messages have consecutive ids: its neighbours come along.
    const ids = Array.from(
      { length: ALBUM_MAX * 2 - 1 },
      (_, i) => message - ALBUM_MAX + 1 + i,
    ).filter((id) => id > 0)
    const page = await api.messages(channel, ids)
    sources.push(
      source(
        'channels.getMessages',
        { channel: channel.id, ids: ids.join(',') },
        page,
      ),
    )
    const messages: TL[] = Array.isArray(page?.messages) ? page.messages : []
    const found = messages.find((m) => m?.id === message)
    if (!found || found.className === 'MessageEmpty') throw gone('原帖已删除')
    if (!isPost(found))
      throw new ProviderError(
        status.FAILED_PRECONDITION,
        '这条消息不是动态（是频道的系统通知）',
      )
    const album =
      typeof found.groupedId === 'string'
        ? messages.filter((m) => isPost(m) && m.groupedId === found.groupedId)
        : [found]
    const emoji = await this.#emoji(api, customEmojiIds(album), sources)
    return postResult(
      channel,
      readFull(info.full),
      album,
      {
        chats: Array.isArray(page.chats) ? page.chats : [],
        users: Array.isArray(page.users) ? page.users : [],
      },
      req.externalId,
      emoji,
    )
  }

  /**
   * The post as its channel's timeline listed it (its prefetch, handed
   * back once), when the request carries that.
   */
  #listed(
    req: FetchRequest,
    target: Target,
    sources: SourceResponse[],
  ): FetchResponse | undefined {
    const message = target.message
    if (!req.prefetch.length || !target.id || !message) return
    let value: Prefetch
    try {
      value = JSON.parse(req.prefetch.toString('utf8')) as Prefetch
    } catch {
      // Not ours, or cut short: read the post itself instead.
      return
    }
    const channel = readChannel(value?.channel)
    if (
      value?.v !== 1 ||
      channel?.id !== target.id ||
      !Array.isArray(value.messages) ||
      !value.messages.every(isPost) ||
      value.messages.every((m) => m.id !== message)
    )
      return
    sources.push(
      source(
        'messages.getHistory',
        { channel: channel.id, post: message },
        value,
      ),
    )
    return postResult(
      channel,
      readFull(value.full),
      value.messages,
      {
        chats: Array.isArray(value.chats) ? value.chats : [],
        users: Array.isArray(value.users) ? value.users : [],
      },
      req.externalId,
      Array.isArray(value.emoji) ? value.emoji : [],
    )
  }
}
