import { isAppError } from '#errors.ts'
import {
  PermanentError,
  RateLimitError,
  RetryError,
  SnoozeError,
  type Job,
} from '#jobs/queue.ts'
import { isProviderFailure } from '#platforms/platform.ts'
import { status, statusName } from '#platforms/rpc.ts'
import {
  isSessionProxyError,
  SESSION_PROXY_UNREACHABLE,
} from '#platforms/session-proxy.ts'
import type { Classification } from '#platforms/upstream.ts'

// Platform statuses that retrying cannot fix.
const PERMANENT_STATUS = new Set<number>([
  status.INVALID_ARGUMENT,
  status.FAILED_PRECONDITION,
  status.UNIMPLEMENTED,
  status.PERMISSION_DENIED,
  status.UNAUTHENTICATED,
])

export function isPermanent(error: unknown): boolean {
  if (error instanceof RetryError || error instanceof RateLimitError)
    return false
  if (error instanceof PermanentError) return true
  if (isAppError(error))
    return ['not_found', 'unsupported', 'connection'].includes(error.kind)
  return isProviderFailure(error) && PERMANENT_STATUS.has(error.code)
}

/**
 * A failure that passes by itself: a timeout, a source or proxy down for
 * now (a rate limit is one too, waited out by `rateLimitWait`). What the
 * source is (gone, protected) or a page past the platform's own limits is
 * not.
 */
export function passingFailure(error: unknown): boolean {
  if (isSessionProxyError(error)) return true
  if (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  )
    return true
  return (
    isProviderFailure(error) &&
    (error.code === status.UNAVAILABLE ||
      error.code === status.DEADLINE_EXCEEDED)
  )
}

/**
 * A media download that failed in a way trying again may fix, saying how
 * (a timeout, a server down, the platform's own reason) in words fit to
 * show: its message is stored on the asset.
 */
export class MediaError extends Error {
  override name = 'MediaError'
}

/** The message stored on failed captures and assets and shown to users. */
export function safeError(error: unknown): string {
  if (
    (error instanceof RetryError || error instanceof RateLimitError) &&
    error.cause !== undefined
  )
    return safeError(error.cause)
  if (error instanceof RateLimitError) return '来源平台限流'
  if (isAppError(error, 'account_required'))
    return '此平台需要账号，请先在采集账号中添加账号。'
  if (isAppError(error, 'connection'))
    return '账号不可用，请在采集账号中选择可用账号或重新授权。'
  // Its own words where it has them (a preview-only platform's refusal).
  if (isAppError(error, 'unsupported')) return error.message
  if (error instanceof PermanentError) return error.message
  if (error instanceof MediaError) return error.message
  if (isProviderFailure(error)) return error.message
  return '服务内部错误'
}

export const MAX_RETRY_AFTER = 86_400
const DIGITS = /^\d+$/

/** A platform's `retry-after` trailer, in seconds, when valid. */
export function retryAfter(error: unknown): number | undefined {
  if (!isProviderFailure(error)) return undefined
  const [value] = error.metadata.get('retry-after')
  if (!value || !DIGITS.test(value)) return undefined
  const seconds = Number(value)
  return seconds > 0 && seconds <= MAX_RETRY_AFTER ? seconds : undefined
}

export function sourceState(
  error: unknown,
): 'deleted' | 'suspended' | undefined {
  if (!isProviderFailure(error)) return undefined
  const [value] = error.metadata.get('source-state')
  return value === 'deleted' || value === 'suspended' ? value : undefined
}

/**
 * Whether the platform said so in so many words (an account's view of a
 * tombstone or suspension), which needs no second answer.
 */
export function sourceStateExplicit(error: unknown): boolean {
  return (
    isProviderFailure(error) &&
    error.metadata.get('source-state-explicit')[0] === '1'
  )
}

export function credentialRequired(error: unknown): boolean {
  return (
    isProviderFailure(error) &&
    error.metadata.get('credential-required')[0] === '1'
  )
}

/** A short code for an error in logs: the platform status or error kind. */
export function errorCode(error: unknown): string {
  if (
    (error instanceof RetryError || error instanceof RateLimitError) &&
    error.cause !== undefined
  )
    return errorCode(error.cause)
  if (isSessionProxyError(error)) return SESSION_PROXY_UNREACHABLE
  if (isProviderFailure(error)) return statusName(error.code)
  if (isAppError(error)) return error.kind
  return error instanceof Error ? error.name : 'unknown'
}

/** How the job queue will treat a failed attempt, as the logs report it. */
export function classifyFailure(
  job: Pick<Job, 'attempt' | 'maxAttempts'>,
  error: unknown,
): Classification | undefined {
  if (error instanceof SnoozeError) return undefined
  // Known before the call, so nothing was asked: not worth a log entry.
  if (error instanceof RateLimitError && error.cause === undefined)
    return undefined
  const cause =
    (error instanceof RetryError || error instanceof RateLimitError) &&
    error.cause !== undefined
      ? error.cause
      : error
  const retryable = !isPermanent(error)
  return {
    code: errorCode(error),
    message: cause instanceof Error ? cause.message : String(cause),
    retryable,
    // A rate limit uses no attempt: the job runs again once it ends.
    final:
      !retryable ||
      (!(error instanceof RateLimitError) && job.attempt >= job.maxAttempts),
  }
}
