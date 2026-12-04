import { decodeCredential } from '../instagram/credential.ts'
import { guard, type Platform } from '../platform.ts'
import { Visibility, type FetchRequest } from '../protocol.ts'
import { status } from '../rpc.ts'
import { entityTypes, version } from './entities.ts'
import { ProviderError } from './errors.ts'
import { hosts, resolveTarget } from './resolve.ts'
import {
  CaptureStrategy,
  PUBLIC_PROVIDER,
  SESSION_PROVIDER,
} from './strategy.ts'

const failure = (code: status, message: string) =>
  new ProviderError(code, message)
const NUMERIC = /^\d+$/
const capabilities = (names: string[]) =>
  names.map((name) => ({ name, major: 1, minor: 0 }))
const shared = [
  'capture.fetch',
  'capture.related',
  'capture.page',
  'capture.canonical',
  'capture.prefetch',
  'content.text',
  'entity.graph',
  'source.raw',
  'media.image',
  'media.video',
]

/**
 * Threads: read without an account first; where that cannot read (a post
 * or account hidden from visitors, a rate limit), through the Instagram
 * account selected for Instagram, which is a Threads login too.
 */
export function createThreadsPlatform(
  strategy = new CaptureStrategy(),
): Platform {
  function validate(req: FetchRequest) {
    const target = resolveTarget(req.url)
    if (
      // A profile is addressed by its stable numeric id once known.
      (target.externalId !== req.externalId &&
        (target.kind !== 'profile' || !NUMERIC.test(req.externalId))) ||
      target.platform !== req.platform ||
      target.kind !== req.kind ||
      target.objectScope !== req.objectScope
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')
    const anonymous =
      req.providerId === PUBLIC_PROVIDER &&
      !req.connectionId &&
      req.accessScope === 'public' &&
      !req.credential
    const account =
      req.providerId === SESSION_PROVIDER &&
      !!req.connectionId &&
      req.accessScope === `connection:${req.connectionId}`
    if (!anonymous && !account)
      throw new ProviderError(status.INVALID_ARGUMENT, '采集来源或账号无效')
  }
  return {
    description: {
      protocolVersion: '1.0',
      adapterId: 'threads',
      displayName: 'Threads',
      version,
      hosts,
      entityTypes,
      providers: [
        {
          id: PUBLIC_PROVIDER,
          defaultProvider: true,
          credentialHelp: '',
          authentication: 'none',
          entityTypes: entityTypes.map((t) => t.name),
          capabilities: capabilities(shared),
          visibilities: [Visibility.VISIBILITY_PUBLIC],
        },
        {
          id: SESSION_PROVIDER,
          defaultProvider: true,
          credentialHelp: '',
          authentication: 'session',
          entityTypes: entityTypes.map((t) => t.name),
          // No import or check of its own: the account is Instagram's.
          capabilities: capabilities([...shared, 'credential.deferred']),
          visibilities: [
            Visibility.VISIBILITY_PUBLIC,
            Visibility.VISIBILITY_PRIVATE,
          ],
        },
      ],
    },
    accountsOf: 'instagram',
    resolve: resolveTarget,
    prepareCredential() {
      throw new ProviderError(
        status.UNIMPLEMENTED,
        'Threads 使用 Instagram 采集账号',
      )
    },
    fetch: (req, signal) =>
      guard(signal, failure, (signal) => {
        validate(req)
        return strategy.fetch(
          req,
          signal,
          req.providerId === SESSION_PROVIDER &&
            (!req.credentialDeferred || req.credential)
            ? decodeCredential(req.credential)
            : undefined,
        )
      }),
    checkConnection: (_providerId, _credential, signal) =>
      guard(signal, failure, () => {
        throw new ProviderError(
          status.UNIMPLEMENTED,
          'Threads 使用 Instagram 采集账号',
        )
      }),
  }
}
