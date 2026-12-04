import { Buffer } from 'node:buffer'
import { shortcodeFromPk } from '../instagram/resolve.ts'
import { pastCutoff, recordPinnedPosts } from '../listing.ts'
import {
  RelatedTarget,
  SourceResponse,
  Visibility,
  type FetchRequest,
  type FetchResponse,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { isSessionProxyError } from '../session-proxy.ts'
import { recovered } from '../upstream.ts'
import { ThreadsAccount } from './account.ts'
import {
  listedRow,
  mediaTypes,
  postId,
  postLink,
  postResult,
  postType,
  profileResult,
  referencePost,
  type Listed,
  type Node,
} from './entities.ts'
import { gone, isRateLimited, loginNeeded, ProviderError } from './errors.ts'
import { ThreadsWeb, type PostPage } from './web.ts'
import type { SessionCredential } from '../instagram/credential.ts'

export const PUBLIC_PROVIDER = 'threads-web'
/** Instagram's: Threads reads through the Instagram accounts. */
export const SESSION_PROVIDER = 'instagram-session'

// A listed post stands in for the post's own page while it is this fresh.
const PREFETCH_TTL = 60 * 60_000
const MAX_PREFETCH = 64 << 10
const PAGE_SIZE = 25
const MAX_PAGES = 8
const MAX_MEMBERS = 200

/** What a timeline row said of a post, handed back to its capture. */
interface Prefetch {
  source: string
  observed_at: string
  source_url: string
  post: Node
  continuation: Node[]
}

// Fields a listed post has that say nothing: they would only crowd out
// posts from the 64 KiB a prefetch may take.
function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prune)
  if (!value || typeof value !== 'object') return value
  const out: Node = {}
  for (const [key, item] of Object.entries(value))
    if (item !== null && item !== undefined) out[key] = prune(item)
  return out
}

function encodePrefetch(value: Prefetch): Buffer | undefined {
  const body = Buffer.from(JSON.stringify(prune(value)))
  return body.length <= MAX_PREFETCH ? body : undefined
}

function decodePrefetch(body: Uint8Array): Prefetch | undefined {
  if (!body.length) return
  try {
    const value = JSON.parse(Buffer.from(body).toString())
    return value && typeof value === 'object' && value.post ? value : undefined
  } catch {
    return
  }
}

interface Cursor {
  user: string
  mode: 'web' | 'session'
  cursor: string
}
function continuation(raw: string, id: string): Cursor | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      raw.length > 4096 ||
      value.user !== id ||
      !['web', 'session'].includes(value.mode) ||
      typeof value.cursor !== 'string' ||
      !value.cursor
    )
      throw new Error()
    return value
  } catch {
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      'Threads 列表已变化，请从主页链接重新开始',
    )
  }
}

// Read from the request: a fetch may fail before `continuation()` checks it.
function isWebCursor(raw: string): boolean {
  try {
    return JSON.parse(raw).mode === 'web'
  } catch {
    return false
  }
}

/** The client a fetch reads with: without an account, or with one. */
type Reader =
  | { mode: 'web'; client: ThreadsWeb }
  | { mode: 'session'; client: ThreadsAccount }

export class CaptureStrategy {
  private fetcher: typeof fetch
  private now: () => number
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now) {
    this.fetcher = fetcher
    this.now = now
  }

  async fetch(
    req: FetchRequest,
    signal: AbortSignal,
    credential?: SessionCredential,
  ): Promise<FetchResponse> {
    if (req.pageCursor && (req.kind !== 'profile' || req.automatic))
      throw new ProviderError(status.INVALID_ARGUMENT, '翻页信息无效')
    // With an account at hand the anonymous read already failed (the core
    // lends it only then): read with it.
    const reader: Reader = credential
      ? {
          mode: 'session',
          client: new ThreadsAccount(signal, credential, this.fetcher),
        }
      : { mode: 'web', client: new ThreadsWeb(signal, this.fetcher) }
    // An account to fall back on: the core holds it back until asked.
    const deferred = !credential && req.credentialDeferred
    const provider = credential ? SESSION_PROVIDER : req.providerId
    let result: FetchResponse
    try {
      result =
        req.kind === 'post'
          ? await this.post(req, reader, deferred, provider)
          : await this.profile(req, reader, deferred)
    } catch (error) {
      throw reader.mode === 'web'
        ? anonymousFailure(error, deferred, isWebCursor(req.pageCursor))
        : error
    }
    result.providerId = provider
    result.textSource = provider
    if (!result.sourceResponses.length)
      result.sourceResponses = reader.client.sources.map((source) =>
        SourceResponse.fromPartial(source),
      )
    return result
  }

  private async post(
    req: FetchRequest,
    reader: Reader,
    deferred: boolean,
    provider: string,
  ): Promise<FetchResponse> {
    const visibility =
      reader.mode === 'web'
        ? Visibility.VISIBILITY_PUBLIC
        : Visibility.VISIBILITY_PRIVATE
    const options = { explicit: !req.automatic, provider }
    const listed = this.listed(req, reader.mode)
    if (listed) {
      try {
        const result = postResult(
          { post: listed.post, above: [], continuation: listed.continuation },
          req.externalId,
          visibility,
          options,
        )
        result.sourceResponses = [
          SourceResponse.fromPartial({
            body: Buffer.from(JSON.stringify(listed.post)),
            contentType: 'application/json',
            sourceUrl: listed.source_url,
            visibility,
          }),
        ]
        return result
      } catch {
        // Whatever the listing lacks, the post's own page decides.
      }
    }
    let page: PostPage
    if (reader.mode === 'web') {
      try {
        page = await reader.client.post(shortcodeFromPk(req.externalId))
      } catch (error) {
        // Logged out, Threads says only that it will not show the post:
        // gone, or hidden from visitors. An account tells them apart.
        if (
          deferred &&
          error instanceof ProviderError &&
          error.code === status.NOT_FOUND
        )
          throw loginNeeded(true)
        throw error
      }
    } else page = await reader.client.post(req.externalId)
    return postResult(page, req.externalId, visibility, options)
  }

  /** The listing's copy of the post, for a capture the listing created. */
  private listed(
    req: FetchRequest,
    mode: Reader['mode'],
  ): Prefetch | undefined {
    const listed = req.automatic ? decodePrefetch(req.prefetch) : undefined
    if (
      !listed ||
      listed.source !== mode ||
      postId(listed.post) !== req.externalId ||
      !(this.now() - Date.parse(listed.observed_at) < PREFETCH_TTL)
    )
      return
    return listed
  }

  private async profile(
    req: FetchRequest,
    reader: Reader,
    deferred: boolean,
  ): Promise<FetchResponse> {
    let user: Node
    let visibility: Visibility
    if (reader.mode === 'web') {
      visibility = Visibility.VISIBILITY_PUBLIC
      let id = req.externalId
      if (id.startsWith('handle:')) {
        const found = await reader.client.userByName(id.slice(7))
        // A handle nobody goes by may only have been renamed: not gone.
        if (!found?.pk && !found?.id)
          throw new ProviderError(
            status.NOT_FOUND,
            '没有使用这个用户名的 Threads 账号',
          )
        id = String(found.pk ?? found.id)
      }
      const found = await reader.client.profile(id)
      if (!found) throw gone('账号已不存在')
      user = found
      // A 0 from the query is not to be trusted: the page decides, and
      // without it the count is unknown.
      if (user.follower_count === 0)
        user = {
          ...user,
          follower_count: await reader.client.pageFollowers(
            String(user.username),
            id,
          ),
        }
    } else {
      visibility = Visibility.VISIBILITY_PRIVATE
      user = await reader.client.user(req.externalId).catch((error) => {
        if (
          /^\d+$/.test(req.externalId) &&
          error instanceof ProviderError &&
          error.code === status.NOT_FOUND
        )
          throw gone('账号已不存在')
        throw error
      })
    }
    const result = profileResult(user, req.externalId, visibility)
    if (req.automatic) return result
    result.maxBatchSize = 1000
    const id = result.canonicalTarget!.externalId
    const cursor = continuation(req.pageCursor, id)
    // A page of one source means nothing to the other. An account's walk
    // goes on with the account; an anonymous one waits out a limit rather
    // than move to the account, which would start it over.
    if (cursor && cursor.mode !== reader.mode) {
      if (reader.mode === 'web') throw loginNeeded(deferred)
      throw new ProviderError(
        status.FAILED_PRECONDITION,
        'Threads 列表已变化，请从主页链接重新开始',
      )
    }
    // A private account shows visitors no posts.
    if (reader.mode === 'web' && user.text_post_app_is_private === true) {
      if (deferred) throw loginNeeded(true)
      result.incomplete = true
      result.warnings.push('私密账号的动态需要登录读取。')
      return result
    }
    await this.timeline(result, reader, cursor?.cursor ?? '', req, deferred)
    return result
  }

  private async timeline(
    result: FetchResponse,
    reader: Reader,
    cursor: string,
    req: FetchRequest,
    deferred: boolean,
  ): Promise<void> {
    const id = result.canonicalTarget!.externalId
    const target = Math.min(req.pageSize || 100, MAX_MEMBERS)
    const seen = new Set<string>()
    let members = 0
    let next = cursor
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      if (seen.has(next)) {
        next = ''
        break
      }
      seen.add(next)
      try {
        const page = await reader.client.timeline(id, next, PAGE_SIZE)
        const rows = page.rows
          .map((row) => listedRow(row, id))
          .filter((row): row is Listed => !!row)
        // Pinned posts lead the first page; all are there once a post that
        // is not pinned follows them, or the timeline ends.
        if (!pages && !cursor) {
          const pinned = rows.filter((row) => row.pinned)
          if (pinned.length < rows.length || !page.next)
            recordPinnedPosts(
              result,
              pinned.map((row) => postId(row.post)),
            )
        }
        const listed: RelatedTarget[] = []
        for (const row of rows) {
          members++
          if (members > MAX_MEMBERS)
            throw new ProviderError(
              status.RESOURCE_EXHAUSTED,
              'Threads 时间线超出单次翻页上限',
            )
          listed.push(this.list(result, row, reader.mode))
        }
        next = page.next
        if (!next || members >= target) break
        // Past the date cutoff the rest is older still; the cursor stays.
        if (req.since && pastCutoff(listed, req.since)) break
        if (pages === MAX_PAGES - 1) {
          result.incomplete = true
          result.warnings.push('已达单次 Threads 翻页上限。')
        }
      } catch (error) {
        if (
          error instanceof ProviderError &&
          error.code === status.INVALID_ARGUMENT
        )
          throw error
        if (reader.client.signal.aborted) throw error
        // Before any post was read: the anonymous reader passes it to the
        // account, if any; otherwise the job waits for the limit's end.
        if (!members) {
          if (deferred && !cursor && isRateLimited(error))
            throw loginNeeded(true)
          if (isRateLimited(error)) throw error
        }
        result.incomplete = true
        result.interrupted = true
        if (error instanceof Error) result.interruption = error
        result.warnings.push(
          error instanceof ProviderError || isSessionProxyError(error)
            ? error.message
            : 'Threads 时间线读取失败。',
        )
        recovered(error)
        break
      }
    }
    if (next)
      result.nextPageCursor = JSON.stringify({
        user: id,
        mode: reader.mode,
        cursor: next,
      })
  }

  /** One timeline row as the listing's target, and what it says. */
  private list(
    result: FetchResponse,
    row: Listed,
    mode: Reader['mode'],
  ): RelatedTarget {
    const url = postLink(row.post)
    const publishedAt = new Date(
      (Number(row.post.taken_at) || 0) * 1000,
    ).toISOString()
    const entry = {
      url,
      publishedAt: Number(row.post.taken_at) > 0 ? publishedAt : '',
      listedAt: row.listedAt,
      pinned: row.pinned,
      mediaTypes: mediaTypes(row.post),
      postType: postType(row),
      updatedAt: Number(row.post.taken_at) > 0 ? publishedAt : '',
      prefetch: row.repost
        ? undefined
        : encodePrefetch({
            source: mode,
            observed_at: new Date(this.now()).toISOString(),
            source_url: `https://www.threads.com/@${row.post.user?.username ?? ''}`,
            post: row.post,
            continuation: row.continuation,
          }),
    }
    const existing = result.relatedTargets.find((t) => t.url === url)
    if (existing) {
      // A post listed twice keeps its first place; pinned there, it stays so.
      existing.pinned ||= row.pinned
      return existing
    }
    const target = RelatedTarget.fromPartial(entry)
    result.relatedTargets.push(target)
    // The account reposted it: say so in the profile's graph, as on X.
    if (row.repost)
      referencePost(result, result.graph!.root, row.post, 'reposted')
    return target
  }
}

/**
 * What an anonymous failure says to the core: a post or account the web
 * will not show is the account's to read when there is one to lend, else
 * needs one; a limit with an account to fall back on goes to it, except on
 * a page of an anonymous walk, which the account could not go on with.
 */
function anonymousFailure(
  error: unknown,
  deferred: boolean,
  webCursor: boolean,
): unknown {
  if (!(error instanceof ProviderError)) return error
  if (error.code === status.PERMISSION_DENIED && error.message === 'login')
    return loginNeeded(deferred)
  if (deferred && !webCursor && isRateLimited(error)) return loginNeeded(true)
  return error
}
