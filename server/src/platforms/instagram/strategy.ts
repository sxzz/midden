import { Buffer } from 'node:buffer'
import { pastCutoff, recordPinnedPosts } from '../listing.ts'
import { rateLimitedKey } from '../platform.ts'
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
import { InstagramClient, mediaId, type Node } from './client.ts'
import {
  attachMentions,
  compactPost,
  postResult,
  profileResult,
  timestamp,
} from './entities.ts'
import { credentialRequired, ProviderError } from './errors.ts'
import { shortcodeFromPk } from './resolve.ts'
import type { SessionCredential } from './credential.ts'

/**
 * A post pinned to the top of the profile's grid. The feed marks it with the
 * accounts it is pinned for.
 */
function isPinned(item: Node, userId: string): boolean {
  const ids = item.timeline_pinned_user_ids
  return (
    (Array.isArray(ids) &&
      ids.some((value: unknown) => String(value) === userId)) ||
    item.is_pinned === true
  )
}

const rethrow = (error: unknown): never => {
  throw error
}
/**
 * Instagram answers 404 for the post or account asked about when it is
 * gone: say so to the core, which waits for a second answer to agree.
 */
function gone(message: string) {
  return (error: unknown): never => {
    if (error instanceof ProviderError && error.code === status.NOT_FOUND) {
      error.message = message
      error.metadata.set('source-state', 'deleted')
    }
    throw error
  }
}

interface Cursor {
  user: string
  mode: 'session'
  cursor: string
}
function continuation(raw: string, id: string): Cursor | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      raw.length > 4096 ||
      value.user !== id ||
      value.mode !== 'session' ||
      typeof value.cursor !== 'string' ||
      !value.cursor ||
      value.cursor.length > 3000
    )
      throw new Error()
    return value
  } catch {
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      'Instagram 列表已变化，请从主页链接重新开始',
    )
  }
}
/** `capture.prefetch/1` hands back at most 64 KiB. */
const MAX_PREFETCH = 64 << 10
/** A listed copy older than this is read again. */
const PREFETCH_TTL = 60 * 60_000

/**
 * A post as the profile's timeline listed it: enough to build it without
 * asking (`postResult`), handed back once to the capture the listing made.
 */
interface Prefetch {
  v: 1
  /** The account that read it; no other capture may settle for it. */
  connection: string
  observed_at: string
  source_url: string
  node: Node
}

export class CaptureStrategy {
  private fetcher: typeof fetch
  private now: () => number
  constructor(fetcher: typeof fetch = fetch, now = Date.now) {
    this.fetcher = fetcher
    this.now = now
  }

  /**
   * The copy of a listed post its capture gets: whole when it fits, else
   * compacted (`compactPost`), else, with its own author instead of the
   * profile's fuller one, none at all when even that is too large; such a
   * post is then read on its own.
   */
  private prefetch(
    req: FetchRequest,
    user: Node,
    item: Node,
    sourceUrl: string,
  ): Buffer | undefined {
    const author = item.user ?? item.owner
    // The profile response describes its own author more fully.
    const own = String(author?.pk ?? author?.id) === String(user.pk ?? user.id)
    const merged = own ? { ...item, user: { ...author, ...user } } : item
    for (const node of [merged, compactPost(merged), compactPost(item)]) {
      const body = Buffer.from(
        JSON.stringify({
          v: 1,
          connection: req.connectionId,
          observed_at: new Date(this.now()).toISOString(),
          source_url: sourceUrl,
          node,
        } satisfies Prefetch),
      )
      if (body.length <= MAX_PREFETCH) return body
    }
  }

  /** The post its listing handed over, for the capture the listing made. */
  private listedPost(req: FetchRequest): FetchResponse | undefined {
    if (!req.automatic || req.kind !== 'post' || !req.prefetch.length) return
    let listed: Prefetch
    try {
      listed = JSON.parse(Buffer.from(req.prefetch).toString('utf8'))
    } catch {
      return
    }
    if (
      listed?.v !== 1 ||
      listed.connection !== req.connectionId ||
      !listed.node ||
      mediaId(listed.node) !== req.externalId ||
      !(this.now() - Date.parse(listed.observed_at) < PREFETCH_TTL)
    )
      return
    try {
      const result = postResult(
        listed.node,
        req.externalId,
        Visibility.VISIBILITY_PRIVATE,
      )
      result.providerId = req.providerId
      result.textSource = 'instagram-session'
      result.sourceResponses = [
        SourceResponse.fromPartial({
          body: Buffer.from(JSON.stringify(listed.node)),
          contentType: 'application/json',
          sourceUrl: listed.source_url,
          visibility: Visibility.VISIBILITY_PRIVATE,
        }),
      ]
      return result
    } catch {
      // Whatever the listing lacks, the post's own response decides.
    }
  }

  async fetch(
    req: FetchRequest,
    signal: AbortSignal,
    credential?: SessionCredential,
  ): Promise<FetchResponse> {
    if (req.pageCursor && (req.kind !== 'profile' || req.automatic))
      throw new ProviderError(status.INVALID_ARGUMENT, '翻页信息无效')
    if (signal.aborted)
      throw new ProviderError(status.DEADLINE_EXCEEDED, 'Instagram 请求被中断')
    // As listed, a post needs no account, so a page's posts do not wait for
    // one another on it.
    const listed = this.listedPost(req)
    if (listed) return listed
    if (!credential) {
      if (req.credentialDeferred) credentialRequired()
      throw new ProviderError(
        status.FAILED_PRECONDITION,
        'Instagram 需要登录，请在采集账号中选择 Instagram 账号后重试',
      )
    }
    const client = new InstagramClient(signal, credential, this.fetcher)
    let result: FetchResponse
    if (req.kind === 'post') {
      const node = await client.post(req.externalId).catch(gone('原帖已删除'))
      result = postResult(node, req.externalId, Visibility.VISIBILITY_PRIVATE)
      const author = node.user ?? node.owner
      if (author?.pk || author?.id) {
        try {
          const user = await client.profile(String(author.pk ?? author.id))
          const profile = profileResult(
            user,
            String(user.pk ?? user.id),
            Visibility.VISIBILITY_PRIVATE,
          )
          const entity = result.graph!.entities.find(
            (entity) => entity.key === 'author',
          )
          if (entity) {
            const offset = result.resources.length
            entity.dataJson = profile.graph!.entities[0]!.dataJson
            entity.resourceIndices =
              profile.graph!.entities[0]!.resourceIndices.map((i) => i + offset)
            result.resources.push(...profile.resources)
          }
        } catch (error) {
          if (signal.aborted)
            throw new ProviderError(
              status.DEADLINE_EXCEEDED,
              'Instagram 请求被中断',
            )
          // Keep the post's captured author when separate account metadata is unavailable.
          recovered(error)
        }
      }
    } else {
      // Asked by its id, an account not found no longer exists; a handle
      // may only have been renamed.
      const user = await client
        .profile(req.externalId)
        .catch(/^\d+$/.test(req.externalId) ? gone('账号已不存在') : rethrow)
      result = profileResult(
        user,
        req.externalId,
        Visibility.VISIBILITY_PRIVATE,
      )
      const cursor = continuation(
        req.pageCursor,
        result.canonicalTarget!.externalId,
      )
      result.maxBatchSize = 1000
      if (!req.automatic)
        await this.timeline(
          result,
          user,
          client,
          cursor?.cursor ?? '',
          req.pageSize || 100,
          req,
        )
    }
    if (!req.automatic) attachMentions(result, result.text)
    result.providerId = req.providerId
    result.textSource = 'instagram-session'
    result.sourceResponses = client.sources.map((source) =>
      SourceResponse.fromPartial(source),
    )
    let bytes = 0
    result.sourceResponses = result.sourceResponses.filter((source, index) => {
      bytes += source.body.length
      if (index < 16 && bytes <= 4 << 20) return true
      result.incomplete = true
      if (!result.warnings.includes('部分 Instagram 原始响应超出保存限制。'))
        result.warnings.push('部分 Instagram 原始响应超出保存限制。')
      return false
    })
    return result
  }

  private async timeline(
    result: FetchResponse,
    user: Node,
    client: InstagramClient,
    cursor: string,
    size: number,
    req: FetchRequest,
  ): Promise<void> {
    const id = result.canonicalTarget!.externalId
    const target = Math.min(size, 100)
    const seen = new Set<string>()
    const members = new Map<string, Node>()
    let next = cursor
    for (let pages = 0; pages < 12; pages++) {
      if (seen.has(next)) {
        next = ''
        break
      }
      seen.add(next)
      try {
        const page = await client.page(user, next, target)
        if (
          page.items.length > 200 ||
          page.items.some((item) => !item || !/^\d+$/.test(mediaId(item)))
        )
          throw new ProviderError(
            status.UNAVAILABLE,
            'Instagram 时间线数据无效',
          )
        // Pinned posts lead the first page. They are all there once a post
        // that is not pinned follows them, or the timeline ends; a short page
        // of pinned posts only may leave some out, so it cannot tell.
        if (!pages && !cursor) {
          const pinned = page.items.filter((item) => isPinned(item, id))
          if (pinned.length < page.items.length || !page.next)
            recordPinnedPosts(result, pinned.map(mediaId))
        }
        const listed: RelatedTarget[] = []
        const sourceUrl = client.sources.at(-1)?.sourceUrl ?? ''
        for (const item of page.items) {
          const postId = mediaId(item)
          members.set(postId, item)
          if (members.size > 200)
            throw new ProviderError(
              status.RESOURCE_EXHAUSTED,
              'Instagram 时间线超出单次翻页上限',
            )
          const url = `https://www.instagram.com/p/${shortcodeFromPk(postId)}/`
          const publishedAt = timestamp(
            item.taken_at ?? item.taken_at_timestamp,
          )
          // No reposts on a profile's grid: a post is listed when published.
          const entry = { listedAt: publishedAt, pinned: isPinned(item, id) }
          listed.push(RelatedTarget.fromPartial(entry))
          if (result.relatedTargets.every((target) => target.url !== url))
            result.relatedTargets.push(
              RelatedTarget.fromPartial({
                url,
                publishedAt,
                ...entry,
                mediaTypes: [
                  ...new Set<string>(
                    (item.carousel_media || [item]).map((media: any) =>
                      media.media_type === 2 || media.video_versions?.length
                        ? 'video'
                        : 'image',
                    ),
                  ),
                ],
                postType: 'post',
                updatedAt:
                  timestamp(item.caption?.edited_at ?? item.edited_at) ||
                  timestamp(item.taken_at ?? item.taken_at_timestamp),
                prefetch: this.prefetch(req, user, item, sourceUrl),
              }),
            )
        }
        next = page.next
        if (!next || members.size >= target) break
        // Past the date cutoff the rest is older still; the cursor stays.
        if (req.since && pastCutoff(listed, req.since)) break
        if (pages === 11) {
          result.incomplete = true
          result.warnings.push('已达单次 Instagram 翻页上限。')
        }
      } catch (error) {
        if (
          error instanceof ProviderError &&
          error.metadata.get('credential-required').length
        )
          throw error
        if (
          client.signal.aborted ||
          (error instanceof ProviderError &&
            error.code === status.INVALID_ARGUMENT)
        )
          throw error
        // A rate limit before any post was read: the job waits for its end
        // and reads them whole (`capture/rate-limits.ts`).
        if (
          !members.size &&
          error instanceof ProviderError &&
          error.metadata.get(rateLimitedKey)[0] === '1'
        )
          throw error
        result.incomplete = true
        result.interrupted = true
        if (error instanceof Error) result.interruption = error
        result.warnings.push(
          error instanceof ProviderError || isSessionProxyError(error)
            ? error.message
            : 'Instagram 时间线读取失败。',
        )
        recovered(error)
        break
      }
    }
    if (next)
      result.nextPageCursor = JSON.stringify({
        user: id,
        mode: 'session',
        cursor: next,
      })
  }
}
