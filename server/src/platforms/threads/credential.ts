import { Buffer } from 'node:buffer'
import { pastedCookie } from '../cookie.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'
import type { Credential } from '../protocol.ts'

/**
 * A threads.com login: the cookies of a signed-in browser that the web
 * needs, by name. `sessionid` is the login itself and `csrftoken` goes with
 * every query; `ds_user_id` names the account.
 */
export type SessionCredential = Partial<Record<CookieName, string>> & {
  sessionid: string
  csrftoken: string
}
type CookieName = (typeof NAMES)[number]
const NAMES = ['sessionid', 'csrftoken', 'ds_user_id', 'mid', 'ig_did'] as const

function validate(value: Record<string, unknown>): SessionCredential {
  if (
    !value ||
    typeof value.sessionid !== 'string' ||
    typeof value.csrftoken !== 'string' ||
    Object.entries(value).some(
      ([name, v]) =>
        !NAMES.includes(name as CookieName) ||
        typeof v !== 'string' ||
        !v ||
        v.length > 4096 ||
        // A cookie value is printable ASCII without spaces, quotes, commas,
        // semicolons or backslashes (RFC 6265).
        !/^[\u{21}\u{23}-\u{2B}\u{2D}-\u{3A}\u{3C}-\u{5B}\u{5D}-\u{7E}]+$/u.test(
          v,
        ),
    ) ||
    (value.ds_user_id !== undefined && !/^\d+$/.test(String(value.ds_user_id)))
  )
    throw new Error('invalid session')
  return value as SessionCredential
}

export function decodeCredential(credential?: Credential): SessionCredential {
  try {
    return validate(
      JSON.parse(Buffer.from(credential?.data ?? []).toString('utf8')),
    )
  } catch {
    throw new ProviderError(status.INVALID_ARGUMENT, 'Threads 会话无效')
  }
}

/** The account's cookies as a request sends them. */
export const cookieHeader = (credential: SessionCredential) =>
  Object.entries(credential)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')

/** Keep the cookies Threads needs from a pasted cookie header. */
export function prepareCredential(input: Uint8Array): Credential {
  try {
    if (!input.length || input.length > 16384) throw new Error('size')
    const cookie = pastedCookie(Buffer.from(input).toString('utf8').trim())
    const value: Record<string, string> = {}
    for (const part of cookie.split(';')) {
      if (!part.trim()) continue
      const index = part.indexOf('=')
      if (index < 1) throw new Error('malformed')
      const name = part.slice(0, index).trim()
      if (!NAMES.includes(name as CookieName)) continue
      if (name in value) throw new Error('duplicate')
      value[name] = part.slice(index + 1).trim()
    }
    return { data: Buffer.from(JSON.stringify(validate(value))) }
  } catch {
    throw new ProviderError(
      status.INVALID_ARGUMENT,
      'Threads Cookie 无效，请粘贴 threads.com 已登录时的 Cookie，需包含 sessionid 与 csrftoken',
    )
  }
}
