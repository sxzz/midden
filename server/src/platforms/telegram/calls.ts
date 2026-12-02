import { isProviderFailure, rateLimitedKey } from '../platform.ts'
import { upstreamCall } from '../upstream.ts'
import { floodWait } from './errors.ts'

/** The seconds a failure says to wait, when it is a rate limit. */
function waitSeconds(error: unknown): number | undefined {
  if (!isProviderFailure(error)) return
  if (error.metadata.get(rateLimitedKey)[0] !== '1') return
  return Number(error.metadata.get('retry-after')[0]) || undefined
}

/**
 * One MTProto method of an account, traced and rate-limited by its name:
 * Telegram limits each method for each account (`FLOOD_WAIT_X`), so a wait
 * on one (`contacts.resolveUsername` above all) holds only the jobs that
 * call it. `run` fails with `ProviderError`s.
 */
export function call<T>(method: string, run: () => Promise<T>): Promise<T> {
  return upstreamCall(
    {
      provider: 'telegram',
      operation: method,
      scope: (connectionId) =>
        connectionId ? `telegram:session:${connectionId}:${method}` : undefined,
      wait: waitSeconds,
      limited: floodWait,
    },
    run,
  )
}
