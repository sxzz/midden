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
import { gone, isRateLimited, ProviderError } from './errors.ts'
import { ThreadsWeb } from './web.ts'
import type { SessionCredential } from './credential.ts'

/** A threads.com account's (`credential.ts`), the only way Threads reads. */
export const SESSION_PROVIDER = 'threads-session'
/**
 * The sources Threads read through until 2026-12, which captures and saved
 * content made then still name (`Platform.retiredProviders`): without an
 * account, and the Instagram account's.
 */
export const RETIRED_PROVIDERS = ['threads-web', 'instagram-session']

// A listed post stands in for the post's own page while it is this fresh.
const PREFETCH_TTL = 60 * 60_000
const MAX_PREFETCH = 64 << 10
const PAGE_SIZE = 25
const MAX_PAGES = 8
const MAX_MEMBERS = 200

/**
 * What a timeline row said of a post, handed back to its capture. Rows read
 * without an account (`source: 'web'`, before 2026-12) are not used: the
 * post's page is read again with the account.
 */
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

/**
 * Where a timeline walk goes on: the web's cursor (`mode: 'web'`, read with
 * the account or, before 2026-12, without one: the same query's). One of
 * the Instagram app's (`mode: 'session'`, before 2026-12) means nothing to
 * the web: the walk starts over, listing what it saved already again.
 */
function continuation(raw: string, id: string): string {
  if (!raw) return ''
  try {
    const value = JSON.parse(raw)
    if (
      raw.length > 4096 ||
      value.user !== id ||
      !['web', 'session'].includes(value.mode) ||
      typeof value.cursor !== 'string' ||
      !value.cursor
    )
      throw new Error('invalid cursor')
    return value.mode === 'web' ? value.cursor : ''
  } catch {
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      'Threads 列表已变化，请从主页链接重新开始',
    )
  }
}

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
    credential: SessionCredential,
  ): Promise<FetchResponse> {
    if (req.pageCursor && (req.kind !== 'profile' || req.automatic))
      throw new ProviderError(status.INVALID_ARGUMENT, '翻页信息无效')
    const client = new ThreadsWeb(signal, credential, this.fetcher)
    const result =
      req.kind === 'post'
        ? await this.post(req, client)
        : await this.profile(req, client)
    result.providerId = SESSION_PROVIDER
    result.textSource = SESSION_PROVIDER
    if (!result.sourceResponses.length)
      result.sourceResponses = client.sources.map((source) =>
        SourceResponse.fromPartial(source),
      )
    return result
  }

  private async post(
    req: FetchRequest,
    client: ThreadsWeb,
  ): Promise<FetchResponse> {
    const visibility = Visibility.VISIBILITY_PRIVATE
    const options = { explicit: !req.automatic, provider: SESSION_PROVIDER }
    const listed = this.listed(req)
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
    const page = await client.post(shortcodeFromPk(req.externalId))
    return postResult(page, req.externalId, visibility, options)
  }

  /** The listing's copy of the post, for a capture the listing created. */
  private listed(req: FetchRequest): Prefetch | undefined {
    const listed = req.automatic ? decodePrefetch(req.prefetch) : undefined
    if (
      !listed ||
      listed.source !== 'session' ||
      postId(listed.post) !== req.externalId ||
      !(this.now() - Date.parse(listed.observed_at) < PREFETCH_TTL)
    )
      return
    return listed
  }

  private async profile(
    req: FetchRequest,
    client: ThreadsWeb,
  ): Promise<FetchResponse> {
    let id = req.externalId
    if (id.startsWith('handle:')) {
      const found = await client.userByName(id.slice(7))
      // A handle nobody goes by may only have been renamed: not gone.
      if (!found?.pk && !found?.id)
        throw new ProviderError(
          status.NOT_FOUND,
          '没有使用这个用户名的 Threads 账号',
        )
      id = String(found.pk ?? found.id)
    }
    const user = await client.profile(id)
    if (!user) throw gone('账号已不存在')
    const result = profileResult(
      user,
      req.externalId,
      Visibility.VISIBILITY_PRIVATE,
    )
    if (req.automatic) return result
    result.maxBatchSize = 1000
    const cursor = continuation(
      req.pageCursor,
      result.canonicalTarget!.externalId,
    )
    await this.timeline(result, client, cursor, req)
    return result
  }

  private async timeline(
    result: FetchResponse,
    client: ThreadsWeb,
    cursor: string,
    req: FetchRequest,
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
        const page = await client.timeline(id, next, PAGE_SIZE)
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
          listed.push(this.list(result, row))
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
        if (client.signal.aborted) throw error
        // A limit before any post was read: the job waits for its end and
        // reads them whole (`capture/rate-limits.ts`). After some, the part
        // read is interrupted, and the core reads it again after the wait.
        if (!members && isRateLimited(error)) throw error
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
        mode: 'web',
        cursor: next,
      })
  }

  /** One timeline row as the listing's target, and what it says. */
  private list(result: FetchResponse, row: Listed): RelatedTarget {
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
            source: 'session',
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
