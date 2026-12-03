import { Buffer } from 'node:buffer'

/**
 * The cookie header a user pasted to add an account: as the browser shows it
 * (`name=value; name=value`), or Base64 of that, as the Go version took it.
 * A pasted header always has a `=` before its end, which Base64 never does,
 * so the two cannot be mistaken for each other. Throws when neither.
 */
export function pastedCookie(text: string): string {
  let cookie = text
  if (/^[A-Z0-9+/]+={0,2}$/i.test(text)) {
    const bytes = Buffer.from(text, 'base64')
    if (bytes.toString('base64').replace(/=+$/, '') !== text.replace(/=+$/, ''))
      throw new Error('not base64')
    cookie = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  if (/[\r\n\0]/.test(cookie) || !cookie.includes('='))
    throw new Error('not a cookie header')
  return cookie
}
