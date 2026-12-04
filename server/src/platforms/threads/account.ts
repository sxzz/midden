import { Buffer } from 'node:buffer'
import { threadsProxyHeaders } from '@fxembed/atmosphere/providers/threads/account-proxy'
import { THREADS_API_V1 } from '@fxembed/atmosphere/providers/threads/constants'
import {
  containingThreadChain,
  nextTokenFromThreadsFeed,
  replyRowsFromThreadsReplies,
  threadRowsFromThreadsFeed,
} from '@fxembed/atmosphere/providers/threads/private-processor'
import { rateLimitedKey } from '../platform.ts'
import { SourceResponse, Visibility } from '../protocol.ts'
import { status } from '../rpc.ts'
import { isSessionProxyError, sessionFetch } from '../session-proxy.ts'
import { upstream } from '../upstream.ts'
import { gone, ProviderError, responseError } from './errors.ts'
import type { SessionCredential } from '../instagram/credential.ts'
import type { Node } from './entities.ts'
import type { PostPage } from './web.ts'
import type { InstagramCredentials } from '@fxembed/atmosphere/types/proxy-credentials'

/*
 * Threads read through an Instagram account: the Threads app's own
 * endpoints on i.instagram.com, which answer an Instagram session that
 * presents the Threads app id (Atmosphere's `threadsProxyHeaders`). The
 * requests are ours, through the account's egress (`sessionFetch`) and
 * `upstream()`, like every other request made with an account.
 *
 * Only synthetic fixtures cover this path so far: no account was at hand
 * to check it against.
 */

const API = 'https://i.instagram.com'
const MAX_JSON = 4 << 20
const MAX_SOURCES = 16
const MAX_SOURCE_BYTES = 4 << 20

const sameUser = (a: Node | undefined, b: Node | undefined) =>
  !!a &&
  !!b &&
  String(a.pk ?? a.id ?? '') === String(b.pk ?? b.id ?? '') &&
  String(a.pk ?? a.id ?? '') !== ''

export class ThreadsAccount {
  readonly sources: SourceResponse[] = []
  private bytes = 0
  readonly signal: AbortSignal
  private credential: SessionCredential
  private fetcher: typeof fetch
  constructor(
    signal: AbortSignal,
    credential: SessionCredential,
    fetcher: typeof fetch = fetch,
  ) {
    this.signal = signal
    this.credential = credential
    this.fetcher = fetcher
  }

  private async get(
    path: string,
    query: Record<string, string | number | undefined> = {},
    acceptHint?: string,
  ): Promise<Node> {
    const url = new URL(`${API}${THREADS_API_V1}/${path}`)
    for (const [key, value] of Object.entries(query))
      if (value !== undefined && value !== '')
        url.searchParams.set(key, String(value))
    let response: Response
    try {
      response = await upstream(sessionFetch(this.fetcher), url.href, {
        headers: threadsProxyHeaders(this.credential as InstagramCredentials, {
          acceptHint,
        }),
        redirect: 'manual',
        signal: this.signal,
      })
    } catch (error) {
      if (isSessionProxyError(error)) throw error
      throw new ProviderError(
        this.signal.aborted ? status.DEADLINE_EXCEEDED : status.UNAVAILABLE,
        'Threads 请求失败',
      )
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      throw new ProviderError(
        status.UNAUTHENTICATED,
        'Instagram 要求登录验证，请检查账号后重试',
      )
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw responseError(
        response.status,
        true,
        response.headers.get('retry-after'),
      )
    }
    const text = await this.read(response)
    let json: Node
    try {
      json = JSON.parse(text)
    } catch {
      // A session that is no longer signed in gets the login page.
      throw new ProviderError(
        status.UNAUTHENTICATED,
        'Instagram 登录已失效，请重新添加账号授权',
      )
    }
    if (json?.status === 'fail') throw failure(json)
    if (
      this.sources.length < MAX_SOURCES &&
      this.bytes + text.length <= MAX_SOURCE_BYTES
    ) {
      this.sources.push(
        SourceResponse.fromPartial({
          body: Buffer.from(text),
          contentType: 'application/json',
          sourceUrl: url.href,
          visibility: Visibility.VISIBILITY_PRIVATE,
        }),
      )
      this.bytes += text.length
    }
    return json
  }

  private async read(response: Response): Promise<string> {
    const reader = response.body?.getReader()
    if (!reader)
      throw new ProviderError(status.UNAVAILABLE, 'Threads 返回了空响应')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.length
        if (size > MAX_JSON)
          throw new ProviderError(
            status.RESOURCE_EXHAUSTED,
            'Threads 响应超出上限',
          )
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      throw new ProviderError(
        this.signal.aborted ? status.DEADLINE_EXCEEDED : status.UNAVAILABLE,
        'Threads 响应被中断',
      )
    } finally {
      await reader.cancel().catch(() => {})
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  /**
   * A post, the posts above it in its thread and its author's own
   * continuation: the replies route wraps the post in `containing_thread`
   * (top first, the post last) and lists reply threads, the author's own
   * continuation among them.
   */
  async post(id: string): Promise<PostPage> {
    const json = await this.get(`text_feed/${id}/replies/`, {
      post_id: id,
      sort_order: 'top',
      check_for_unavailable_replies: 'true',
    }).catch((error) => {
      if (error instanceof ProviderError && error.code === status.NOT_FOUND)
        throw gone('原帖已删除')
      throw error
    })
    const chain = containingThreadChain(json)
    const index = chain.findIndex(
      (post) => String(post.pk ?? post.id ?? '').split('_', 1)[0] === id,
    )
    if (index === -1)
      throw new ProviderError(status.UNAVAILABLE, 'Threads 返回了另一条动态')
    const post: Node = chain[index]!
    const continuation: Node[] = chain.slice(index + 1)
    if (!continuation.length)
      for (const row of replyRowsFromThreadsReplies(json)) {
        const items: Node[] = (
          Array.isArray(row.thread_items) ? row.thread_items : []
        )
          .map((item: Node) => item?.post)
          .filter(Boolean)
        if (!sameUser(items[0]?.user, post.user)) continue
        for (const item of items) {
          if (!sameUser(item.user, post.user)) break
          continuation.push(item)
        }
        break
      }
    return { post, above: chain.slice(0, index), continuation }
  }

  /** An account by its id, or by `handle:<name>`. */
  async user(id: string): Promise<Node> {
    const json = id.startsWith('handle:')
      ? await this.get(`users/${encodeURIComponent(id.slice(7))}/usernameinfo/`)
      : await this.get(`users/${id}/info/`)
    if (!json.user || typeof json.user !== 'object')
      throw new ProviderError(status.NOT_FOUND, 'Threads 账号不存在')
    return json.user
  }

  /** One page of an account's Threads tab. */
  async timeline(
    id: string,
    cursor: string,
    count: number,
  ): Promise<{ rows: Node[][]; next: string }> {
    const json = await this.get(
      `text_feed/${id}/profile/`,
      {
        user_id: id,
        count,
        max_id: cursor || undefined,
        is_app_start: 'false',
      },
      'feed',
    )
    return {
      rows: threadRowsFromThreadsFeed(json),
      next: nextTokenFromThreadsFeed(json) ?? '',
    }
  }
}

/** A `200 { status: 'fail' }` answer: a checkpoint, a limit, a lost login. */
function failure(json: Node): ProviderError {
  const message = String(json.message ?? '')
  if (/wait a few minutes|rate/i.test(message) || json.spam === true) {
    const error = new ProviderError(
      status.RESOURCE_EXHAUSTED,
      'Threads 请求过于频繁，请稍后重试',
    )
    error.metadata.set(rateLimitedKey, '1')
    return error
  }
  if (message === 'login_required' || json.logout_reason !== undefined)
    return new ProviderError(
      status.UNAUTHENTICATED,
      'Instagram 登录已失效，请重新添加账号授权',
    )
  if (/checkpoint|challenge|feedback/i.test(message))
    return new ProviderError(
      status.PERMISSION_DENIED,
      'Instagram 要求登录验证或账号无权访问，请检查账号后重试',
    )
  return new ProviderError(status.UNAVAILABLE, 'Threads 返回的数据无效')
}
