import { AsyncLocalStorage } from 'node:async_hooks'
import { performance } from 'node:perf_hooks'
import { statusName } from './rpc.ts'
import type { Logger } from '#log.ts'

/**
 * Evidence of upstream requests for the logs. Platform code sends its
 * requests through `upstream()`; whoever runs a platform call wraps it in
 * `traceUpstream()`, which logs the requests that failed once the call's
 * outcome and classification are known. Outside a trace nothing is recorded.
 */

export interface Exchange {
  provider: string
  operation: string
  method: string
  /** Without credentials, query tokens or fragment. */
  url: string
  status?: number
  headers?: Record<string, string>
  /** The first bytes of a textual body, secrets masked. */
  body?: string
  /** Why no response arrived (network error, timeout). */
  error?: string
  durationMs: number
}

interface Trace {
  exchanges: Exchange[]
  gate?: RateGate
  /** Errors the call went on past (`recovered`), with the request before each. */
  recovered: { error: unknown; last?: Exchange }[]
  /** Raw responses past the call's archive budget, not kept (`sourceLeftOut`). */
  leftOut?: { responses: number; bytes: number }
}

/** How a failed platform call is treated, for the log entry. */
export interface Classification {
  code: string
  message: string
  retryable: boolean
  /** No further automatic attempt follows. */
  final: boolean
}

export interface TraceOptions {
  logger: Logger
  /** `undefined` when the error is not a failure (e.g. the job was snoozed). */
  classify: (error: unknown) => Classification | undefined
  /** Keeps the call's requests to APIs that rate-limited us from going out. */
  gate?: RateGate
}

/** The rate limits a gate consults and adds to (`#jobs/rate-limits.ts`). */
export interface RateLimitStore {
  /** When the scope's limit ends (epoch ms), while it lasts. */
  until: (scope: string) => number | undefined
  record: (hit: { scope: string; until: number; reason: string }) => void
}

/** A rate limit a call ran into. */
export interface RateHit {
  scope: string
  /** Epoch ms. */
  until: number
  /** Known before the call: no request went out. */
  known: boolean
}

/**
 * Rate limits for one platform call. A request to a scope that is limited
 * gets a 429 answered here, with the limit's end, so the platform code
 * reacts as to the API's own (switches to another query, or fails); a 429
 * from the API itself is recorded. Either way the call's `hits` name it.
 */
export class RateGate {
  readonly hits: RateHit[] = []
  /**
   * The last request with a scope and when its limit would end: what a
   * limit reported in a successful response's body (X's error 88,
   * Instagram's "please wait") belongs to.
   */
  last: Omit<RateHit, 'known'> | undefined
  /** The account the call uses (`connections.id`), if any. */
  readonly connectionId: string | null
  readonly store: RateLimitStore
  readonly now: () => number
  constructor(
    connectionId: string | null,
    store: RateLimitStore,
    now: () => number = Date.now,
  ) {
    this.connectionId = connectionId
    this.store = store
    this.now = now
  }
}

/** A limit's length when the answer names no end. */
export const FALLBACK_LIMIT_MS = {
  /** X's windows are 15 minutes; Instagram names none. */
  session: 15 * 60_000,
  /** The public FxTwitter instance limits only against abuse; Threads' web too. */
  public: 5 * 60_000,
}
const MAX_LIMIT_MS = 86_400_000

const traces = new AsyncLocalStorage<Trace>()
const EXCERPT_BYTES = 2048
const MAX_URL = 1024
// A profile timeline takes about 15 pages; keep the failures and the last.
const MAX_EXCHANGES = 32
const HEADERS = [
  'retry-after',
  'x-rate-limit-limit',
  'x-rate-limit-remaining',
  'x-rate-limit-reset',
  'content-type',
  'content-length',
  'cf-mitigated',
  'cf-ray',
  'location',
]
const SECRET_PARAM =
  /token|auth|csrf|secret|session|cookie|password|passwd|sig|key|^ct0$|^code$/i
// `name=value`, `"name":"value"` and `Bearer value` forms in a body; Meta's
// pages carry their request tokens as `{"token":"…"}`, `lsd` and `fb_dtsg`.
const SECRET_TEXT =
  /((?:auth_token|ct0|csrf_?token|sessionid|access_token|refresh_token|authorization|cookie|password|token|lsd|fb_dtsg)["']?\s*[=:]\s*["']?(?:bearer\s+)?)[^"'&;,\s}]+|(bearer\s+)[\w%.~+/=-]+/gi

export function redactURL(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return '[invalid url]'
  }
  url.username = ''
  url.password = ''
  url.hash = ''
  for (const key of new Set(url.searchParams.keys()))
    if (SECRET_PARAM.test(key)) url.searchParams.set(key, 'redacted')
  const href = url.href
  return href.length > MAX_URL ? `${href.slice(0, MAX_URL)}…` : href
}

export function redactText(text: string): string {
  return text.replaceAll(
    SECRET_TEXT,
    (_, name: string | undefined, bearer: string | undefined) =>
      `${name ?? bearer}[redacted]`,
  )
}

/** Which service and endpoint a URL belongs to. */
export function describe(raw: string): { provider: string; operation: string } {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { provider: 'unknown', operation: 'unknown' }
  }
  const host = url.hostname
  const path = url.pathname
  if (host === 'api.fxtwitter.com')
    return {
      provider: 'fxtwitter',
      operation: path.endsWith('/statuses')
        ? 'profile-timeline'
        : /\/(?:followers|following)$/.test(path)
          ? `profile-${path.split('/').pop()}`
          : path.startsWith('/2/profile/')
            ? 'profile'
            : path.startsWith('/2/status/')
              ? 'status'
              : path,
    }
  if (/(?:^|\.)(?:x|twitter)\.com$/.test(host)) {
    const graphql = path.match(/\/graphql\/[^/]+\/(\w+)/)
    if (graphql) return { provider: 'x-graphql', operation: graphql[1]! }
    return { provider: 'x-web', operation: path }
  }
  if (/(?:^|\.)instagram\.com$/.test(host))
    return { provider: 'instagram', operation: template(path) }
  if (/(?:^|\.)threads\.(?:com|net)$/.test(host))
    return { provider: 'threads-web', operation: template(path) }
  if (host === 'api.bilibili.com')
    return { provider: 'bilibili-api', operation: template(path) }
  return { provider: host, operation: template(path) }
}

/**
 * Which rate limit a request counts against; none for hosts that are not an
 * API we keep limits for (media servers). The scopes follow how each
 * platform limits:
 * - the public FxTwitter instance: one limit for all our requests;
 * - X: each endpoint for each account, as its `x-rate-limit-*` headers
 *   count, and one GraphQL query still answers while another is limited;
 * - Instagram: the account as a whole; it names neither endpoint nor end;
 * - Threads: likewise each account as a whole, its web pages and queries
 *   alike (`threads:public` only for a request without one, which
 *   captures no longer send).
 * - Bilibili: its API as a whole, read without accounts.
 */
export function rateScope(
  raw: string,
  connectionId: string | null,
): string | undefined {
  const { provider, operation } = describe(raw)
  if (provider === 'fxtwitter') return 'fxtwitter:public'
  const account = connectionId ? `session:${connectionId}` : 'public'
  if (provider === 'x-graphql' || provider === 'x-web')
    return `x:${account}:${operation}`
  if (provider === 'instagram') return `instagram:${account}`
  if (provider === 'threads-web') return `threads:${account}`
  if (provider === 'bilibili-api') return 'bilibili:public'
}

/**
 * When a limit ends (epoch ms): `retry-after` (seconds or a date), else X's
 * `x-rate-limit-reset` (epoch seconds), else `FALLBACK_LIMIT_MS`.
 */
export function limitEnd(headers: Headers, scope: string, now: number): number {
  let end: number | undefined
  const retry = headers.get('retry-after')?.trim()
  if (retry && /^\d+$/.test(retry)) end = now + Number(retry) * 1000
  else if (retry && !Number.isNaN(Date.parse(retry))) end = Date.parse(retry)
  const reset = Number(headers.get('x-rate-limit-reset'))
  if (end === undefined && Number.isFinite(reset) && reset * 1000 > now)
    end = reset * 1000
  end ??=
    now +
    (scope.endsWith(':public')
      ? FALLBACK_LIMIT_MS.public
      : FALLBACK_LIMIT_MS.session)
  return Math.min(Math.max(end, now + 1000), now + MAX_LIMIT_MS)
}

/** The 429 a limited scope gets without asking, shaped like X's own. */
function limitedResponse(until: number, now: number): Response {
  return Response.json(
    { errors: [{ code: 88, message: 'Rate limit exceeded' }] },
    {
      status: 429,
      headers: {
        'retry-after': String(Math.max(1, Math.ceil((until - now) / 1000))),
        'x-rate-limit-reset': String(Math.ceil(until / 1000)),
      },
    },
  )
}

// Numeric and media IDs vary per request; the shape names the endpoint.
const template = (path: string) =>
  path.replaceAll(/\/(?:\d+|[\w-]{20,})(?=\/|$)/g, '/:id')

const textual = (type: string | null) =>
  !type || /json|text|xml|javascript|html/i.test(type)

async function excerpt(response: Response): Promise<string | undefined> {
  if (!response.body || !textual(response.headers.get('content-type'))) return
  // Read a copy, so the platform code still gets the whole body.
  const reader = response.clone().body!.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < EXCERPT_BYTES) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
    }
  } catch {
    // Keep what arrived before the body broke off.
  } finally {
    reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  const text = new TextDecoder().decode(bytes.subarray(0, EXCERPT_BYTES))
  return redactText(size > EXCERPT_BYTES ? `${text}…` : text)
}

function requestURL(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

/** Send a platform request, recording it when the call is traced. */
export async function upstream(
  fetcher: typeof fetch,
  input: string | URL | Request,
  init: RequestInit = {},
): Promise<Response> {
  const trace = traces.getStore()
  if (!trace) return fetcher(input, init)
  const url = requestURL(input)
  const gate = trace.gate
  const scope = gate && rateScope(url, gate.connectionId)
  if (gate && scope) {
    const until = gate.store.until(scope)
    if (until !== undefined) {
      gate.hits.push({ scope, until, known: true })
      return limitedResponse(until, gate.now())
    }
  }
  const started = performance.now()
  const exchange: Exchange = {
    ...describe(url),
    method: init.method ?? (input instanceof Request ? input.method : 'GET'),
    url: redactURL(url),
    durationMs: 0,
  }
  trace.exchanges.push(exchange)
  if (trace.exchanges.length > MAX_EXCHANGES) {
    const index = trace.exchanges.findIndex((e) => !failed(e))
    trace.exchanges.splice(index === -1 ? 0 : index, 1)
  }
  let response: Response
  try {
    response = await fetcher(input, init)
  } catch (error) {
    exchange.error =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    exchange.durationMs = Math.round(performance.now() - started)
    throw error
  }
  exchange.durationMs = Math.round(performance.now() - started)
  exchange.status = response.status
  if (gate && scope) {
    const until = limitEnd(response.headers, scope, gate.now())
    gate.last = { scope, until }
    if (response.status === 429) {
      gate.hits.push({ scope, until, known: false })
      gate.store.record({ scope, until, reason: 'HTTP 429' })
    }
  }
  const headers: Record<string, string> = {}
  for (const name of HEADERS) {
    const value = response.headers.get(name)
    if (value !== null)
      headers[name] =
        name === 'location' && URL.canParse(value, url)
          ? redactURL(new URL(value, url).href)
          : value
  }
  exchange.headers = headers
  exchange.body = await excerpt(response)
  return response
}

/** A platform request that is not an HTTP request. */
export interface UpstreamCall {
  provider: string
  /** The method called, as the logs and the rate limit name it. */
  operation: string
  /** The rate limit it counts against, for the call's account. */
  scope: (connectionId: string | null) => string | undefined
  /** The seconds an error says to wait, when it is a rate limit. */
  wait: (error: unknown) => number | undefined
  /** The error a request to a limited scope fails with, unasked. */
  limited: (seconds: number) => Error
}

/**
 * Send a platform request that is no HTTP request (Telegram's MTProto)
 * under the same trace and rate limits as `upstream()`: it is recorded, a
 * rate limit it runs into is kept for every job that asks the same method,
 * and while that lasts it fails here without being sent.
 */
export async function upstreamCall<T>(
  call: UpstreamCall,
  run: () => Promise<T>,
): Promise<T> {
  const trace = traces.getStore()
  if (!trace) return run()
  const gate = trace.gate
  const scope = gate && call.scope(gate.connectionId)
  if (gate && scope) {
    const until = gate.store.until(scope)
    if (until !== undefined) {
      gate.hits.push({ scope, until, known: true })
      throw call.limited(Math.max(1, Math.ceil((until - gate.now()) / 1000)))
    }
  }
  const started = performance.now()
  const exchange: Exchange = {
    provider: call.provider,
    operation: call.operation,
    method: 'RPC',
    url: `${call.provider}:${call.operation}`,
    durationMs: 0,
  }
  trace.exchanges.push(exchange)
  if (trace.exchanges.length > MAX_EXCHANGES) {
    const index = trace.exchanges.findIndex((e) => !failed(e))
    trace.exchanges.splice(index === -1 ? 0 : index, 1)
  }
  try {
    const result = await run()
    exchange.status = 200
    return result
  } catch (error) {
    exchange.error =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    const seconds = call.wait(error)
    if (gate && scope && seconds !== undefined) {
      const now = gate.now()
      const until = Math.min(
        now + Math.max(seconds, 1) * 1000,
        now + MAX_LIMIT_MS,
      )
      gate.hits.push({ scope, until, known: false })
      gate.store.record({ scope, until, reason: exchange.error })
    }
    throw error
  } finally {
    exchange.durationMs = Math.round(performance.now() - started)
  }
}

/**
 * Note a raw response the call did not keep, past its archive budget. The
 * archive is a copy for audits and debugging: going past it never fails a
 * request, whose data is read as usual. The trace logs the count once, when
 * the call ends; outside a trace nothing is recorded.
 */
export function sourceLeftOut(bytes: number): void {
  const trace = traces.getStore()
  if (!trace) return
  trace.leftOut ??= { responses: 0, bytes: 0 }
  trace.leftOut.responses++
  trace.leftOut.bytes += bytes
}

/**
 * Note an error platform code went on past: it kept what it had and said so
 * in its result (a warning), so the call still succeeds. The trace logs it
 * as a warning when the call ends, with the request just before it, which is
 * usually the one that answered it. Outside a trace nothing is recorded.
 */
export function recovered(error: unknown): void {
  const trace = traces.getStore()
  trace?.recovered.push({ error, last: trace.exchanges.at(-1) })
}

const MAX_MESSAGE = 300

/**
 * An error as the logs give it: its platform status (or name), its message
 * and what upstream said beyond it (`details`: a GraphQL `__typename`, error
 * codes). Only messages of platform errors are ours to log whole; others are
 * cut and masked, as they may quote upstream.
 */
export function errorFields(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { errorCode: 'unknown' }
  const code = (error as { code?: unknown }).code
  const details = (error as { details?: unknown }).details
  const platform = typeof code === 'number'
  const message = platform
    ? error.message
    : redactText(
        error.message.length > MAX_MESSAGE
          ? `${error.message.slice(0, MAX_MESSAGE)}…`
          : error.message,
      )
  return {
    errorCode: platform ? statusName(code) : error.name,
    errorMessage: message,
    ...(details && typeof details === 'object' && Object.keys(details).length
      ? { errorDetails: details }
      : {}),
  }
}

const failed = (e: Exchange) =>
  e.error !== undefined || e.status === undefined || e.status >= 300

/**
 * Run a platform call and log each upstream request that failed: warn when
 * another attempt follows, error when none does, info when the call still
 * succeeded. A failed call also logs its last request, as some APIs put the
 * error in a successful response's body.
 */
export async function traceUpstream<T>(
  options: TraceOptions,
  run: () => Promise<T>,
): Promise<T> {
  const trace: Trace = { exchanges: [], gate: options.gate, recovered: [] }
  const went = () => {
    for (const { error, last } of trace.recovered)
      options.logger.warn(
        { ...errorFields(error), ...(last ? { upstream: last } : {}) },
        'platform call went on past an error',
      )
    if (trace.leftOut)
      options.logger.info(
        { sourcesLeftOut: trace.leftOut.responses, bytes: trace.leftOut.bytes },
        'raw responses past the archive budget were not kept',
      )
  }
  try {
    const result = await traces.run(trace, run)
    for (const exchange of trace.exchanges.filter(failed))
      options.logger.info(
        { upstream: exchange },
        'upstream request failed; the call recovered',
      )
    went()
    return result
  } catch (error) {
    went()
    const classification = options.classify(error)
    if (classification) {
      const last = trace.exchanges.at(-1)
      const logged = trace.exchanges.filter((e) => failed(e) || e === last)
      // A retried or rate-limited failure carries the platform's as its cause.
      const details =
        errorFields(error).errorDetails ??
        errorFields((error as { cause?: unknown }).cause).errorDetails
      const fields = {
        errorCode: classification.code,
        errorMessage: classification.message,
        ...(details ? { errorDetails: details } : {}),
        retryable: classification.retryable,
        final: classification.final,
      }
      const level = classification.final ? 'error' : 'warn'
      if (!logged.length)
        options.logger[level](fields, 'platform call failed before any request')
      for (const exchange of logged)
        options.logger[level](
          { ...fields, upstream: exchange },
          'upstream request failed',
        )
    }
    throw error
  }
}
