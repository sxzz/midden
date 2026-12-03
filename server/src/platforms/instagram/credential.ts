import { Buffer } from 'node:buffer'
import { pastedCookie } from '../cookie.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'
import type { Credential } from '../protocol.ts'
import type { InstagramCredentials } from '@fxembed/atmosphere/types/proxy-credentials'

export type SessionCredential = Pick<
  InstagramCredentials,
  'sessionId' | 'csrfToken' | 'userId' | 'mid' | 'deviceId'
>
const fields = {
  sessionid: 'sessionId',
  csrftoken: 'csrfToken',
  ds_user_id: 'userId',
  mid: 'mid',
  ig_did: 'deviceId',
} as const

function validate(value: SessionCredential): SessionCredential {
  if (
    !value ||
    typeof value.sessionId !== 'string' ||
    !value.sessionId ||
    Object.values(value).some(
      (v) =>
        typeof v !== 'string' ||
        !v ||
        v.length > 4096 ||
        /[\s;]/.test(v) ||
        hasControlCharacter(v),
    ) ||
    (value.userId && !/^\d+$/.test(value.userId))
  )
    throw new Error('会话无效')
  return value
}

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

export function decodeCredential(credential?: Credential): SessionCredential {
  try {
    const raw = JSON.parse(Buffer.from(credential?.data ?? []).toString('utf8'))
    const value: SessionCredential = { sessionId: raw.sessionId }
    for (const key of Object.values(fields))
      if (raw[key] !== undefined) value[key] = raw[key]
    return validate(value)
  } catch {
    throw new ProviderError(status.INVALID_ARGUMENT, 'Instagram 会话无效')
  }
}

export function prepareCredential(input: Uint8Array): Credential {
  try {
    if (!input.length || input.length > 16384) throw new Error()
    const cookie = pastedCookie(Buffer.from(input).toString('utf8').trim())
    const value: Partial<SessionCredential> = {}
    const seen = new Set<string>()
    for (const part of cookie.split(';')) {
      if (!part.trim()) continue
      const index = part.indexOf('=')
      if (index < 1) throw new Error()
      const name = part.slice(0, index).trim()
      if (!(name in fields)) continue
      if (seen.has(name)) throw new Error()
      seen.add(name)
      value[fields[name as keyof typeof fields]] = part.slice(index + 1).trim()
    }
    return {
      data: Buffer.from(JSON.stringify(validate(value as SessionCredential))),
    }
  } catch {
    throw new ProviderError(
      status.INVALID_ARGUMENT,
      'Instagram Cookie 无效，请粘贴包含 sessionid 的浏览器 Cookie',
    )
  }
}
