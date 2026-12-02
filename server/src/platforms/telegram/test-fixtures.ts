import { Buffer } from 'node:buffer'
import { status } from '../rpc.ts'
import { call } from './calls.ts'
import { floodWait, gone, ProviderError, rpcError } from './errors.ts'
import type {
  ChannelRef,
  LoggedIn,
  LoginHandlers,
  MediaTarget,
  OpenedMedia,
  TelegramApi,
  TelegramConnector,
  TL,
} from './api.ts'
import type { SessionCredential } from './credential.ts'

// Made-up Telegram for tests: TL objects shaped as MTProto returns them
// (`api.ts`), and a connector that answers from them. Every id, hash, name
// and file here is invented.

export const APP = {
  apiId: 123456,
  apiHash: '0123456789abcdef0123456789abcdef',
}
export const CREDENTIAL: SessionCredential = {
  session: 'fixture-session',
  ...APP,
}

/** The account the fake is signed in as. */
export const SELF: TL = {
  className: 'User',
  id: '900000001',
  accessHash: '1200000000000000001',
  firstName: 'Orla',
  lastName: 'Fixture',
  username: 'orla_fixture',
  self: true,
}

export interface ChannelOptions {
  id?: string
  username?: string
  title?: string
  about?: string
  subscribers?: number
  pinned?: number
  photo?: boolean
  /** A supergroup rather than a broadcast channel. */
  group?: boolean
}

/** A `Channel`, with the `ChannelFull` its profile is read from. */
export function channelFixture(options: ChannelOptions = {}) {
  const id = options.id ?? '1500000001'
  const channel: TL = {
    className: 'Channel',
    id,
    accessHash: `77000000000${id}`,
    title: options.title ?? 'Harbor Notes',
    ...(options.username === ''
      ? {}
      : { username: options.username ?? 'harbor_notes' }),
    photo:
      options.photo === false
        ? { className: 'ChatPhotoEmpty' }
        : {
            className: 'ChatPhoto',
            photoId: `61000000000${id}`,
            dcId: 4,
            strippedThumb: Buffer.from([1, 8, 8]).toString('base64'),
          },
    date: 1_700_000_000,
    broadcast: !options.group,
    megagroup: !!options.group,
    verified: false,
  }
  const full: TL = {
    className: 'ChannelFull',
    id,
    about: options.about ?? 'Tide tables and harbour photos.',
    participantsCount: options.subscribers ?? 1280,
    ...(options.pinned ? { pinnedMsgId: options.pinned } : {}),
    // What a real answer carries and the capture has no use for.
    readInboxMaxId: 0,
    notifySettings: { className: 'PeerNotifySettings' },
  }
  return { channel, full }
}

const peer = (channel: string): TL => ({
  className: 'PeerChannel',
  channelId: channel,
})

/** A text post. */
export function messageFixture(
  channel: string,
  id: number,
  patch: Record<string, unknown> = {},
): TL {
  return {
    className: 'Message',
    id,
    peerId: peer(channel),
    date: 1_760_000_000 + id * 60,
    message: `Post ${id}`,
    post: true,
    views: 100 + id,
    forwards: 2,
    ...patch,
  }
}

/** A photo, in the sizes Telegram lists one in. */
export function photoMedia(id: string): TL {
  return {
    className: 'MessageMediaPhoto',
    photo: {
      className: 'Photo',
      id,
      accessHash: `42${id}`,
      fileReference: Buffer.from(`ref-${id}`).toString('base64'),
      date: 1_760_000_000,
      dcId: 4,
      sizes: [
        {
          className: 'PhotoStrippedSize',
          type: 'i',
          bytes: Buffer.from([1, 2, 3]).toString('base64'),
        },
        { className: 'PhotoSize', type: 'm', w: 320, h: 213, size: 14_000 },
        { className: 'PhotoSize', type: 'x', w: 800, h: 533, size: 61_000 },
        {
          className: 'PhotoSizeProgressive',
          type: 'y',
          w: 1280,
          h: 853,
          sizes: [9000, 30_000, 70_000, 148_000],
        },
      ],
    },
  }
}

/** A document: a video by default, or whatever `patch` makes of it. */
export function documentMedia(
  id: string,
  patch: {
    mime?: string
    size?: number
    name?: string
    attributes?: TL[]
    thumbs?: boolean
  } = {},
): TL {
  return {
    className: 'MessageMediaDocument',
    document: {
      className: 'Document',
      id,
      accessHash: `43${id}`,
      fileReference: Buffer.from(`ref-${id}`).toString('base64'),
      date: 1_760_000_000,
      mimeType: patch.mime ?? 'video/mp4',
      size: String(patch.size ?? 2_400_000),
      dcId: 4,
      ...(patch.thumbs === false
        ? {}
        : {
            thumbs: [
              { className: 'PhotoSize', type: 'm', w: 320, h: 180, size: 9000 },
            ],
          }),
      attributes: patch.attributes ?? [
        {
          className: 'DocumentAttributeVideo',
          duration: 42.5,
          w: 1280,
          h: 720,
          supportsStreaming: true,
        },
        {
          className: 'DocumentAttributeFilename',
          fileName: patch.name ?? 'harbour.mp4',
        },
      ],
    },
  }
}

/**
 * A custom emoji's document: a static WebP by default, a WebM video, or an
 * animated (Lottie) one with a WebP thumbnail.
 */
export function emojiDocument(
  id: string,
  kind: 'static' | 'video' | 'animated' = 'static',
  alt = '🌊',
): TL {
  const mime = {
    static: 'image/webp',
    video: 'video/webm',
    animated: 'application/x-tgsticker',
  }[kind]
  return {
    className: 'Document',
    id,
    accessHash: `44${id}`,
    fileReference: Buffer.from(`ref-${id}`).toString('base64'),
    date: 1_760_000_000,
    mimeType: mime,
    size: '4096',
    dcId: 4,
    thumbs: [
      { className: 'PhotoPathSize', type: 'j', bytes: 'AAA=' },
      { className: 'PhotoSize', type: 'm', w: 100, h: 100, size: 2048 },
    ],
    attributes: [
      { className: 'DocumentAttributeImageSize', w: 100, h: 100 },
      ...(kind === 'video'
        ? [{ className: 'DocumentAttributeVideo', duration: 3, w: 100, h: 100 }]
        : []),
      {
        className: 'DocumentAttributeCustomEmoji',
        alt,
        stickerset: {
          className: 'InputStickerSetID',
          id: '1',
          accessHash: '2',
        },
      },
    ],
  }
}

interface FakeChannel {
  channel: TL
  full: TL
  /** By id. */
  messages: Map<number, TL>
  /** Whether the account is in it (it shows among its dialogs). */
  joined: boolean
}

/** A login the fake plays out: what the phone and Telegram do. */
export interface LoginScript {
  /** The account has two-step verification, with this password. */
  password?: string
  hint?: string
  /** Fail instead, as Telegram refusing the application would. */
  refuse?: string
}

/**
 * Telegram as tests have it: channels with their messages, files by
 * address, and a count of what was asked.
 */
export class FakeTelegram implements TelegramConnector {
  readonly channels = new Map<string, FakeChannel>()
  /** File bytes by `<channel>/<message>/<file>[/<thumb>]` or `<channel>/photo`. */
  readonly files = new Map<string, Buffer>()
  /** Every method called, in order. */
  readonly calls: string[] = []
  /** Methods that fail once with this error (an RPC error's name). */
  readonly failures = new Map<string, string[]>()
  /** Sessions Telegram no longer knows. */
  readonly revoked = new Set<string>()
  /** Files whose bytes were read, by their key in `files`. */
  readonly read: string[] = []
  /** The `offsetId` of each history request, in order. */
  readonly offsets: number[] = []
  /** Files whose second half waits for this, by their key in `files`. */
  readonly holds = new Map<string, Promise<void>>()
  /** Custom emoji documents by id; their files are `emoji/<id>[/<thumb>]`. */
  readonly emoji = new Map<string, TL>()
  login_: LoginScript = {}
  /** Logins started and how many tokens each showed. */
  logins = 0
  closed = false

  add(
    options: ChannelOptions & { joined?: boolean } = {},
    messages: TL[] = [],
  ) {
    const { channel, full } = channelFixture(options)
    const entry: FakeChannel = {
      channel,
      full,
      messages: new Map(messages.map((m) => [m.id, m])),
      joined: options.joined ?? false,
    }
    this.channels.set(channel.id, entry)
    return entry
  }

  /** Fail the next call of a method, as Telegram would by this name. */
  fail(method: string, ...errors: string[]): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), ...errors])
  }

  count(method: string): number {
    return this.calls.filter((name) => name === method).length
  }

  connect(credential: SessionCredential): Promise<TelegramApi> {
    return Promise.resolve(this.#api(credential.session))
  }

  async login(
    app: { apiId: number; apiHash: string },
    handlers: LoginHandlers,
    signal: AbortSignal,
  ): Promise<LoggedIn> {
    this.logins++
    const script = this.login_
    if (script.refuse) throw rpcError({ message: script.refuse })
    handlers.qr('tg://login?token=Zml4dHVyZS10b2tlbi0x', Date.now() + 30_000)
    // The phone scans the code a moment later.
    await new Promise((resolve) => setImmediate(resolve))
    if (signal.aborted)
      throw new ProviderError(status.CANCELLED, 'Telegram 请求被中断')
    if (script.password !== undefined) {
      let wrong = false
      for (;;) {
        const given = await handlers.password(script.hint ?? '', wrong)
        if (given === script.password) break
        wrong = true
      }
    }
    return { credential: { session: 'fixture-session', ...app }, self: SELF }
  }

  close(): Promise<void> {
    this.closed = true
    return Promise.resolve()
  }

  #channel(ref: ChannelRef): FakeChannel {
    const entry = this.channels.get(ref.id)
    if (!entry || entry.channel.accessHash !== ref.accessHash)
      throw rpcError({ message: 'CHANNEL_INVALID' })
    if (!entry.channel.username && !entry.joined)
      throw rpcError({ message: 'CHANNEL_PRIVATE' })
    return entry
  }

  #run<T>(session: string, method: string, answer: () => T): Promise<T> {
    return call(method, () => {
      this.calls.push(method)
      // As any request of a session Telegram no longer knows answers.
      if (this.revoked.has(session))
        return Promise.reject(rpcError({ message: 'AUTH_KEY_UNREGISTERED' }))
      const failure = this.failures.get(method)?.shift()
      if (failure) {
        const wait = /^FLOOD_WAIT_(\d+)$/.exec(failure)
        return Promise.reject(
          wait ? floodWait(Number(wait[1])) : rpcError({ message: failure }),
        )
      }
      try {
        return Promise.resolve(answer())
      } catch (error) {
        return Promise.reject(error)
      }
    })
  }

  #api(session: string): TelegramApi {
    const page = (entry: FakeChannel, messages: TL[]): TL => ({
      className: 'messages.ChannelMessages',
      pts: 1,
      count: entry.messages.size,
      messages,
      chats: [entry.channel, ...this.#forwardedChats(messages)],
      users: [],
    })
    return {
      self: () => this.#run(session, 'users.getUsers', () => SELF),
      resolveUsername: (username) =>
        this.#run(session, 'contacts.resolveUsername', () => {
          let entry: FakeChannel | undefined
          for (const c of this.channels.values())
            if (c.channel.username?.toLowerCase() === username.toLowerCase())
              entry ??= c
          if (!entry) throw rpcError({ message: 'USERNAME_NOT_OCCUPIED' })
          return {
            className: 'contacts.ResolvedPeer',
            peer: peer(entry.channel.id),
            chats: [entry.channel],
            users: [],
          }
        }),
      joinedChannels: () =>
        this.#run(session, 'messages.getDialogs', () =>
          [...this.channels.values()]
            .filter((c) => c.joined)
            .map((c) => c.channel),
        ),
      fullChannel: (ref) =>
        this.#run(session, 'channels.getFullChannel', () => {
          const entry = this.#channel(ref)
          return {
            className: 'messages.ChatFull',
            fullChat: entry.full,
            chats: [entry.channel],
            users: [],
          }
        }),
      messages: (ref, ids) =>
        this.#run(session, 'channels.getMessages', () => {
          const entry = this.#channel(ref)
          return page(
            entry,
            ids.map(
              (id) =>
                entry.messages.get(id) ?? { className: 'MessageEmpty', id },
            ),
          )
        }),
      history: (ref, { offsetId, limit }) =>
        this.#run(session, 'messages.getHistory', () => {
          this.offsets.push(offsetId)
          const entry = this.#channel(ref)
          return page(
            entry,
            [...entry.messages.values()]
              .filter((m) => !offsetId || m.id < offsetId)
              .toSorted((a, b) => b.id - a.id)
              .slice(0, limit),
          )
        }),
      customEmoji: (ids) =>
        this.#run(session, 'messages.getCustomEmojiDocuments', () =>
          ids.flatMap((id) => {
            const document = this.emoji.get(id)
            return document ? [document] : []
          }),
        ),
      open: (target) =>
        this.#run(session, 'upload.getFile', () => this.#open(target)),
    }
  }

  /**
   * The channels the messages were forwarded from, as a page names them:
   * `left` when the account is not in one.
   */
  #forwardedChats(messages: TL[]): TL[] {
    const ids = new Set(
      messages.flatMap((m) =>
        typeof m.fwdFrom?.fromId?.channelId === 'string'
          ? [m.fwdFrom.fromId.channelId as string]
          : [],
      ),
    )
    return [...ids].flatMap((id) => {
      const entry = this.channels.get(id)
      return entry
        ? [{ ...entry.channel, ...(entry.joined ? {} : { left: true }) }]
        : []
    })
  }

  #open(target: MediaTarget): OpenedMedia {
    let key: string
    let mime = 'image/jpeg'
    let stated: number | undefined
    if ('emoji' in target) {
      const document = this.emoji.get(target.emoji)
      if (!document) throw gone('Telegram 上已没有这个自定义表情')
      if (!target.thumb) {
        mime = document.mimeType
        stated = Number(document.size)
      }
      key = ['emoji', target.emoji, target.thumb]
        .filter((part) => part !== undefined)
        .join('/')
      return this.#body(key, mime, stated)
    }
    const entry = this.#channel(target.channel)
    if ('photo' in target)
      key = `${entry.channel.id}/photo${target.big ? '' : '/small'}`
    else {
      const message = entry.messages.get(target.message)
      const media = message?.media
      const file = media?.photo ?? media?.document
      if (file?.id !== target.file) throw gone('Telegram 上已没有这个文件')
      if (!target.thumb && file.mimeType) {
        mime = file.mimeType
        stated = Number(file.size)
      }
      key = [entry.channel.id, target.message, target.file, target.thumb]
        .filter((part) => part !== undefined)
        .join('/')
    }
    return this.#body(key, mime, stated)
  }

  #body(key: string, mime: string, stated: number | undefined): OpenedMedia {
    const bytes = this.files.get(key)
    if (!bytes) throw gone('Telegram 上已没有这个文件')
    const read = this.read
    const hold = this.holds.get(key)
    return {
      // What Telegram states of the file, whatever the fixture's bytes.
      size: stated ?? bytes.length,
      mime,
      // In two parts, as a download arrives; nothing until it is read.
      body: (async function* () {
        await Promise.resolve()
        read.push(key)
        yield bytes.subarray(0, Math.ceil(bytes.length / 2))
        await hold
        yield bytes.subarray(Math.ceil(bytes.length / 2))
      })(),
    }
  }
}
