import { Buffer } from 'node:buffer'
import { taggedUsers } from '../photo-tags.ts'
import { rateLimitedKey } from '../platform.ts'
import {
  FetchResponse,
  ResolveResponse,
  Visibility,
  type ObjectRef,
  type SourceResponse,
} from '../protocol.ts'
import { Metadata, status } from '../rpc.ts'
import { upstream } from '../upstream.ts'
import { normalizeArticle } from './article.ts'
import { attachEntities, attachMentions, referencePost } from './entities.ts'
import { externalMedia } from './external.ts'
import { postURL } from './links.ts'
import { postPoll } from './poll.ts'
import { mediaThumbnail } from './thumbnails.ts'
import { videoVariants } from './variants.ts'
import { verifyPublic } from './verification.ts'
import type { ExternalMedia, PhotoTags } from '@midden/shared'

export class ProviderError extends Error {
  metadata = new Metadata()
  code: status
  /** The source answered 429 (or X's error 88). */
  rateLimited = false
  /** The source answered 404 for the thing asked about. */
  notFound = false
  /**
   * Asked by handle, FxTwitter found no such account and said nothing more.
   * It answers so for accounts that exist too (see `fetchPublicProfile`).
   */
  handleMiss = false
  /** The public API answered with a protected author's post it may not keep. */
  protectedPost = false
  /**
   * What the source said beyond the message, for the logs: a GraphQL
   * `__typename`, its error codes, the public API's HTTP status (which the
   * timeline also reads, see `timelineDown`).
   */
  details: Record<string, unknown> = {}
  constructor(code: status, message: string, retrySeconds = 0) {
    super(message)
    this.code = code
    if (retrySeconds > 0)
      this.metadata.set('retry-after', String(Math.min(86400, retrySeconds)))
  }
}
/** Trailer telling the core to repeat a deferred fetch with the account. */
export const credentialRequiredKey = 'credential-required'
/** Trailer telling the core the post itself is gone, not merely unreadable. */
export const sourceStateKey = 'source-state'
/** Trailer saying the account was told so explicitly: no second answer. */
export const sourceStateExplicitKey = 'source-state-explicit'
export type SourceState = 'deleted' | 'suspended'
export function sourceState(error: unknown): SourceState | undefined {
  if (!(error instanceof ProviderError)) return
  const [value] = error.metadata.get(sourceStateKey)
  return value === 'deleted' || value === 'suspended' ? value : undefined
}
/**
 * What a failed request was for. An X GraphQL or web endpoint (`api`) never
 * says the thing asked about is gone: its 404 means the request itself was
 * refused (a missing transaction ID or an expired query).
 */
export type ErrorTarget = 'post' | 'profile' | 'list' | 'api'
const forbidden: Record<ErrorTarget, string> = {
  post: '采集账号无权访问该动态',
  profile: '采集账号无权访问该账号',
  list: '采集账号无权查看该列表',
  api: '采集账号无权访问该接口',
}
const failed: Record<ErrorTarget, string> = {
  post: '无法获取该动态',
  profile: '无法获取该账号资料',
  list: '无法获取关注列表',
  api: 'X 接口请求失败',
}
/** Seconds from a `retry-after` value (delay or date); 0 when absent. */
export function retrySeconds(retry: string | null): number {
  if (!retry) return 0
  if (/^\d+$/.test(retry)) return Number(retry)
  const seconds = Math.ceil((Date.parse(retry) - Date.now()) / 1000)
  return Number.isFinite(seconds) ? seconds : 0
}
export function responseError(
  code: number,
  retry: string | null,
  target: ErrorTarget,
  reason?: unknown,
): ProviderError {
  if (code === 401)
    return new ProviderError(
      status.UNAUTHENTICATED,
      'X 登录已失效，请重新添加账号授权',
    )
  if (code === 403)
    return new ProviderError(status.PERMISSION_DENIED, forbidden[target])
  if (code === 429 || code >= 500) {
    const seconds = retrySeconds(retry)
    const error = new ProviderError(
      status.UNAVAILABLE,
      code === 429 ? '来源平台限流' : '来源平台暂时不可用，请稍后重试',
      seconds,
    )
    if (code === 429) {
      error.rateLimited = true
      error.metadata.set(rateLimitedKey, '1')
    }
    return error
  }
  // Not retried within this job, but nothing is blocked: a suspension can be
  // lifted, and a later refresh or profile capture asks upstream again. The
  // reason is X's own (`UserUnavailable` or `TweetUnavailable` saying
  // Suspended), which FxTwitter passes on only when X gave it, so it needs
  // no second answer.
  if (code === 404 && reason === 'suspended') {
    const error = new ProviderError(
      status.FAILED_PRECONDITION,
      '账号已被封禁，解封后可重新抓取',
    )
    error.metadata.set(sourceStateKey, 'suspended')
    error.metadata.set(sourceStateExplicitKey, '1')
    return error
  }
  if (code === 404) {
    const error = new ProviderError(
      status.FAILED_PRECONDITION,
      target === 'post'
        ? '动态不存在或已删除'
        : target === 'profile'
          ? '账号不存在或已改名'
          : 'X 接口请求被拒绝',
    )
    error.notFound = target !== 'api'
    return error
  }
  return new ProviderError(status.FAILED_PRECONDITION, failed[target])
}
// Only the public post API answers 404 for a post that no longer exists; it
// answers 401 for one that exists but is protected. A 404 from the GraphQL
// endpoints means a stale query, so they never mark a post as gone. A bare
// 404 may be the instance's own failed lookup and waits for a second answer;
// a tombstone's `deleted` is X's `TweetUnavailable` reason and needs none.
// Its other reasons (private, blocked, unavailable) name a post that exists.
function publicPostError(
  code: number,
  retry: string | null,
  reason: unknown,
): ProviderError {
  if (code === 404 && typeof reason === 'string' && reason !== 'deleted')
    return reason === 'suspended'
      ? responseError(code, retry, 'post', reason)
      : new ProviderError(status.FAILED_PRECONDITION, failed.post)
  const error = responseError(code, retry, 'post', reason)
  if (code === 404) {
    error.metadata.set(sourceStateKey, 'deleted')
    if (reason === 'deleted') error.metadata.set(sourceStateExplicitKey, '1')
  }
  return error
}
// FxTwitter v2 nests a tombstone's reason under `status`.
const upstreamReason = (data: any) => data?.reason ?? data?.status?.reason
/** Error for a failed HTTP response, keeping the reason from its JSON body. */
export async function upstreamError(
  response: Response,
  target: 'post' | 'profile',
): Promise<ProviderError> {
  let reason: unknown
  try {
    const text = await response.text()
    if (text.length <= 64 << 10) reason = upstreamReason(JSON.parse(text))
  } catch {}
  const retry = response.headers.get('retry-after')
  return target === 'post'
    ? publicPostError(response.status, retry, reason)
    : responseError(response.status, retry, target, reason)
}
export async function readJSON(
  response: Response,
  retain?: (body: Buffer) => void,
): Promise<any> {
  const reader = response.body?.getReader()
  if (!reader) throw new ProviderError(status.UNAVAILABLE, '平台返回了空响应')
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 2 << 20) throw new Error('size')
      chunks.push(value)
    }
    const body = Buffer.concat(chunks)
    retain?.(body)
    return JSON.parse(body.toString('utf8'))
  } catch {
    await reader.cancel()
    throw new ProviderError(status.UNAVAILABLE, '平台返回的数据无效')
  }
}
/** A pixel count the platform gave, or 0. */
function dimension(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : 0
}
export function normalize(
  post: any,
  id: string,
  provider: string,
  visibility: Visibility,
  raw?: any,
): FetchResponse {
  if (post?.type === 'tombstone')
    throw new ProviderError(status.PERMISSION_DENIED, '采集账号无权访问该动态')
  if (
    post?.type !== 'status' ||
    post.id !== id ||
    typeof post.text !== 'string'
  )
    throw new ProviderError(status.UNAVAILABLE, '平台返回的动态数据无效')
  const result = FetchResponse.fromPartial({
    externalId: id,
    providerId: provider,
    visibility,
    text: post.text.trim(),
    textKind: 'post_text',

    textSource: provider,
    adapterVersion: '0.4.0',
  })
  const warn = (text: string) => {
    result.incomplete = true
    result.warnings.push(text)
  }
  const tags: PhotoTags[] = []
  let external: ExternalMedia | undefined
  if (post.media) {
    const seen = new Set<string>()
    let unsupported = false
    let invalid = false
    for (const item of post.media.all ?? [
      ...(post.media.photos ?? []),
      ...(post.media.videos ?? []),
    ]) {
      if (!['photo', 'video', 'gif'].includes(item.type)) {
        unsupported = true
        continue
      }
      const kind = item.type === 'photo' ? 'image' : 'video'
      // Media X marked unavailable (`availability.ts`) stays an entry with
      // no file: X's CDN answers 404 for it, so its address need not be a
      // valid download, and it is never fetched.
      if (item.unavailable) {
        const key = item.id
          ? `x:media:${kind}:${item.id}`
          : typeof item.url === 'string' && item.url
            ? `x:media:${kind}:url:${item.url}`
            : ''
        if (!key || seen.has(key)) continue
        seen.add(key)
        result.resources.push({
          url: typeof item.url === 'string' ? item.url : '',
          kind,
          purpose: '',
          immutableKey: key,
          altText: (item.altText ?? '').trim(),
          sensitive: Boolean(post.possibly_sensitive || item.sensitive),
          unavailable: { reason: String(item.unavailable.reason ?? '') },
        })
        continue
      }
      let url = item.url
      if (kind === 'video') {
        const formats = (item.formats ?? [])
          .filter((f: any) => ['mp4', 'webm'].includes(f.container) && f.url)
          .toSorted(
            (a: any, b: any) =>
              (b.width ?? 0) * (b.height ?? 0) -
                (a.width ?? 0) * (a.height ?? 0) ||
              (b.bitrate ?? 0) - (a.bitrate ?? 0),
          )
        if (formats.length) url = formats[0].url
      }
      let parsed: URL
      try {
        parsed = new URL(url)
        if (
          !['https:', 'http:'].includes(parsed.protocol) ||
          parsed.username ||
          parsed.password
        )
          throw new Error()
        if (kind === 'video' && !/\.(?:mp4|webm)$/i.test(parsed.pathname))
          throw new Error()
      } catch {
        invalid = true
        continue
      }
      if (seen.has(url)) continue
      seen.add(url)
      const size = {
        width: dimension(item.width),
        height: dimension(item.height),
      }
      // A video's or GIF's still is its poster (`media_url_https`).
      const thumbnailUrl =
        kind === 'image'
          ? mediaThumbnail(url, size)
          : typeof item.thumbnail_url === 'string' && item.thumbnail_url
            ? mediaThumbnail(item.thumbnail_url, size, true)
            : undefined
      const users =
        item.type === 'photo' ? taggedUsers(item.tagged_users, 'x') : []
      if (users.length) tags.push({ position: result.resources.length, users })
      result.resources.push({
        url,
        kind,
        purpose: '',
        ...(size.width && size.height ? size : {}),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        ...(kind === 'video' ? { variants: videoVariants(item.formats) } : {}),
        immutableKey: item.id
          ? `x:media:${kind}:${item.id}`
          : `x:media:${kind}:url:${parsed.href}`,
        altText: (item.altText ?? '').trim(),
        sensitive: Boolean(
          post.possibly_sensitive || item.sensitive || item.possibly_sensitive,
        ),
      })
    }
    // After the post's own media, so their positions stay as they were.
    if (post.media.external) {
      const found = externalMedia(post.media.external)
      if (found) {
        external = found.media
        if (found.thumbnail) result.resources.push(found.thumbnail)
      } else unsupported = true
    }
    if (unsupported) warn('不支持此类媒体。')
    if (invalid) warn('部分媒体缺少有效下载地址。')
  } else {
    warn('未能确认动态媒体信息。')
  }
  // The post's own content media only: no external thumbnail, nor the
  // article's, which its title stands for.
  const markers = result.resources
    .filter((r) => !r.purpose && !r.unavailable)
    .map((r) => (r.kind === 'image' ? '[图片]' : '[视频]'))
    .join('')
  // An article's media follow the post's own, all of them content media,
  // named by their position among those (an external thumbnail is not).
  const article = post.article
    ? normalizeArticle(
        post.article,
        result.resources.filter((r) => !r.purpose).length,
        Boolean(post.possibly_sensitive),
      )
    : undefined
  if (post.article && !article) warn('文章数据无效。')
  if (article) {
    result.resources.push(...article.resources)
    for (const warning of article.warnings) warn(warning)
  }
  const poll = postPoll(post, raw)
  for (const warning of poll?.warnings ?? []) warn(warning)
  if (
    !result.text &&
    !result.resources.length &&
    !external &&
    !article?.article.title &&
    !poll?.poll
  )
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      '动态没有可保存的正文或媒体',
    )
  attachEntities(result, post, raw, tags, external, article?.article, poll)
  if (article) {
    for (const id of article.embedded)
      if (id !== result.externalId)
        referencePost(result, 'post', id, 'embedded')
    attachMentions(
      result,
      'post',
      undefined,
      article.mentions.map((handle) => ({
        type: 'mention',
        original: `@${handle}`,
      })),
    )
  }
  // Only what the post has: no stand-in author. A post that only links its
  // article says nothing the title does not.
  const text = article
    ? result.text
        .replaceAll(`https://x.com/i/article/${article.article.id}`, '')
        .trim()
    : result.text
  const body = article?.article.title
    ? [text, `[文章] ${article.article.title}`].filter(Boolean).join(' ')
    : text
  result.summary = [result.authorName, `${body}${markers}`]
    .filter(Boolean)
    .join('：')
  return result
}
export async function fetchPublic(
  id: string,
  signal: AbortSignal,
  endpoint = 'https://api.fxtwitter.com/2/status',
): Promise<FetchResponse> {
  const response = await upstream(fetch, `${endpoint}/${id}`, {
    signal,
    headers: { Accept: 'application/json', 'User-Agent': 'Monitor/0.4' },
  })
  if (!response.ok) throw await upstreamError(response, 'post')
  let rawBody = Buffer.alloc(0)
  const data = await readJSON(response, (body) => {
    rawBody = Buffer.from(body)
  })
  if (typeof data.code !== 'number')
    throw new ProviderError(status.UNAVAILABLE, '平台返回的数据无效')
  if (data.code !== 200)
    throw publicPostError(
      data.code,
      response.headers.get('retry-after'),
      upstreamReason(data),
    )
  return publicPost(data.status, id, {
    body: rawBody,
    contentType: response.headers.get('content-type') ?? 'application/json',
    sourceUrl: `${endpoint}/${id}`,
    visibility: Visibility.VISIBILITY_PUBLIC,
  })
}

/** Normalizes a public API status, whichever public response carried it. */
export function publicPost(
  post: any,
  id: string,
  source: SourceResponse,
): FetchResponse {
  // A quoted or reposted post is kept by reference, so only the post's own
  // author decides whether the public provider may save it.
  if (post?.author?.protected) {
    const error = new ProviderError(
      status.FAILED_PRECONDITION,
      '公共来源无法保存受保护的动态',
    )
    error.protectedPost = true
    throw error
  }
  // A repost's link answers with the reposted post, which is what is saved.
  const original =
    post?.id !== id && post?.reposted_by && /^\d+$/.test(String(post?.id))
      ? String(post.id)
      : id
  verifyPublic(post)
  const result = normalize(
    original === id ? post : { ...post, reposted_by: null },
    original,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  result.sourceResponses = [source]
  if (post?.author?.protected === false && /^\d+$/.test(post.author.id))
    result.publicSubjects.push(profileRef(post.author.id))
  return original === id ? result : asRepost(result, id)
}

/** The profile an X account's posts are kept under. */
export const profileRef = (externalId: string): ObjectRef => ({
  platform: 'x',
  kind: 'profile',
  objectScope: '',
  externalId,
})

/** Saves a repost's link as the reposted post the result describes. */
export function asRepost(result: FetchResponse, id: string): FetchResponse {
  const original = result.externalId
  result.externalId = id
  result.canonicalTarget = ResolveResponse.fromPartial({
    url: postURL(original),
    platform: 'x',
    kind: 'post',
    objectScope: '',
    externalId: original,
  })
  return result
}
