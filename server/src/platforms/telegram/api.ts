import type { SessionCredential } from './credential.ts'

/**
 * What Telegram capture needs of MTProto, and nothing of the library that
 * speaks it: `mtproto.ts` implements it on teleproto, tests on fixtures.
 *
 * Results are TL objects as plain JSON, shaped as Telegram's schema names
 * them: each with its `className` (`Message`, `Channel`, `PeerChannel`),
 * fields in camelCase, 64-bit numbers as decimal strings, bytes as base64
 * strings, absent fields left out. They are kept as the capture's raw
 * responses.
 */
export type TL = Record<string, any>

/** A channel as requests name it: its id and the account's hash for it. */
export interface ChannelRef {
  id: string
  accessHash: string
}

/** One file to download: a message's media, or a channel's photo. */
export type MediaTarget =
  | {
      channel: ChannelRef
      message: number
      /** The photo's or document's id, as listed. */
      file: string
      /** A thumbnail's type (`m`, `x`) rather than the file itself. */
      thumb?: string
    }
  | {
      channel: ChannelRef
      /** The channel photo's id. */
      photo: string
      /** The data centre that holds it, as the channel names it. */
      dc: number
      /** The full size rather than the small one. */
      big: boolean
    }
  | {
      /**
       * A custom emoji's document id: any account may read it, whatever
       * channel used it.
       */
      emoji: string
      /** A thumbnail's type rather than the file itself. */
      thumb?: string
    }

/** A file opened for download; nothing is read until `body` is. */
export interface OpenedMedia {
  /** Bytes, as Telegram states it. */
  size?: number
  /** As Telegram states it; a photo is a JPEG. */
  mime?: string
  body: AsyncIterable<Uint8Array>
}

/** MTProto as one signed-in account. Errors are `ProviderError`s. */
export interface TelegramApi {
  /** The account itself: a `User`. */
  self: () => Promise<TL>
  /** `contacts.resolveUsername`: `contacts.ResolvedPeer`. */
  resolveUsername: (username: string) => Promise<TL>
  /**
   * The channels the account is in, from its dialogs: each a `Channel`.
   * How a private channel known by its id alone is found.
   */
  joinedChannels: () => Promise<TL[]>
  /** `channels.getFullChannel`: `messages.ChatFull`. */
  fullChannel: (channel: ChannelRef) => Promise<TL>
  /** `channels.getMessages`: `messages.ChannelMessages`. */
  messages: (channel: ChannelRef, ids: number[]) => Promise<TL>
  /**
   * `messages.getHistory`, newest first, from before `offsetId` (0: from
   * the newest): `messages.ChannelMessages`.
   */
  history: (
    channel: ChannelRef,
    page: { offsetId: number; limit: number },
  ) => Promise<TL>
  /**
   * `messages.getCustomEmojiDocuments`: the `Document`s of custom emoji,
   * by id (at most 200).
   */
  customEmoji: (ids: string[]) => Promise<TL[]>
  /**
   * Open a file. The message (or the emoji's document) is read again for a
   * valid file reference.
   */
  open: (target: MediaTarget, signal: AbortSignal) => Promise<OpenedMedia>
}

/** A step of signing in by QR code, as the login shows it. */
export interface LoginHandlers {
  /**
   * A token to show as a QR code (`tg://login?token=…`), good until
   * `expiresAt` (epoch ms); called again with each new one.
   */
  qr: (url: string, expiresAt: number) => void
  /**
   * The account has two-step verification: resolve with its password.
   * Called again, with `wrong`, after a password Telegram refused.
   */
  password: (hint: string, wrong: boolean) => Promise<string>
}

/** The account a login signed in. */
export interface LoggedIn {
  credential: SessionCredential
  /** The account: a `User`. */
  self: TL
}

/** Where the accounts' MTProto clients come from. */
export interface TelegramConnector {
  /**
   * The client of an account, connected; kept for a while between uses.
   * `key` names the account (its `connections.id`) for rate limits.
   */
  connect: (
    credential: SessionCredential,
    signal: AbortSignal,
  ) => Promise<TelegramApi>
  /**
   * Sign an account in by QR code as this application. Rejects when the
   * signal aborts.
   */
  login: (
    app: { apiId: number; apiHash: string },
    handlers: LoginHandlers,
    signal: AbortSignal,
  ) => Promise<LoggedIn>
  /** Disconnect every client. */
  close: () => Promise<void>
}
