import { guard, type Platform } from '../platform.ts'
import { Visibility, type FetchRequest } from '../protocol.ts'
import { status } from '../rpc.ts'
import { decodeCredential, prepareCredential } from './credential.ts'
import { entityTypes, version } from './entities.ts'
import { ProviderError } from './errors.ts'
import { hosts, resolveTarget } from './resolve.ts'
import {
  CaptureStrategy,
  RETIRED_PROVIDERS,
  SESSION_PROVIDER,
} from './strategy.ts'
import { ThreadsWeb } from './web.ts'

const failure = (code: status, message: string) =>
  new ProviderError(code, message)
const NUMERIC = /^\d+$/

/**
 * Threads, read signed in to threads.com with the Threads account selected
 * (its cookies). Without one it does not read: visitors were refused more
 * and more (2026-12), and a capture waiting for that to pass might never
 * end.
 */
export function createThreadsPlatform(
  strategy = new CaptureStrategy(),
  fetcher: typeof fetch = fetch,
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
    if (
      req.providerId !== SESSION_PROVIDER ||
      !req.connectionId ||
      req.accessScope !== `connection:${req.connectionId}`
    )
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
          id: SESSION_PROVIDER,
          defaultProvider: true,
          credentialHelp:
            'threads.com 的浏览器 Cookie，需包含 sessionid 和 csrftoken。',
          authentication: 'session',
          entityTypes: entityTypes.map((t) => t.name),
          capabilities: [
            'capture.fetch',
            'capture.related',
            'capture.page',
            'capture.canonical',
            'capture.prefetch',
            'connection.check',
            'credential.prepare',
            'content.text',
            'entity.graph',
            'source.raw',
            'media.image',
            'media.video',
          ].map((name) => ({ name, major: 1, minor: 0 })),
          visibilities: [Visibility.VISIBILITY_PRIVATE],
        },
      ],
    },
    retiredProviders: RETIRED_PROVIDERS,
    resolve: resolveTarget,
    prepareCredential(providerId, input) {
      if (providerId !== SESSION_PROVIDER)
        throw new ProviderError(status.UNIMPLEMENTED, '不支持导入凭据')
      return prepareCredential(input)
    },
    fetch: (req, signal) =>
      guard(signal, failure, (signal) => {
        validate(req)
        return strategy.fetch(req, signal, decodeCredential(req.credential))
      }),
    checkConnection: (providerId, credential, signal) =>
      guard(signal, failure, (signal) => {
        if (providerId !== SESSION_PROVIDER)
          throw new ProviderError(status.INVALID_ARGUMENT, '不支持的账号来源')
        return new ThreadsWeb(
          signal,
          decodeCredential(credential),
          fetcher,
        ).viewer()
      }),
  }
}
