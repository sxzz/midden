import type { Logger } from '#log.ts'
import type {
  CheckConnectionResponse,
  Credential,
  DescribeResponse,
  FetchRequest,
  FetchResponse,
  ResolveResponse,
  Resource,
} from './protocol.ts'
import type { Metadata, status } from './rpc.ts'

/** One supported site, called in-process by the core. */
export interface Platform {
  readonly description: DescribeResponse
  resolve: (url: string) => ResolveResponse
  fetch: (req: FetchRequest, signal: AbortSignal) => Promise<FetchResponse>
  /** Turn user-supplied input (e.g. exported cookies) into a credential. */
  prepareCredential: (providerId: string, input: Uint8Array) => Credential
  checkConnection: (
    providerId: string,
    credential: Credential | undefined,
    signal: AbortSignal,
  ) => Promise<CheckConnectionResponse>
  /** Reading who an account follows and who follows it, when supported. */
  relations?: Relations
  /**
   * Other addresses of a media file to download, in order, when its server
   * refuses `url` outright (a 4xx other than 429): smaller renditions of
   * the same image, for one the server will not hand out at full size.
   */
  mediaFallbacks?: (url: string) => string[]
  /**
   * What is still to set up before the platform can have an account (a
   * setting the admin makes), when something is: said where a capture
   * needs an account and there is none.
   */
  setup?: () => string | undefined
  /**
   * Media the platform hands out itself, where a file has no HTTP address
   * to download (Telegram's, read through an account).
   */
  media?: PlatformMedia
  /**
   * Profiles kept by their stable id only: a link naming one by its handle
   * (`ResolveResponse.handle`) is identified before anything is saved.
   */
  identity?: Identity
  /**
   * Articles whose own links name no post (X's `x.com/i/article/<id>`):
   * the post that publishes one, asked through an account of `providerId`.
   */
  articles?: Articles
  /**
   * Short links that say nothing until asked where they lead (Bilibili's
   * `b23.tv/<code>`): read as their target where links come in
   * (`capture/short-links.ts`).
   */
  shortLinks?: ShortLinks
  /**
   * Set when the platform's links are only previewed, never saved: what a
   * save is answered. Checked where every save starts (`capture/submit.ts`);
   * previews do not save and still run.
   */
  previewOnly?: string
  /**
   * What a link sent to the bot in private does: `preview` shows it, with
   * 「收藏」 to save it (unless `previewOnly`), rather than save it at once.
   */
  linkAction?: 'preview'
  /**
   * Providers the platform no longer has, which captures and saved content
   * may still name (Threads read through Instagram accounts until
   * 2026-12): such a source gives way to the one whoever asks would get
   * now, their selection or none (`capture/retired-source.ts`).
   */
  retiredProviders?: readonly string[]
}

export interface Articles {
  providerId: string
  /** The article id of an article's own link; undefined for any other. */
  idOf: (url: string) => string | undefined
  /** The link of the post with this id. */
  postURL: (postId: string) => string
  /**
   * The id of the post that publishes the article, through the account;
   * undefined when the platform names none.
   */
  post: (
    articleId: string,
    credential: Credential,
    signal: AbortSignal,
  ) => Promise<string | undefined>
}

export interface ShortLinks {
  /**
   * The link's normal form, the one it is kept by, when it is one of the
   * platform's short links that needs asking; undefined for any other.
   */
  normal: (url: string) => string | undefined
  /**
   * Where the short link (in its normal form) leads; undefined when it
   * leads nowhere. Needs no account.
   */
  expand: (url: string, signal: AbortSignal) => Promise<string | undefined>
}

/** One of a platform's own media files, to open. */
export interface MediaRequest {
  /** An asset's `source_url` or `thumbnail_url`, which names the file. */
  url: string
  /**
   * The account to read it through (`connections.id`) and its secret;
   * none for `PlatformMedia.public` media.
   */
  connectionId?: string
  credential?: Credential
}

/** A media file opened for download; nothing is read until `body` is. */
export interface OpenedMedia {
  /** Bytes, where the platform states it before sending any. */
  size?: number
  /** The media type the platform states, where the bytes may not tell. */
  mime?: string
  body: AsyncIterable<Uint8Array>
}

export interface PlatformMedia {
  /**
   * The files are anyone's to read (Bilibili's videos): opened without an
   * account. Otherwise through one (Telegram's).
   */
  public?: boolean
  /** Whether an asset's address names media only the platform hands out. */
  handles: (url: string) => boolean
  /**
   * Open the file. A failure that passes (a rate limit, with
   * `retry-after`) is tried again; `NOT_FOUND` says the file is gone.
   */
  open: (req: MediaRequest, signal: AbortSignal) => Promise<OpenedMedia>
}

export interface Identity {
  /** The provider whose account may be asked when the public answer fails. */
  providerId: string
  /** The target of the profile with this stable id. */
  target: (id: string) => ResolveResponse
  /**
   * The stable id of the account that goes by `handle` now. A failure the
   * platform states outright (no such account) is FAILED_PRECONDITION; one
   * that says nothing (a lookup that may fail for an existing account) is
   * UNAVAILABLE, to ask again later. The account is asked only when the
   * public answer fails.
   */
  identify: (
    handle: string,
    signal: AbortSignal,
    /** The account of `providerId`, lent only when called; may be none. */
    account?: () => Credential | undefined,
  ) => Promise<string>
}

/** Who an account follows, or who follows it. */
export type RelationList = 'following' | 'followers'

/** One page of an account's following or followers list. */
export interface RelationsRequest {
  list: RelationList
  /** The account's external id, as its profile entity has it. */
  externalId: string
  /** Empty for the first page. */
  cursor: string
  /**
   * The provider the list is read through: `Relations.publicProviderId`
   * without an account, or `Relations.providerId` with `credential`.
   */
  providerId: string
  credential: Credential | undefined
  /** For what the platform does along the way, such as switching queries. */
  logger: Logger
}

export interface RelationsPage {
  /**
   * Each listed account as a profile fetch of it would describe it, from the
   * list's own user data: graph rooted at the profile, external id canonical.
   */
  accounts: FetchResponse[]
  /** Empty at the end of the list. */
  nextCursor: string
}

export interface Relations {
  /** The provider a protected account's lists are read through, with an account. */
  providerId: string
  /** The provider a public account's lists are read through, without one. */
  publicProviderId: string
  /**
   * Pointer into the profile entity's data at whether the account is
   * protected. Only `false` there sends its lists to the public provider.
   */
  protectedPath: string
  /** Pointers into the profile entity's data at each list's size. */
  counts: Record<RelationList, string>
  list: (req: RelationsRequest, signal: AbortSignal) => Promise<RelationsPage>
  /**
   * The rendition of a listed account's image (avatar, banner) to download,
   * as a capture of the profile itself would keep it, so the two compare
   * equal: the address, its immutable key and its thumbnail. Given the
   * resource as the list has it, or as stored (address, kind, purpose)
   * for images saved before they were downloaded. Absent: as listed.
   */
  listedMedia?: (resource: Resource) => Resource
}

/**
 * Trailer on a failure caused by a rate limit (HTTP 429, X's error 88,
 * Instagram's "please wait"): the job waits for the limit's end rather than
 * count the failure as an attempt (`#capture/rate-limits.ts`).
 */
export const rateLimitedKey = 'rate-limited'

/**
 * Trailer on a media failure that says the account is busy with other
 * downloads of ours (Telegram reads a few large files at a time): the
 * download waits its turn rather than count the failure as an attempt.
 */
export const busyKey = 'busy'

/** Errors platform code raises on purpose, with a status the core classifies. */
export interface ProviderFailure extends Error {
  code: status
  metadata: Metadata
}

export function isProviderFailure(error: unknown): error is ProviderFailure {
  return (
    error instanceof Error &&
    typeof (error as Partial<ProviderFailure>).code === 'number' &&
    typeof (error as Partial<ProviderFailure>).metadata?.get === 'function'
  )
}

// Upper bound for one platform call, on top of the job's own timeout.
const CALL_TIMEOUT = 40_000

/**
 * Run a platform call with its own deadline. Unexpected errors are replaced
 * by a generic failure so upstream details never reach users or logs as
 * messages.
 */
export async function guard<T>(
  signal: AbortSignal,
  failure: (code: status, message: string) => ProviderFailure,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT)])
  try {
    return await run(combined)
  } catch (error) {
    if (isProviderFailure(error)) throw error
    throw failure(
      combined.aborted ? 4 /* DEADLINE_EXCEEDED */ : 14 /* UNAVAILABLE */,
      '平台请求失败',
    )
  }
}
