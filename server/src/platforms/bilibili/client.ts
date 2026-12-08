import { Buffer } from 'node:buffer'
import { setTimeout as sleep } from 'node:timers/promises'
import { status } from '../rpc.ts'
import { upstream } from '../upstream.ts'
import {
  apiError,
  ProviderError,
  rateLimited,
  responseError,
  riskControl,
} from './errors.ts'
import { ORIGIN } from './resolve.ts'
import { keyOf, mixinKey, signQuery } from './wbi.ts'

const API = 'https://api.bilibili.com'
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
/** Bilibili's own pages, which its API and CDN expect requests to come from. */
export const REFERER = `${ORIGIN}/`
const KEYS_TTL = 3_600_000
/** At least this long between two API requests of one process. */
const GAP_MS = 300
const MAX_BODY = 4 << 20

export interface Answer {
  /** `data` of the answer. */
  data: any
  /** The answer as it came, for the raw responses. */
  body: Buffer
  url: string
}

export interface ClientOptions {
  fetcher?: typeof fetch
  now?: () => number
  gap?: number
}

/**
 * Bilibili's web API, as a visitor: an anonymous identity (`buvid3`,
 * `buvid4` from `finger/spi`, without which datacenter addresses are
 * refused with 412) and the WBI keys, both kept for the process.
 *
 * Requests go one at a time with a gap between them: unlike other
 * platforms, whose limits we only follow once hit, Bilibili blocks a
 * datacenter address for hours (412) after a burst, so it is not to be
 * reached in the first place.
 */
export class BilibiliClient {
  readonly fetcher: typeof fetch
  readonly #now: () => number
  readonly #gap: number
  #turn: Promise<void> = Promise.resolve()
  #last = 0
  #cookie: string | undefined
  #keys: { mixin: string; at: number } | undefined

  constructor(options: ClientOptions = {}) {
    this.fetcher = options.fetcher ?? fetch
    this.#now = options.now ?? Date.now
    this.#gap = options.gap ?? GAP_MS
  }

  /** `path` of the API, signed when it is a `wbi/` endpoint. */
  async get(
    path: string,
    params: Record<string, string | number>,
    signal: AbortSignal,
    subject: 'video' | 'profile' = 'video',
  ): Promise<Answer> {
    // One retry with a fresh identity and keys, for a refusal they cause.
    for (let attempt = 0; ; attempt++) {
      const url = await this.#url(path, params, signal)
      const response = await this.#send(url, signal)
      if (response.status === 412 && attempt === 0) {
        this.#forget()
        continue
      }
      if (!response.ok) throw responseError(response.status)
      const body = await read(response)
      let json
      try {
        json = JSON.parse(body.toString('utf8'))
      } catch {
        throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据无效')
      }
      const code = Number(json?.code)
      if (code === 0) return { data: json.data, body, url }
      if (code === -352 || code === -412) {
        if (attempt === 0) {
          this.#forget()
          continue
        }
        throw code === -352 ? riskControl() : rateLimited()
      }
      throw apiError(code, subject)
    }
  }

  /** Where a short link leads, following short links up to two hops. */
  async expand(url: string, signal: AbortSignal): Promise<string | undefined> {
    let current = url
    for (let hop = 0; hop < 3; hop++) {
      const response = await this.#turnFor(signal, () =>
        upstream(this.fetcher, current, {
          redirect: 'manual',
          headers: { 'user-agent': USER_AGENT },
          signal,
        }),
      )
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || !location) return
      const next = new URL(location, current)
      if (!/^(?:b23\.tv|bili2233\.cn)$/.test(next.hostname)) return next.href
      current = next.href
    }
  }

  /** Request `url` on Bilibili's CDN, as its player does. */
  cdn(url: string, init: RequestInit): Promise<Response> {
    return upstream(this.fetcher, url, {
      ...init,
      headers: {
        'user-agent': USER_AGENT,
        referer: REFERER,
        ...(init.headers as Record<string, string>),
      },
    })
  }

  #forget() {
    this.#cookie = undefined
    this.#keys = undefined
  }

  async #url(
    path: string,
    params: Record<string, string | number>,
    signal: AbortSignal,
  ): Promise<string> {
    if (!path.includes('/wbi/'))
      return `${API}/${path}?${new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      )}`
    const mixin = await this.#mixin(signal)
    const query = signQuery(params, mixin, Math.floor(this.#now() / 1000))
    return `${API}/${path}?${query}`
  }

  async #mixin(signal: AbortSignal): Promise<string> {
    if (this.#keys && this.#now() - this.#keys.at < KEYS_TTL)
      return this.#keys.mixin
    // Visitors get the keys too, with code -101 (not signed in).
    const response = await this.#send(`${API}/x/web-interface/nav`, signal)
    if (!response.ok) throw responseError(response.status)
    const json = JSON.parse((await read(response)).toString('utf8'))
    const img = keyOf(json?.data?.wbi_img?.img_url)
    const sub = keyOf(json?.data?.wbi_img?.sub_url)
    if (!img || !sub)
      throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据无效')
    this.#keys = { mixin: mixinKey(img, sub), at: this.#now() }
    return this.#keys.mixin
  }

  async #identity(signal: AbortSignal): Promise<string> {
    if (this.#cookie) return this.#cookie
    const response = await this.#turnFor(signal, () =>
      upstream(this.fetcher, `${API}/x/frontend/finger/spi`, {
        headers: { 'user-agent': USER_AGENT, referer: REFERER },
        signal,
      }),
    )
    if (!response.ok) throw responseError(response.status)
    const json = JSON.parse((await read(response)).toString('utf8'))
    const { b_3: b3, b_4: b4 } = json?.data ?? {}
    if (typeof b3 !== 'string' || typeof b4 !== 'string' || !b3)
      throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据无效')
    this.#cookie = `buvid3=${b3}; buvid4=${encodeURIComponent(b4)}`
    return this.#cookie
  }

  async #send(url: string, signal: AbortSignal): Promise<Response> {
    const cookie = await this.#identity(signal)
    return this.#turnFor(signal, () =>
      upstream(this.fetcher, url, {
        headers: {
          'user-agent': USER_AGENT,
          referer: REFERER,
          cookie,
          accept: 'application/json',
        },
        signal,
      }),
    )
  }

  /** Run `send` once the requests before it are done and the gap passed. */
  async #turnFor<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
    const previous = this.#turn
    const { promise: done, resolve: release } = Promise.withResolvers<void>()
    // Whoever comes next waits for this one, and for the one before it
    // even when this one gives up waiting.
    this.#turn = previous.then(() => done)
    try {
      await settled(previous, signal)
      const wait = this.#last + this.#gap - this.#now()
      if (wait > 0) await sleep(wait, undefined, { signal })
      return await send()
    } finally {
      this.#last = this.#now()
      release()
    }
  }
}

/** `promise` settled, or `signal`'s abort, whichever comes first. */
async function settled(promise: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted()
  const { promise: aborted, reject } = Promise.withResolvers<never>()
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function read(response: Response): Promise<Buffer> {
  const size = Number(response.headers.get('content-length'))
  if (size > MAX_BODY) {
    await response.body?.cancel()
    throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据过大')
  }
  return Buffer.from(await response.arrayBuffer())
}
