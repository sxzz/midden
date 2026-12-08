// How the bot reaches the Bot API: grammY's client over a connection pool
// of our own.
import { Agent as HttpAgent } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import type { ApiClientOptions } from 'grammy'

/**
 * How long a connection may sit idle in the pool before it is closed
 * rather than reused. grammY keeps them open for good, and one dropped on
 * the way while idle (a NAT or proxy forgetting it, no FIN ever coming)
 * takes the next call and never answers it: the call waits out grammY's
 * 500-second timeout, and every delivery behind it with it. The long poll
 * keeps its own connection busy, so updates go on arriving meanwhile.
 */
export const IDLE_SOCKET = 15_000

/**
 * grammY's client options with that pool. The limit is the sockets' own
 * timeout: Node's agent closes a free socket that reaches it; a busy one
 * (an upload, the long poll) is left alone, as nothing listens for it.
 */
export function telegramClient(
  options: ApiClientOptions = {},
  idleMs = IDLE_SOCKET,
): ApiClientOptions {
  const root = options.apiRoot ?? 'https://api.telegram.org'
  const pool = { keepAlive: true, timeout: idleMs }
  const agent = root.startsWith('http:')
    ? new HttpAgent(pool)
    : new HttpsAgent(pool)
  return {
    ...options,
    baseFetchConfig: { ...options.baseFetchConfig, agent },
  }
}
