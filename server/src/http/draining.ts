import type { MiddlewareHandler } from 'hono'

/**
 * Set on the answers of a process that is shutting down: the web app says
 * the server is upgrading rather than that it cannot be reached.
 */
export const UPGRADING_HEADER = 'X-Midden-Upgrading'
/** The build the server runs (`BUILD_REVISION`), on every API answer. */
export const VERSION_HEADER = 'X-Midden-Version'
/** Seconds a client should wait: a deploy takes about half a minute. */
export const DRAIN_RETRY_AFTER = 30

/**
 * Once `stopping` aborts, new requests get a 503 at once instead of work the
 * exit may cut short; requests already running finish as before. The
 * connection closes with the answer, so a proxy keeping it alive dials
 * again and reaches the next process (or waits for it) instead of this one.
 */
export function drain(stopping: AbortSignal | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (!stopping?.aborted) {
      await next()
      return
    }
    c.header('Retry-After', String(DRAIN_RETRY_AFTER))
    c.header(UPGRADING_HEADER, '1')
    c.header('Connection', 'close')
    c.header('Cache-Control', 'no-store')
    return c.json(
      { error: '服务器正在升级，请稍后再试', code: 'upgrading' },
      503,
    )
  }
}

/** Names the running build on each answer, when it is known. */
export function versioned(version: string | undefined): MiddlewareHandler {
  return async (c, next) => {
    await next()
    if (version) c.header(VERSION_HEADER, version)
  }
}
