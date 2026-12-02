// The login page's link to the bot names the page's origin in /start's
// parameter (`t.me/<bot>?start=login_<id>`), so the bot answers with one
// /login link for that origin and nobody picks a domain. Telegram takes
// 1-64 of `A-Za-z0-9_-` there. The id is the origin's SHA-256 cut to 16
// base64url characters (96 bits): it fits whatever the host's length,
// needs no lookup the page would have to ask the server for, and the bot
// finds the origin by hashing the configured ones the same way. The web
// computes it in `web/src/telegram-login.ts`; both test one example.
import { createHash } from 'node:crypto'

const PREFIX = 'login'

/** The /start parameter of the login page on `origin`. */
export function loginStartParam(origin: string): string {
  const id = createHash('sha256')
    .update(origin)
    .digest('base64url')
    .slice(0, 16)
  return `${PREFIX}_${id}`
}

/**
 * Which origin a /start parameter asks a /login link for: none said (a bare
 * `login`, from a page older than this), one of `origins`, or one that is
 * none of them. `undefined`: the parameter is not a login at all.
 */
export type LoginStart = 'unsaid' | 'unknown' | { origin: string }

export function parseLoginStart(
  param: string,
  origins: string[],
): LoginStart | undefined {
  if (param === PREFIX) return 'unsaid'
  if (!param.startsWith(`${PREFIX}_`)) return undefined
  const origin = origins.find((o) => loginStartParam(o) === param)
  return origin ? { origin } : 'unknown'
}
