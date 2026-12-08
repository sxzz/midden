import { status } from '../rpc.ts'
import { postURL } from './links.ts'
import { ProviderError } from './provider.ts'
import type { ResolveResponse } from '../protocol.ts'
// FxEmbed mirrors X paths on its own domains. A subdomain only picks how the
// embed is rendered (direct media, gallery, text), never another object.
const mirrors = ['fxtwitter.com', 'fixupx.com']
const mirrorModes = ['www', 'd', 'dl', 'g', 't']
export const hosts = [
  ...['x.com', 'twitter.com'].flatMap((host) => [
    host,
    `www.${host}`,
    `mobile.${host}`,
  ]),
  ...mirrors.flatMap((host) => [
    host,
    ...mirrorModes.map((mode) => `${mode}.${host}`),
  ]),
]
export function resolveTarget(raw: string): ResolveResponse {
  let article = false
  try {
    const url = new URL(raw.trim())
    const mirror = mirrors.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    )
    // A mirrored post link may end with the language to translate it into.
    if (mirror)
      url.pathname = url.pathname.replace(
        /(\/status\/\d+(?:\/(?:photo|video)\/\d+)?)\/[A-Za-z]{2}(?:-[A-Za-z]{2,4})?\/?$/,
        '$1',
      )
    // An article's share link (`/<user>/article/<id>`) names the post that
    // publishes it, not the article: it is that post's link.
    const match =
      url.pathname.match(
        /^\/(?:\w{1,20}|i\/web)\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/,
      ) ?? url.pathname.match(/^\/(?!i\/)\w{1,20}\/article\/(\d+)\/?$/)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !hosts.includes(url.hostname)
    )
      throw new Error()
    if (match) {
      // The name before /status/ is kept in the link only, never read as the
      // author (see `postURL`). `/i/web/` and `/i/` links name no one and
      // take the stand-in, so submitting an old `/i/web/` link does not turn
      // a saved post's link back to it.
      const name = url.pathname.split('/', 2)[1]!
      return {
        url: postURL(match[1]!, name === 'i' ? undefined : name),
        platform: 'x',
        kind: 'post',
        objectScope: '',
        externalId: match[1],
        refreshOnSubmit: false,
        collection: false,
      }
    }
    // No source looks an article up by its own id (`/i/article/<id>`);
    // its post carries it.
    article = /^\/i\/article\/\d+\/?$/.test(url.pathname)
    if (article) throw new Error()
    const id = url.pathname.match(/^\/i\/user\/(\d+)\/?$/)
    if (id) return profileTarget(id[1]!)
    // A handle names no profile by itself: the core identifies it first. It
    // is kept as written, since FxTwitter finds some accounts only in their
    // own letter case.
    const spelled = url.pathname.match(/^\/(\w{1,15})\/?$/)?.[1]
    const handle = spelled?.toLowerCase()
    const reserved = new Set([
      'home',
      'explore',
      'search',
      'settings',
      'messages',
      'notifications',
      'compose',
      'intent',
      'share',
      'i',
      'login',
      'logout',
      'signup',
      'tos',
      'privacy',
      'about',
      'jobs',
      'download',
    ])
    if (spelled && handle && !reserved.has(handle))
      return {
        ...profileTarget(''),
        url: `https://x.com/${spelled}`,
        handle: spelled,
      }
    throw new Error()
  } catch {
    throw new ProviderError(
      status.INVALID_ARGUMENT,
      article
        ? '文章链接无法直接采集，请提交发布文章的动态链接'
        : '不支持的 X 链接',
    )
  }
}

/** The profile of the account with this id. */
export function profileTarget(id: string): ResolveResponse {
  return {
    url: `https://x.com/i/user/${id}`,
    platform: 'x',
    kind: 'profile',
    objectScope: '',
    externalId: id,
    refreshOnSubmit: true,
    collection: true,
  }
}
