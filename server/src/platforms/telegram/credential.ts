import { Buffer } from 'node:buffer'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'
import type { Credential } from '../protocol.ts'

/**
 * What a Telegram account's credential holds: the MTProto session (its
 * authorization key, as the library's session string) and the application
 * it was signed in as, so that an account keeps working when the admin
 * enters another application later.
 */
export interface SessionCredential {
  session: string
  apiId: number
  apiHash: string
}

const MAX_SESSION = 4096

export function encodeCredential(value: SessionCredential): Credential {
  return { data: Buffer.from(JSON.stringify(value)) }
}

export function decodeCredential(credential?: Credential): SessionCredential {
  try {
    const raw = JSON.parse(Buffer.from(credential?.data ?? []).toString('utf8'))
    if (
      typeof raw.session !== 'string' ||
      !raw.session ||
      raw.session.length > MAX_SESSION ||
      !Number.isSafeInteger(raw.apiId) ||
      raw.apiId < 1 ||
      typeof raw.apiHash !== 'string' ||
      !raw.apiHash
    )
      throw new Error('invalid')
    return { session: raw.session, apiId: raw.apiId, apiHash: raw.apiHash }
  } catch {
    throw new ProviderError(status.INVALID_ARGUMENT, 'Telegram 会话无效')
  }
}
