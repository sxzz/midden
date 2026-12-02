import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { APIError, call, client, type Passkey } from './api'

/**
 * Why passkeys can't be used in this browser, or '' when they can: the
 * passkey buttons are disabled with it rather than failing when pressed.
 * WebAuthn only exists in a secure context, so this covers plain http too,
 * and some in-app browsers leave it out. Nothing narrower is checked:
 * `PublicKeyCredential.getClientCapabilities()` reports a platform
 * authenticator and phones (hybrid) but never security keys, so a browser
 * reporting neither (Chrome on Linux without Bluetooth) can still sign in
 * with a key.
 */
export const passkeysUnavailable = () =>
  browserSupportsWebAuthn() ? '' : '此浏览器不支持通行密钥'

// The server sends the library's own options as JSON; the client's inferred
// JSON type only mangles extension inputs, which it never sets.
const request = (options: unknown) =>
  options as PublicKeyCredentialRequestOptionsJSON
const creation = (options: unknown) =>
  options as PublicKeyCredentialCreationOptionsJSON

// The system's passkey sheet takes longer than this to show and be closed
// by hand. A refusal sooner came with no sheet at all: the browser has
// WebAuthn but can't use it, as an app's embedded browser without the
// entitlement (Telegram's on iOS refuses at once).
const NO_SHEET_MS = 500

/** A browser that refused a passkey before showing anything. */
class PasskeysRefused extends Error {}

/** An error's name: DOMException's, or the library's WebAuthnError's. */
const nameOf = (e: unknown) =>
  typeof e === 'object' && e !== null && 'name' in e ? e.name : undefined

/**
 * The browser's part of a passkey step, its quick refusal told apart from
 * the user's: NotAllowedError (which @simplewebauthn wraps, keeping the
 * name) or NotSupportedError within NO_SHEET_MS.
 */
async function ceremony<T>(run: () => Promise<T>): Promise<T> {
  const started = performance.now()
  try {
    return await run()
  } catch (e) {
    const name = nameOf(e)
    if (
      (name === 'NotAllowedError' || name === 'NotSupportedError') &&
      performance.now() - started < NO_SHEET_MS
    )
      throw new PasskeysRefused('refused without a sheet', { cause: e })
    throw e
  }
}

/**
 * What to say about a failed passkey step. Closing the browser's prompt is
 * the user's choice, so it says nothing.
 */
export function passkeyError(e: unknown): string {
  if (e instanceof APIError) return e.message
  if (e instanceof PasskeysRefused)
    return '无法使用通行密钥。如果是在应用内置的浏览器中，请在Safari或Chrome中打开。'
  if (e instanceof WebAuthnError) {
    if (e.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')
      return '这台设备上已有本站的通行密钥。'
    if (e.code === 'ERROR_CEREMONY_ABORTED') return ''
  }
  if (nameOf(e) === 'NotAllowedError') return ''
  return '通行密钥不可用。'
}

/** Sign in with a passkey made for this domain; the server sets the cookie. */
export async function signInWithPasskey() {
  const options = await call(client.auth.passkey.options.$post())
  const response = await ceremony(() =>
    startAuthentication({ optionsJSON: request(options) }),
  )
  await call(client.auth.passkey.$post({ json: { response } }))
}

/**
 * Make a passkey for this domain: with a /passkey link's token, which also
 * signs in, or in a signed-in session.
 */
export async function createPasskey(
  name: string,
  token?: string,
): Promise<Passkey> {
  if (token) {
    const options = await call(
      client.auth.passkey.register.options.$post({ json: { token } }),
    )
    const response = await ceremony(() =>
      startRegistration({ optionsJSON: creation(options) }),
    )
    return call(
      client.auth.passkey.register.$post({ json: { token, name, response } }),
    )
  }
  const methods = client['login-methods'].passkeys
  const options = await call(methods.options.$post())
  const response = await ceremony(() =>
    startRegistration({ optionsJSON: creation(options) }),
  )
  return call(methods.$post({ json: { name, response } }))
}

/** Sign in with a /login link's token (the bot's); the server sets the cookie. */
export async function signInWithLink(token: string) {
  await call(client.auth.telegram.link.$post({ json: { token } }))
}

/**
 * Whether an invite is the caller's own, used already (they go home); false
 * for one still good. Throws the server's error for any other. `initData`
 * is the Mini App's launch data, which says who asks when no cookie does.
 */
export async function checkInvite(
  token: string,
  initData?: string,
): Promise<boolean> {
  // A server not yet updated answers a good invite with 204 and no body:
  // the web and the server deploy apart, and that is an invite to fill in.
  const body: { joined?: boolean } | undefined = await call(
    client.auth.invite.check.$post({
      json: { token, ...(initData ? { init_data: initData } : {}) },
    }),
  )
  return !!body?.joined
}

/**
 * Register with an invite (`/invite#<token>`): a passkey for this domain
 * under `name`, their nickname, which makes a viewer and signs them in.
 */
export async function joinWithInvite(
  token: string,
  name: string,
  passkeyName: string,
) {
  const options = await call(
    client.auth.invite.options.$post({ json: { token, name } }),
  )
  const response = await ceremony(() =>
    startRegistration({ optionsJSON: creation(options) }),
  )
  return call(
    client.auth.invite.$post({
      json: { token, name, passkey_name: passkeyName, response },
    }),
  )
}

const DEVICES: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Macintosh/, 'Mac'],
  [/Windows/, 'Windows'],
  [/Linux/, 'Linux'],
]
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/Firefox\/|FxiOS/, 'Firefox'],
  [/Chrome\/|CriOS/, 'Chrome'],
  [/Safari\//, 'Safari'],
]

/** A name to start from: the device and browser, and the domain. */
export function defaultPasskeyName(
  userAgent = navigator.userAgent,
  host = location.host,
) {
  const pick = (list: [RegExp, string][]) =>
    list.find(([pattern]) => pattern.test(userAgent))?.[1]
  const device = [pick(DEVICES), pick(BROWSERS)].filter(Boolean).join(' ')
  return device ? `${device} · ${host}` : host
}
