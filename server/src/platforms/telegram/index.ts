import { guard, type Platform } from '../platform.ts'
import { Visibility, type FetchRequest } from '../protocol.ts'
import { status } from '../rpc.ts'
import { decodeCredential } from './credential.ts'
import { entityTypes, version } from './entities.ts'
import { ProviderError } from './errors.ts'
import { memoryPeers, type PeerStore } from './peers.ts'
import { hosts, resolveTarget } from './resolve.ts'
import { CaptureStrategy } from './strategy.ts'
import type { TelegramConnector } from './api.ts'

/** The one provider: an account's MTProto session. */
export const TELEGRAM_PROVIDER = 'telegram-session'
const failure = (code: status, message: string) =>
  new ProviderError(code, message)
/** A channel's id, or a post's: its channel and message. */
const BY_ID = /^\d+(?::\d+)?$/

/**
 * Telegram channels, read as a user account over MTProto. `connector` is
 * where the accounts' clients come from (`mtproto.ts`; a fake in tests),
 * `peers` what each account has learned of the channels it reads (kept in
 * memory when not given).
 */
export function createTelegramPlatform(options: {
  connector: TelegramConnector
  peers?: PeerStore
  /** What the admin still has to set (the application), if anything. */
  setup?: () => string | undefined
}): Platform {
  const strategy = new CaptureStrategy(
    options.connector,
    options.peers ?? memoryPeers(),
  )
  function validate(req: FetchRequest) {
    const target = resolveTarget(req.url)
    if (
      // A channel or post is kept by id; its address may name the channel
      // by the username it had when captured.
      (target.externalId !== req.externalId && !BY_ID.test(req.externalId)) ||
      target.platform !== req.platform ||
      target.kind !== req.kind ||
      target.objectScope !== req.objectScope
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')
    if (
      req.providerId !== TELEGRAM_PROVIDER ||
      !req.connectionId ||
      req.accessScope !== `connection:${req.connectionId}`
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '采集来源或账号无效')
  }
  return {
    description: {
      protocolVersion: '1.0',
      adapterId: 'telegram',
      displayName: 'Telegram',
      version,
      hosts,
      entityTypes,
      providers: [
        {
          id: TELEGRAM_PROVIDER,
          defaultProvider: true,
          credentialHelp: '用账号的 Telegram 应用扫码登录。',
          authentication: 'session',
          entityTypes: entityTypes.map((t) => t.name),
          capabilities: [
            'capture.fetch',
            'capture.related',
            'capture.page',
            'capture.canonical',
            'capture.prefetch',
            'connection.check',
            'credential.deferred',
            // Signs accounts in itself (a QR code) rather than taking a
            // pasted credential (`credential.prepare`).
            'credential.login',
            'content.text',
            'entity.graph',
            'source.raw',
            'media.image',
            'media.video',
            'media.file',
          ].map((name) => ({ name, major: 1, minor: 0 })),
          visibilities: [
            Visibility.VISIBILITY_PUBLIC,
            Visibility.VISIBILITY_PRIVATE,
          ],
        },
      ],
    },
    resolve: resolveTarget,
    ...(options.setup ? { setup: options.setup } : {}),
    prepareCredential() {
      throw new ProviderError(
        status.UNIMPLEMENTED,
        'Telegram 账号通过扫码登录添加',
      )
    },
    fetch: (req, signal) =>
      guard(signal, failure, (signal) => {
        validate(req)
        return strategy.fetch(
          req,
          signal,
          // Withheld until asked for: a listed post needs none.
          req.credentialDeferred && !req.credential
            ? undefined
            : decodeCredential(req.credential),
        )
      }),
    checkConnection: (providerId, credential, signal) =>
      guard(signal, failure, (signal) => {
        if (providerId !== TELEGRAM_PROVIDER)
          throw new ProviderError(status.INVALID_ARGUMENT, '不支持的账号来源')
        return strategy.check(decodeCredential(credential), signal)
      }),
    media: {
      handles: (url) => strategy.handles(url),
      // No deadline of `guard`'s: a file takes as long as it is large.
      open: (req, signal) => strategy.open(req, signal),
    },
  }
}
