import { guard, type Platform } from '../platform.ts'
import { ResolveResponse, Visibility, type FetchRequest } from '../protocol.ts'
import { status } from '../rpc.ts'
import { articleId, articlePost } from './article-post.ts'
import { listedMedia } from './avatar.ts'
import { decodeCredential, prepareCredential } from './credential.ts'
import { entityTypes } from './entity-schemas.ts'
import { identifyHandle } from './identify.ts'
import { postURL } from './links.ts'
import { ProviderError } from './provider.ts'
import { listRelations } from './relations.ts'
import { hosts, profileTarget, resolveTarget } from './resolve.ts'
import { checkSession } from './session.ts'
import { CaptureStrategy } from './strategy.ts'
import { mediaFallbacks } from './thumbnails.ts'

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
const failure = (code: status, message: string) =>
  new ProviderError(code, message)

export function createXPlatform(
  strategy = new CaptureStrategy(),
  connectionCheck = checkSession,
  relationsList = listRelations,
  identify = identifyHandle,
  articleLookup = articlePost,
): Platform {
  function validate(req: FetchRequest) {
    const target = resolveTarget(req.url)
    if (
      !target.externalId ||
      target.externalId !== req.externalId ||
      target.platform !== req.platform ||
      target.kind !== req.kind ||
      target.objectScope !== req.objectScope
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')
  }
  return {
    description: {
      protocolVersion: '1.0',
      adapterId: 'x',
      displayName: 'X',
      version: '0.4.0',
      hosts,
      entityTypes,
      providers: [
        {
          id: 'fxtwitter',
          defaultProvider: true,
          credentialHelp: '',
          authentication: 'none',
          entityTypes: entityTypes.map((t) => t.name),
          capabilities: capabilities(shared),
          visibilities: [Visibility.VISIBILITY_PUBLIC],
        },
        {
          id: 'x-session',
          defaultProvider: true,
          credentialHelp: 'x.com 的浏览器 Cookie，需包含 auth_token 和 ct0。',
          authentication: 'session',
          entityTypes: entityTypes.map((t) => t.name),
          capabilities: capabilities([
            ...shared,
            'connection.check',
            'credential.prepare',
            'credential.deferred',
          ]),
          visibilities: [
            Visibility.VISIBILITY_PUBLIC,
            Visibility.VISIBILITY_PRIVATE,
          ],
        },
      ],
    },
    resolve: resolveTarget,
    mediaFallbacks,
    prepareCredential(providerId, input) {
      if (providerId !== 'x-session')
        throw new ProviderError(status.UNIMPLEMENTED, '不支持导入凭据')
      return prepareCredential(input)
    },
    fetch: (req, signal) =>
      guard(signal, failure, (signal) => {
        validate(req)
        if (
          req.providerId === 'fxtwitter' &&
          !req.connectionId &&
          req.accessScope === 'public' &&
          !req.credential
        )
          return strategy.fetch(req, signal)
        if (
          req.providerId !== 'x-session' ||
          !req.connectionId ||
          req.accessScope !== `connection:${req.connectionId}`
        )
          throw new ProviderError(status.INVALID_ARGUMENT, '采集来源或账号无效')
        return strategy.fetch(
          req,
          signal,
          req.credentialDeferred && !req.credential
            ? undefined
            : decodeCredential(req.credential),
        )
      }),
    relations: {
      providerId: 'x-session',
      publicProviderId: 'fxtwitter',
      protectedPath: '/metadata/protected',
      counts: {
        following: '/metadata/following',
        followers: '/metadata/followers',
      },
      list: (req, signal) =>
        guard(signal, failure, (signal) => relationsList(req, signal)),
      listedMedia,
    },
    // Profiles are kept by their numeric user id only.
    identity: {
      providerId: 'x-session',
      target: (id) => ResolveResponse.fromPartial(profileTarget(id)),
      identify: (handle, signal, account) =>
        guard(signal, failure, (signal) =>
          identify(handle, signal, () => {
            const credential = account?.()
            return credential ? decodeCredential(credential) : undefined
          }),
        ),
    },
    // An article's own link, through the account (`article-post.ts`).
    articles: {
      providerId: 'x-session',
      idOf: articleId,
      postURL: (id) => postURL(id),
      post: (article, credential, signal) =>
        guard(signal, failure, (signal) =>
          articleLookup(decodeCredential(credential), article, signal),
        ),
    },
    checkConnection: (providerId, credential, signal) =>
      guard(signal, failure, (signal) => {
        if (providerId !== 'x-session')
          throw new ProviderError(status.INVALID_ARGUMENT, '不支持的账号来源')
        return connectionCheck(decodeCredential(credential), signal)
      }),
  }
}
