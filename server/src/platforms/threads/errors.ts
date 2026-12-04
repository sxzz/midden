import { rateLimitedKey } from '../platform.ts'
import { Metadata, status } from '../rpc.ts'

export class ProviderError extends Error {
  metadata = new Metadata()
  code: status
  /** What Threads said beyond the message, for the logs (`errorFields`). */
  details: Record<string, unknown> = {}
  constructor(code: status, message: string, retry?: string | null) {
    super(message)
    this.code = code
    const seconds =
      retry && /^\d+$/.test(retry)
        ? Number(retry)
        : retry
          ? Math.ceil((Date.parse(retry) - Date.now()) / 1000)
          : 0
    if (seconds > 0)
      this.metadata.set('retry-after', String(Math.min(seconds, 86400)))
  }
}

export const LOGIN_LOST = 'Threads 登录已失效，请重新添加 Threads 账号'

/** The account's login no longer holds: sign in again. */
export const loginLost = () =>
  new ProviderError(status.UNAUTHENTICATED, LOGIN_LOST)

function rateLimited(retry?: string | null): ProviderError {
  const error = new ProviderError(
    status.RESOURCE_EXHAUSTED,
    'Threads 请求过于频繁，请稍后重试',
    retry,
  )
  error.metadata.set(rateLimitedKey, '1')
  return error
}

/**
 * JSON without the guard against reading it as a script (`for (;;);`) that
 * Meta puts before it on some endpoints.
 */
export const unguarded = (text: string) => text.replace(/^\s*for\s*\(;;\);/, '')

/**
 * The JSON Threads answers a request it refuses with, whatever its status:
 * "please wait a few minutes", a limit, even with `require_login` beside it
 * (how it refused visitors, 2026-12: the home page tells whether a login
 * is gone, `ThreadsWeb.start`); `require_login` alone, a lost login.
 */
export function blockedResponse(
  text: string,
  retry?: string | null,
): ProviderError | undefined {
  text = unguarded(text)
  if (!text.startsWith('{')) return
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return
  }
  if (/please wait a few minutes/i.test(String(json?.message ?? '')))
    return rateLimited(retry)
  if (json?.require_login === true) return loginLost()
}

export const isRateLimited = (error: unknown) =>
  error instanceof ProviderError &&
  error.metadata.get(rateLimitedKey)[0] === '1'

/** The post or account asked about is gone, as far as this answer says. */
export function gone(message: string): ProviderError {
  const error = new ProviderError(status.NOT_FOUND, message)
  error.metadata.set('source-state', 'deleted')
  return error
}

/** What an HTTP status says. */
export function responseError(
  code: number,
  retry?: string | null,
): ProviderError {
  if (code === 429) return rateLimited(retry)
  if (code >= 500)
    return new ProviderError(
      status.UNAVAILABLE,
      'Threads 暂时不可用，请稍后重试',
      retry,
    )
  if (code === 401) return loginLost()
  if (code === 403)
    return new ProviderError(
      status.PERMISSION_DENIED,
      'Threads 要求验证账号或账号无权访问，请检查账号后重试',
    )
  if (code === 404)
    return new ProviderError(
      status.NOT_FOUND,
      'Threads 内容不存在或当前账号无权访问',
    )
  return new ProviderError(status.UNAVAILABLE, 'Threads 返回的数据无效')
}
