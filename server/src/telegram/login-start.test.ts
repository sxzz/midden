import { describe, expect, test } from 'vitest'
import { loginStartParam, parseLoginStart } from './login-start.ts'

const WEB = 'https://web.example.com'
const OTHER = 'https://other.example.com'

describe('the login page’s /start parameter', () => {
  test('names an origin in what Telegram takes, whatever its length', () => {
    // The same example as web/src/telegram-login.test.ts: both sides must agree.
    expect(loginStartParam(WEB)).toBe('login_xYJwJKeKaAOZBXig')
    const long = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example.com:8443`
    for (const origin of [WEB, OTHER, long])
      expect(loginStartParam(origin)).toMatch(/^login_[\w-]{16}$/)
    expect(loginStartParam(WEB)).not.toBe(loginStartParam(OTHER))
  })

  test('is read back to one of the configured origins', () => {
    const origins = [WEB, OTHER]
    expect(parseLoginStart(loginStartParam(OTHER), origins)).toEqual({
      origin: OTHER,
    })
    expect(parseLoginStart(loginStartParam(WEB), origins)).toEqual({
      origin: WEB,
    })
  })

  test('says when it names no configured origin', () => {
    expect(
      parseLoginStart(loginStartParam('https://elsewhere.example.com'), [WEB]),
    ).toBe('unknown')
    for (const param of ['login_', 'login_x', 'login_xYJwJKeKaAOZBXiG'])
      expect(parseLoginStart(param, [WEB])).toBe('unknown')
    // Removed since the page was opened.
    expect(parseLoginStart(loginStartParam(OTHER), [WEB])).toBe('unknown')
  })

  test('a bare `login` says no origin; anything else is no login', () => {
    expect(parseLoginStart('login', [WEB])).toBe('unsaid')
    for (const param of ['', 'Login', 'login now', 'loginx', 'x', 'c_1'])
      expect(parseLoginStart(param, [WEB])).toBeUndefined()
  })
})
