import { afterEach, expect, it, vi } from 'vitest'
import { passkeysUnavailable } from './passkey'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('says why without WebAuthn (plain http, some in-app browsers)', () => {
  vi.stubGlobal('PublicKeyCredential', undefined)
  expect(passkeysUnavailable()).toBe('此浏览器不支持通行密钥')
})

it('is empty where WebAuthn is there', () => {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
  expect(passkeysUnavailable()).toBe('')
})

it('does not ask what authenticators there are, which leaves out security keys', () => {
  // Chrome on Linux without Bluetooth reports neither a platform
  // authenticator nor a phone, yet a security key still signs in.
  const getClientCapabilities = vi.fn(() =>
    Promise.resolve({
      hybridTransport: false,
      passkeyPlatformAuthenticator: false,
      userVerifyingPlatformAuthenticator: false,
    }),
  )
  vi.stubGlobal(
    'PublicKeyCredential',
    Object.assign(function PublicKeyCredential() {}, { getClientCapabilities }),
  )
  expect(passkeysUnavailable()).toBe('')
  expect(getClientCapabilities).not.toHaveBeenCalled()
})
