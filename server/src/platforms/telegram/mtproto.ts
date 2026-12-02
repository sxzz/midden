import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { Api, helpers, TelegramClient } from 'teleproto'
import { Logger, LogLevel } from 'teleproto/extensions/Logger'
import { StringSession } from 'teleproto/sessions'
import { isProviderFailure } from '../platform.ts'
import { status } from '../rpc.ts'
import { call } from './calls.ts'
import { ProviderError, rpcError } from './errors.ts'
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

// The one file that knows teleproto. Everything else works with
// `TelegramApi` (`api.ts`), which tests implement on fixtures: nothing
// here runs in tests, since it cannot without a Telegram account.

/** A client unused this long is disconnected. */
const IDLE_MS = 120_000
/**
 * Flood waits up to this many seconds are slept through by the library;
 * longer ones fail the call, and the job waits for the limit's end
 * (`#capture/rate-limits.ts`).
 */
const FLOOD_SLEEP_SECONDS = 5
/** Bytes asked for per download request: the most the server gives. */
const CHUNK = 1024 * 1024
/** Dialogs read when looking for a channel the account is in. */
const MAX_DIALOGS = 2000

// The library logs to the console by itself; what fails reaches us as
// errors, and nothing of a session should end up in a log by its doing.
const quiet = new Logger(LogLevel.NONE)

const big = (value: string) => helpers.returnBigInt(value)

/**
 * A TL object as plain JSON (`api.ts`): the library's own JSON form, with
 * bytes as base64 strings rather than arrays of numbers.
 */
function toJson(value: unknown): TL {
  return JSON.parse(JSON.stringify(value), (_key, item) =>
    item &&
    typeof item === 'object' &&
    item.type === 'Buffer' &&
    Array.isArray(item.data)
      ? Buffer.from(item.data).toString('base64')
      : item,
  )
}

/** What a library or network error is to the core. */
function translate(error: unknown): Error {
  if (isProviderFailure(error)) return error
  const rpc = error as { errorMessage?: unknown; seconds?: unknown }
  if (typeof rpc?.errorMessage === 'string')
    return rpcError({
      message: rpc.errorMessage,
      ...(typeof rpc.seconds === 'number' ? { seconds: rpc.seconds } : {}),
    })
  // The library ends a download it was told to stop with its own error.
  if (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'MediaAbortError')
  )
    return new ProviderError(status.CANCELLED, 'Telegram 请求被中断')
  if (error instanceof Error && error.name === 'CdnHashMismatchError')
    return new ProviderError(
      status.UNAVAILABLE,
      'Telegram CDN 给出的文件未通过校验',
    )
  return new ProviderError(status.UNAVAILABLE, 'Telegram 连接失败')
}

/** One MTProto method, with the library's errors made ours. */
function invoke<T>(method: string, run: () => Promise<T>): Promise<T> {
  return call(method, async () => {
    try {
      return await run()
    } catch (error) {
      throw translate(error)
    }
  })
}

function createClient(credential: SessionCredential): TelegramClient {
  return new TelegramClient(
    new StringSession(credential.session),
    credential.apiId,
    credential.apiHash,
    {
      connectionRetries: 3,
      requestRetries: 2,
      floodSleepThreshold: FLOOD_SLEEP_SECONDS,
      // What happened while disconnected is nothing a capture needs.
      catchUp: false,
      baseLogger: quiet,
      deviceModel: 'midden',
      systemVersion: `Node.js ${process.versions.node}`,
      appVersion: '1.0',
    },
  )
}

const inputChannel = (ref: ChannelRef) =>
  new Api.InputChannel({
    channelId: big(ref.id),
    accessHash: big(ref.accessHash),
  })
const inputPeer = (ref: ChannelRef) =>
  new Api.InputPeerChannel({
    channelId: big(ref.id),
    accessHash: big(ref.accessHash),
  })

type Sized = Api.PhotoSize | Api.PhotoSizeProgressive

const sized = (sizes: Api.TypePhotoSize[] | undefined): Sized[] =>
  (sizes ?? []).filter(
    (size): size is Sized =>
      size instanceof Api.PhotoSize || size instanceof Api.PhotoSizeProgressive,
  )
const bytesOf = (size: Sized) =>
  size instanceof Api.PhotoSize ? size.size : Math.max(...size.sizes)

/** Where a custom emoji's file (or its thumbnail) is, from its document. */
function locateEmoji(
  document: Api.TypeDocument | undefined,
  thumb: string | undefined,
): { location: Api.TypeInputFileLocation; dc: number } & Omit<
  OpenedMedia,
  'body'
> {
  if (document instanceof Api.Document) {
    const size = thumb
      ? sized(document.thumbs).find((s) => s.type === thumb)
      : undefined
    if (!thumb || size)
      return {
        location: new Api.InputDocumentFileLocation({
          id: document.id,
          accessHash: document.accessHash,
          fileReference: document.fileReference,
          thumbSize: size?.type ?? '',
        }),
        dc: document.dcId,
        ...(size
          ? { size: bytesOf(size) }
          : {
              size: Number(document.size.toString()),
              mime: document.mimeType,
            }),
      }
  }
  throw new ProviderError(status.NOT_FOUND, 'Telegram 上已没有这个自定义表情')
}

/** Where a message's file is, read from the message as it is now. */
function locate(
  message: Api.TypeMessage | undefined,
  target: Extract<MediaTarget, { message: number }>,
): { location: Api.TypeInputFileLocation; dc: number } & Omit<
  OpenedMedia,
  'body'
> {
  const media = message instanceof Api.Message ? message.media : undefined
  if (media instanceof Api.MessageMediaPhoto) {
    const { photo } = media
    if (photo instanceof Api.Photo && photo.id.toString() === target.file) {
      const sizes = sized(photo.sizes)
      const size = target.thumb
        ? sizes.find((s) => s.type === target.thumb)
        : sizes.toSorted((a, b) => b.w * b.h - a.w * a.h)[0]
      if (size)
        return {
          location: new Api.InputPhotoFileLocation({
            id: photo.id,
            accessHash: photo.accessHash,
            fileReference: photo.fileReference,
            thumbSize: size.type,
          }),
          dc: photo.dcId,
          size: bytesOf(size),
          mime: 'image/jpeg',
        }
    }
  }
  if (media instanceof Api.MessageMediaDocument) {
    const { document } = media
    if (
      document instanceof Api.Document &&
      document.id.toString() === target.file
    ) {
      const thumb = target.thumb
        ? sized(document.thumbs).find((s) => s.type === target.thumb)
        : undefined
      if (!target.thumb || thumb)
        return {
          location: new Api.InputDocumentFileLocation({
            id: document.id,
            accessHash: document.accessHash,
            fileReference: document.fileReference,
            thumbSize: thumb?.type ?? '',
          }),
          dc: document.dcId,
          ...(thumb
            ? { size: bytesOf(thumb), mime: 'image/jpeg' }
            : {
                size: Number(document.size.toString()),
                mime: document.mimeType,
              }),
        }
    }
  }
  throw new ProviderError(
    status.NOT_FOUND,
    'Telegram 上已没有这个文件（动态被修改或删除）',
  )
}

interface Entry {
  client: TelegramClient
  ready: Promise<void> | undefined
  /** Calls and downloads under way. */
  active: number
  timer: ReturnType<typeof setTimeout> | undefined
}

/** MTProto through teleproto, one kept client per account. */
export class MtprotoConnector implements TelegramConnector {
  readonly #clients = new Map<string, Entry>()

  async connect(
    credential: SessionCredential,
    signal: AbortSignal,
  ): Promise<TelegramApi> {
    // Named by a hash, so the session itself is no key of anything kept.
    const key = createHash('sha256').update(credential.session).digest('hex')
    let entry = this.#clients.get(key)
    if (!entry) {
      entry = {
        client: createClient(credential),
        ready: undefined,
        active: 0,
        timer: undefined,
      }
      this.#clients.set(key, entry)
    }
    const held = entry
    this.#hold(held)
    try {
      held.ready ??= held.client.connect().then(() => {})
      await Promise.race([
        held.ready,
        new Promise<never>((_resolve, reject) => {
          const abort = () => reject(signal.reason)
          if (signal.aborted) abort()
          else signal.addEventListener('abort', abort, { once: true })
        }),
      ])
    } catch (error) {
      await this.#drop(key, held)
      throw signal.aborted
        ? new ProviderError(status.DEADLINE_EXCEEDED, 'Telegram 连接超时')
        : translate(error)
    } finally {
      this.#release(key, held)
    }
    return this.#api(key, held)
  }

  async login(
    app: { apiId: number; apiHash: string },
    handlers: LoginHandlers,
    signal: AbortSignal,
  ): Promise<LoggedIn> {
    const client = createClient({ session: '', ...app })
    let wrong = false
    let stopped: unknown
    try {
      await client.connect()
      const user = await client.signInUserWithQrCode(app, {
        qrCode: ({ token, expires }) => {
          handlers.qr(
            `tg://login?token=${Buffer.from(token).toString('base64url')}`,
            expires * 1000,
          )
          return Promise.resolve()
        },
        password: (hint) => handlers.password(hint ?? '', wrong),
        // Only a refused password is asked for again.
        onError: (error) => {
          const name = (error as { errorMessage?: unknown }).errorMessage
          if (name === 'PASSWORD_HASH_INVALID') {
            wrong = true
            return Promise.resolve(false)
          }
          stopped = error
          return Promise.resolve(true)
        },
        abortSignal: signal,
      })
      const session = (client.session as StringSession).save()
      return { credential: { session, ...app }, self: toJson(user) }
    } catch (error) {
      throw translate(stopped ?? error)
    } finally {
      await client.destroy().catch(() => {})
    }
  }

  async close(): Promise<void> {
    const entries = [...this.#clients.values()]
    this.#clients.clear()
    await Promise.all(
      entries.map((entry) => {
        clearTimeout(entry.timer)
        return entry.client.destroy().catch(() => {})
      }),
    )
  }

  #hold(entry: Entry): void {
    entry.active++
    clearTimeout(entry.timer)
    entry.timer = undefined
  }

  #release(key: string, entry: Entry): void {
    entry.active--
    if (entry.active > 0 || this.#clients.get(key) !== entry) return
    entry.timer = setTimeout(() => {
      this.#drop(key, entry).catch(() => {})
    }, IDLE_MS)
    entry.timer.unref()
  }

  async #drop(key: string, entry: Entry): Promise<void> {
    if (this.#clients.get(key) === entry) this.#clients.delete(key)
    clearTimeout(entry.timer)
    await entry.client.destroy().catch(() => {})
  }

  #api(key: string, entry: Entry): TelegramApi {
    const { client } = entry
    const run = async <T>(method: string, request: () => Promise<T>) => {
      this.#hold(entry)
      try {
        return await invoke(method, request)
      } catch (error) {
        // A session Telegram no longer knows is of no further use.
        if (isProviderFailure(error) && error.code === status.UNAUTHENTICATED)
          await this.#drop(key, entry)
        throw error
      } finally {
        this.#release(key, entry)
      }
    }
    const getMessages = (channel: ChannelRef, ids: number[]) =>
      client.invoke(
        new Api.channels.GetMessages({
          channel: inputChannel(channel),
          id: ids.map((id) => new Api.InputMessageID({ id })),
        }),
      )
    /** Chunks of a file, the client held until the last one. */
    const stream = async function* (
      this: MtprotoConnector,
      location: Api.TypeInputFileLocation,
      dc: number,
      signal: AbortSignal,
    ): AsyncGenerator<Uint8Array> {
      this.#hold(entry)
      try {
        yield* client.iterDownload(location, {
          dcId: dc,
          requestSize: CHUNK,
          signal,
        })
      } catch (error) {
        throw translate(error)
      } finally {
        this.#release(key, entry)
      }
    }.bind(this)

    return {
      self: () =>
        run('users.getUsers', async () => {
          const [user] = await client.invoke(
            new Api.users.GetUsers({ id: [new Api.InputUserSelf()] }),
          )
          return toJson(user)
        }),
      resolveUsername: (username) =>
        run('contacts.resolveUsername', async () =>
          toJson(
            await client.invoke(new Api.contacts.ResolveUsername({ username })),
          ),
        ),
      joinedChannels: () =>
        run('messages.getDialogs', async () => {
          const channels: TL[] = []
          for await (const dialog of client.iterDialogs({ limit: MAX_DIALOGS }))
            if (dialog.entity instanceof Api.Channel)
              channels.push(toJson(dialog.entity))
          return channels
        }),
      fullChannel: (channel) =>
        run('channels.getFullChannel', async () =>
          toJson(
            await client.invoke(
              new Api.channels.GetFullChannel({
                channel: inputChannel(channel),
              }),
            ),
          ),
        ),
      messages: (channel, ids) =>
        run('channels.getMessages', async () =>
          toJson(await getMessages(channel, ids)),
        ),
      history: (channel, page) =>
        run('messages.getHistory', async () =>
          toJson(
            await client.invoke(
              new Api.messages.GetHistory({
                peer: inputPeer(channel),
                offsetId: page.offsetId,
                offsetDate: 0,
                addOffset: 0,
                limit: page.limit,
                maxId: 0,
                minId: 0,
                hash: big('0'),
              }),
            ),
          ),
        ),
      customEmoji: (ids) =>
        run('messages.getCustomEmojiDocuments', async () =>
          (
            await client.invoke(
              new Api.messages.GetCustomEmojiDocuments({
                documentId: ids.map(big),
              }),
            )
          ).map(toJson),
        ),
      open: async (target, signal) => {
        if ('emoji' in target) {
          // Read again: a file reference is only good for a while.
          const found = await run(
            'messages.getCustomEmojiDocuments',
            async () => {
              const [document] = await client.invoke(
                new Api.messages.GetCustomEmojiDocuments({
                  documentId: [big(target.emoji)],
                }),
              )
              return locateEmoji(document, target.thumb)
            },
          )
          const { location, dc, ...info } = found
          return { ...info, body: stream(location, dc, signal) }
        }
        if ('photo' in target)
          return {
            mime: 'image/jpeg',
            body: stream(
              new Api.InputPeerPhotoFileLocation({
                peer: inputPeer(target.channel),
                photoId: big(target.photo),
                big: target.big,
              }),
              target.dc,
              signal,
            ),
          }
        // Read again: a file reference is only good for a while.
        const found = await run('channels.getMessages', async () => {
          const result = await getMessages(target.channel, [target.message])
          const messages = 'messages' in result ? result.messages : []
          return locate(
            messages.find((m) => m.id === target.message),
            target,
          )
        })
        const { location, dc, ...info } = found
        return { ...info, body: stream(location, dc, signal) }
      },
    }
  }
}
