import { Buffer } from 'node:buffer'
import {
  THREADS_ASBD_ID,
  THREADS_BLOKS_VERSION_ID,
  THREADS_DOC_IDS,
  THREADS_RELAY_DEFAULTS,
  THREADS_RELAY_PROFILE_PAGE,
  THREADS_RELAY_USERNAME_HOVERCARD,
  THREADS_WEB_APP_ID,
} from '@fxembed/atmosphere/providers/threads/constants'
import { extractLsdFromHtml } from '@fxembed/atmosphere/providers/threads/extractors'
import { SourceResponse, Visibility } from '../protocol.ts'
import { status } from '../rpc.ts'
import { upstream } from '../upstream.ts'
import {
  anonymousBlocked,
  gone,
  isBlockedBody,
  ProviderError,
  responseError,
} from './errors.ts'
import { ORIGIN, profileURL } from './resolve.ts'
import type { Node } from './entities.ts'

/*
 * Threads read without an account, as its own web pages do. Atmosphere
 * provides the query ids and Relay flags; the requests are ours, so they go
 * through `upstream()` (logs, rate limits) like every platform request.
 *
 * A post is read from its page, not from `BarcelonaPostPageDirectQuery`:
 * logged out, that query now answers with an HTML page (checked 2026-12),
 * while the post's page embeds the results of the queries it ran (the post,
 * the posts above it in its thread, its replies and its author's own
 * continuation). Profiles and timelines use the GraphQL queries, which
 * still answer logged out.
 */

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// A post's page is about 1 MB of markup around its data.
const MAX_PAGE = 8 << 20
const MAX_JSON = 4 << 20
const MAX_ERROR = 64 << 10
const MAX_SOURCES = 16
const MAX_SOURCE_BYTES = 4 << 20

/** What a post's page says about it, as the queries it ran answered. */
export interface PostPage {
  /** The post itself. */
  post: Node
  /** Posts above it in its thread, top first (its replied-to chain). */
  above: Node[]
  /** Its author's own continuation below it, in order. */
  continuation: Node[]
}

interface Session {
  cookie: string
  lsd: string
  csrf: string
}

/** Relay results a page embeds: `[name, data]` of each preloaded query. */
export function preloaded(html: string): Map<string, Node> {
  const out = new Map<string, Node>()
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      if (
        value[0] === 'RelayPrefetchedStreamCache' &&
        value[1] === 'next' &&
        Array.isArray(value[3]) &&
        typeof value[3][0] === 'string'
      ) {
        const data = value[3][1]?.__bbox?.result?.data
        // `adp_<Query>RelayPreloader_<id>`
        const name = /^adp_(\w+?)RelayPreloader/.exec(value[3][0])?.[1]
        if (name && data && typeof data === 'object' && !out.has(name))
          out.set(name, data)
      }
      for (const item of value) walk(item)
    } else if (value && typeof value === 'object')
      for (const item of Object.values(value)) walk(item)
  }
  for (const match of html.matchAll(
    /<script type="application\/json"[^>]*\bdata-sjs\b[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    try {
      walk(JSON.parse(match[1]!))
    } catch {
      // Not every script is data.
    }
  }
  return out
}

const LOGIN_PATH = /^\/(?:login|accounts\/login)/

/** Whether a redirect from `url` leads to the login page. */
const toLogin = (response: Response, url: string) => {
  const location = response.headers.get('location')
  return (
    !!location &&
    URL.canParse(location, url) &&
    LOGIN_PATH.test(new URL(location, url).pathname)
  )
}

const posts = (connection: Node | undefined): Node[] =>
  Array.isArray(connection?.edges)
    ? connection.edges
        .map((edge: Node) => edge?.node)
        .filter(
          (node: unknown): node is Node => !!node && typeof node === 'object',
        )
    : []

/** The post page's queries as a post and its thread around it. */
export function postPage(data: Map<string, Node>): PostPage | undefined {
  const post = data.get('BarcelonaPostPageTargetQuery')?.media
  if (!post || typeof post !== 'object') return
  const up = data.get('BarcelonaPostPageUpwardQuery')?.media
  const down = data.get('BarcelonaPostPageDownwardQuery')?.media
  return {
    post,
    above: posts(up?.text_post_app_info?.containing_thread?.posts),
    continuation: posts(down?.text_post_app_info?.self_thread?.posts),
  }
}

export class ThreadsWeb {
  readonly sources: SourceResponse[] = []
  private bytes = 0
  private session?: Promise<Session>
  readonly signal: AbortSignal
  private fetcher: typeof fetch
  constructor(signal: AbortSignal, fetcher: typeof fetch = fetch) {
    this.signal = signal
    this.fetcher = fetcher
  }

  private keep(body: Buffer, url: string) {
    if (
      this.sources.length >= MAX_SOURCES ||
      this.bytes + body.length > MAX_SOURCE_BYTES
    )
      return false
    this.sources.push(
      SourceResponse.fromPartial({
        body,
        contentType: 'application/json',
        sourceUrl: url,
        visibility: Visibility.VISIBILITY_PUBLIC,
      }),
    )
    this.bytes += body.length
    return true
  }

  /** One request, its redirect left to the caller, the body read in full. */
  private async send(
    url: string,
    init: RequestInit,
    limit: number,
  ): Promise<{ response: Response; text: string }> {
    let response: Response
    try {
      response = await upstream(this.fetcher, url, {
        ...init,
        redirect: 'manual',
        signal: this.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
          ...init.headers,
        },
      })
    } catch {
      throw new ProviderError(
        this.signal.aborted ? status.DEADLINE_EXCEEDED : status.UNAVAILABLE,
        'Threads 请求失败',
      )
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      return { response, text: '' }
    }
    const retry = response.headers.get('retry-after')
    if (!response.ok) {
      const body = await this.read(response, MAX_ERROR).catch(() => '')
      // A 429 is a limit already, and says itself when it ends.
      if (response.status !== 429 && isBlockedBody(body))
        throw anonymousBlocked(retry)
      throw responseError(response.status, false, retry)
    }
    const text = await this.read(response, limit)
    if (isBlockedBody(text)) throw anonymousBlocked(retry)
    return { response, text }
  }

  private async read(response: Response, limit: number): Promise<string> {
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
        if (size > limit)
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
   * A post's page by its shortcode. Threads sends `/t/<code>` on to the
   * page under its author's handle; one it will not show logged out goes
   * to the login page, and one that does not exist (deleted, or never
   * was) back to the home page with `error=invalid_post`.
   */
  async post(shortcode: string): Promise<PostPage> {
    let url = `${ORIGIN}/t/${encodeURIComponent(shortcode)}`
    for (let hop = 0; hop < 4; hop++) {
      const { response, text } = await this.send(
        url,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
          },
        },
        MAX_PAGE,
      )
      if (response.status >= 300) {
        const location = response.headers.get('location')
        const next =
          location && URL.canParse(location, url)
            ? new URL(location, url)
            : undefined
        if (!next || next.origin !== ORIGIN)
          throw new ProviderError(
            status.UNAVAILABLE,
            'Threads 返回了无效的跳转',
          )
        if (next.searchParams.get('error') === 'invalid_post')
          throw gone('原帖已删除')
        if (LOGIN_PATH.test(next.pathname))
          throw new ProviderError(status.PERMISSION_DENIED, 'login')
        url = next.href
        continue
      }
      const data = preloaded(text)
      const page = postPage(data)
      if (!page) {
        // A page without the post: Threads shows it only to some (an age
        // or region gate, a private author).
        throw new ProviderError(status.PERMISSION_DENIED, 'login')
      }
      // The page's own data, not its markup, is what the capture keeps.
      this.keep(
        Buffer.from(
          JSON.stringify(
            Object.fromEntries(
              [...data].filter(([name]) =>
                name.startsWith('BarcelonaPostPage'),
              ),
            ),
          ),
        ),
        url,
      )
      return page
    }
    throw new ProviderError(status.UNAVAILABLE, 'Threads 跳转过多')
  }

  /** Cookies and the LSD token the queries need, from the home page. */
  private start(): Promise<Session> {
    this.session ??= (async () => {
      const { response, text } = await this.send(
        `${ORIGIN}/`,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'X-IG-App-ID': THREADS_WEB_APP_ID,
          },
        },
        MAX_PAGE,
      )
      // The home page and the queries are no one post's: all are refused.
      if (toLogin(response, `${ORIGIN}/`)) throw anonymousBlocked()
      const cookies = response.headers
        .getSetCookie()
        .map((line) => line.split(';', 1)[0]!.trim())
        .filter((pair) => pair.includes('='))
      const csrf = cookies
        .find((pair) => pair.startsWith('csrftoken='))
        ?.slice('csrftoken='.length)
      const lsd = extractLsdFromHtml(text)
      if (!lsd || !csrf)
        throw new ProviderError(status.UNAVAILABLE, 'Threads 网页会话无效')
      return { cookie: cookies.join('; '), lsd, csrf }
    })()
    return this.session
  }

  private async query(
    name: keyof typeof THREADS_DOC_IDS,
    root: string,
    variables: Record<string, unknown>,
  ): Promise<Node> {
    const session = await this.start()
    const url = `${ORIGIN}/graphql/query`
    const { response, text } = await this.send(
      url,
      {
        method: 'POST',
        headers: {
          Accept: '*/*',
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: ORIGIN,
          Referer: `${ORIGIN}/`,
          'X-IG-App-ID': THREADS_WEB_APP_ID,
          'X-FB-LSD': session.lsd,
          'X-CSRFToken': session.csrf,
          'X-FB-Friendly-Name': name,
          'X-Root-Field-Name': root,
          'X-LOGGED-OUT-THREADS-MIGRATED-REQUEST': 'true',
          'X-BLOKS-VERSION-ID': THREADS_BLOKS_VERSION_ID,
          'X-ASBD-ID': THREADS_ASBD_ID,
          Cookie: session.cookie,
        },
        body: new URLSearchParams({
          lsd: session.lsd,
          doc_id: THREADS_DOC_IDS[name],
          fb_api_req_friendly_name: name,
          fb_api_caller_class: 'RelayModern',
          server_timestamps: 'true',
          variables: JSON.stringify(variables),
        }).toString(),
      },
      MAX_JSON,
    )
    if (toLogin(response, url)) throw anonymousBlocked()
    if (response.status >= 300)
      throw new ProviderError(status.UNAVAILABLE, 'Threads 返回了无效的跳转')
    let json: Node
    try {
      json = JSON.parse(text)
    } catch {
      // An outdated query id is answered with a page, not data.
      throw new ProviderError(status.UNAVAILABLE, 'Threads 返回的数据无效')
    }
    if (!json || typeof json !== 'object' || !json.data)
      throw new ProviderError(status.UNAVAILABLE, 'Threads 返回的数据无效')
    this.keep(Buffer.from(text), `${url}#${name}`)
    return json.data
  }

  /** The account going by a handle now; undefined when none does. */
  async userByName(handle: string): Promise<Node | undefined> {
    const data = await this.query(
      'BarcelonaUsernameHovercardImplDirectQuery',
      'xdt_text_app_user_by_username',
      { username: handle, ...THREADS_RELAY_USERNAME_HOVERCARD },
    )
    return data.user && typeof data.user === 'object' ? data.user : undefined
  }

  /** An account's profile by its id; undefined when there is none. */
  async profile(id: string): Promise<Node | undefined> {
    const data = await this.query(
      'BarcelonaProfilePageDirectQuery',
      'xdt_text_app_user',
      { canSeeFeedsTab: true, userID: id, ...THREADS_RELAY_PROFILE_PAGE },
    )
    return data.user && typeof data.user === 'object' ? data.user : undefined
  }

  /**
   * The follower count an account's own page shows; undefined when the
   * page cannot be read or does not say. Logged out, the GraphQL queries
   * answer 0 for some accounts whose page, running the same query on the
   * server, has the real count (checked 2026-12).
   */
  async pageFollowers(
    username: string,
    id: string,
  ): Promise<number | undefined> {
    const url = profileURL(username)
    let html: string
    try {
      const page = await this.send(
        url,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
          },
        },
        MAX_PAGE,
      )
      html = page.text
    } catch (error) {
      // One count is not worth the capture.
      if (this.signal.aborted || !(error instanceof ProviderError)) throw error
      return
    }
    const user = preloaded(html).get('BarcelonaProfilePageDirectQuery')?.user
    if (String(user?.pk ?? user?.id) !== id) return
    const followers = user.follower_count
    if (typeof followers !== 'number') return
    this.keep(
      Buffer.from(
        JSON.stringify({ user: { pk: id, follower_count: followers } }),
      ),
      url,
    )
    return followers
  }

  /** One page of an account's Threads tab: rows of thread items. */
  async timeline(
    id: string,
    after: string,
    first: number,
  ): Promise<{ rows: Node[][]; next: string }> {
    const data = await this.query(
      'BarcelonaProfileThreadsTabRefetchableDirectQuery',
      'xdt_api__v1__text_feed__user_id__profile__connection',
      {
        after: after || null,
        allow_page_info_for_lox_user: true,
        before: null,
        first,
        last: null,
        userID: id,
        ...THREADS_RELAY_DEFAULTS,
        __relay_internal__pv__BarcelonaHasProfileSelfReplyContextrelayprovider: false,
      },
    )
    const media = data.mediaData
    if (!media || !Array.isArray(media.edges))
      throw new ProviderError(status.UNAVAILABLE, 'Threads 时间线数据无效')
    const rows = media.edges.map((edge: Node) =>
      (Array.isArray(edge?.node?.thread_items) ? edge.node.thread_items : [])
        .map((item: Node) => item?.post)
        .filter(
          (post: unknown): post is Node => !!post && typeof post === 'object',
        ),
    )
    const info = media.page_info ?? {}
    return {
      rows,
      next:
        info.has_next_page && typeof info.end_cursor === 'string'
          ? info.end_cursor
          : '',
    }
  }
}
