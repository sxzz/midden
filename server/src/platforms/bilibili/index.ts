import { guard, type Platform } from '../platform.ts'
import { Visibility, type FetchRequest } from '../protocol.ts'
import { status } from '../rpc.ts'
import { BilibiliClient, type ClientOptions } from './client.ts'
import { entityTypes, postResult, profileResult, version } from './entities.ts'
import { ProviderError } from './errors.ts'
import { bilibiliMedia } from './media.ts'
import { hosts, parsePartId, resolveTarget, shortLink } from './resolve.ts'

/** The provider: Bilibili's web API as a visitor. */
export const PUBLIC_PROVIDER = 'bilibili-web'
/** What saving a Bilibili link is answered while only previews are made. */
export const SAVING_OFF = '暂不支持保存哔哩哔哩内容。'
const MAX_PREFETCH = 64 << 10

const failure = (code: status, message: string) =>
  new ProviderError(code, message)

export interface BilibiliOptions extends ClientOptions {
  /**
   * Save Bilibili links as other platforms' are. Off: links are previewed
   * only (`Platform.previewOnly`), as videos are large to keep.
   */
  saving?: boolean
}

/**
 * Bilibili's videos (each part on its own) and accounts, read as a
 * visitor: no account, 720P at most.
 */
export function createBilibiliPlatform(
  options: BilibiliOptions = {},
): Platform {
  const client = new BilibiliClient(options)

  function validate(req: FetchRequest) {
    const target = resolveTarget(req.url)
    if (
      target.externalId !== req.externalId ||
      target.platform !== req.platform ||
      target.kind !== req.kind ||
      target.objectScope !== req.objectScope
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')
    if (
      req.providerId !== PUBLIC_PROVIDER ||
      req.connectionId ||
      req.accessScope !== 'public' ||
      req.credential
    )
      throw new ProviderError(status.INVALID_ARGUMENT, '采集来源或账号无效')
  }

  async function fetchTarget(req: FetchRequest, signal: AbortSignal) {
    validate(req)
    if (req.kind === 'profile') {
      // An author's capture comes with its card, from the video it is of.
      if (req.prefetch.length && req.prefetch.length <= MAX_PREFETCH) {
        try {
          return profileResult(
            JSON.parse(req.prefetch.toString('utf8')),
            req.externalId,
          )
        } catch {
          // Asked anew below.
        }
      }
      const answer = await client.get(
        'x/web-interface/card',
        { mid: req.externalId, photo: 'true' },
        signal,
        'profile',
      )
      return profileResult(answer.data, req.externalId, answer)
    }
    const { bvid, part } = parsePartId(req.externalId)
    const answer = await client.get(
      'x/web-interface/wbi/view/detail',
      { bvid },
      signal,
    )
    return postResult(answer.data, bvid, part, answer)
  }

  return {
    description: {
      protocolVersion: '1.0',
      adapterId: 'bilibili',
      displayName: 'Bilibili',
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
          capabilities: [
            'capture.fetch',
            'capture.related',
            'capture.canonical',
            'capture.prefetch',
            'content.text',
            'entity.graph',
            'source.raw',
            'media.image',
            'media.video',
          ].map((name) => ({ name, major: 1, minor: 0 })),
          visibilities: [Visibility.VISIBILITY_PUBLIC],
        },
      ],
    },
    ...(options.saving ? {} : { previewOnly: SAVING_OFF }),
    // Videos are large: one is looked at before it is kept.
    linkAction: 'preview',
    resolve: resolveTarget,
    shortLinks: {
      normal: shortLink,
      expand: (url, signal) => client.expand(url, signal),
    },
    media: bilibiliMedia(client),
    prepareCredential() {
      throw new ProviderError(status.UNIMPLEMENTED, '不支持导入凭据')
    },
    fetch: (req, signal) =>
      guard(signal, failure, async (signal) => {
        const result = await fetchTarget(req, signal)
        // The capture takes only an answer of the identity it asked for.
        result.providerId = req.providerId
        return result
      }),
    checkConnection: () =>
      Promise.reject(
        new ProviderError(status.UNIMPLEMENTED, 'Bilibili 不使用采集账号'),
      ),
  }
}
