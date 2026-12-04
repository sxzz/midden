import { rateLimitedKey } from '../platform.ts'
import { Metadata, status } from '../rpc.ts'

export class ProviderError extends Error {
  metadata = new Metadata()
  code: status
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

export const LOGIN_NEEDED =
  'Threads 不登录无法读取，请在采集账号中选择 Instagram 账号后重试'

export const ANONYMOUS_BLOCKED =
  'Threads 暂时限制了不登录读取（要求登录），请稍后重试，或在采集账号中选择 Instagram 账号'

/**
 * Threads refuses visitors from here for now. A rate limit to the core: the
 * account takes over when there is one, else the job waits it out.
 */
export function anonymousBlocked(retry?: string | null): ProviderError {
  const error = new ProviderError(
    status.RESOURCE_EXHAUSTED,
    ANONYMOUS_BLOCKED,
    retry,
  )
  error.metadata.set(rateLimitedKey, '1')
  return error
}

/** The JSON Threads answers a blocked visitor with, whatever its status. */
export function isBlockedBody(text: string): boolean {
  if (!text.startsWith('{')) return false
  try {
    const json = JSON.parse(text)
    return (
      json.require_login === true ||
      /please wait a few minutes/i.test(String(json.message ?? ''))
    )
  } catch {
    return false
  }
}

/**
 * Anonymous reading cannot get it: ask the core for the account it holds
 * back (`credential.deferred`), or say an account is needed.
 */
export function loginNeeded(deferred: boolean): ProviderError {
  const error = new ProviderError(status.FAILED_PRECONDITION, LOGIN_NEEDED)
  if (deferred) error.metadata.set('credential-required', '1')
  return error
}

export const isCredentialRequired = (error: unknown) =>
  error instanceof ProviderError &&
  error.metadata.get('credential-required')[0] === '1'

export const isRateLimited = (error: unknown) =>
  error instanceof ProviderError &&
  error.metadata.get(rateLimitedKey)[0] === '1'

/** The post or account asked about is gone, as far as this answer says. */
export function gone(message: string): ProviderError {
  const error = new ProviderError(status.NOT_FOUND, message)
  error.metadata.set('source-state', 'deleted')
  return error
}

/** What an HTTP status says, for the web path or an account's. */
export function responseError(
  code: number,
  account: boolean,
  retry?: string | null,
): ProviderError {
  if (code === 429) {
    const error = new ProviderError(
      status.RESOURCE_EXHAUSTED,
      'Threads 请求过于频繁，请稍后重试',
      retry,
    )
    error.metadata.set(rateLimitedKey, '1')
    return error
  }
  if (code >= 500)
    return new ProviderError(
      status.UNAVAILABLE,
      'Threads 暂时不可用，请稍后重试',
      retry,
    )
  if (!account && code === 401) return anonymousBlocked(retry)
  if (account && code === 401)
    return new ProviderError(
      status.UNAUTHENTICATED,
      'Instagram 登录已失效，请重新添加账号授权',
    )
  if (account && code === 403)
    return new ProviderError(
      status.PERMISSION_DENIED,
      'Instagram 要求登录验证或账号无权访问，请检查账号后重试',
    )
  if (code === 404)
    return new ProviderError(
      status.NOT_FOUND,
      'Threads 内容不存在或当前账号无权访问',
    )
  return new ProviderError(status.UNAVAILABLE, 'Threads 返回的数据无效')
}
