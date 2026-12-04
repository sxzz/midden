import { threadsShortcodeToMediaId } from '@fxembed/atmosphere/providers/threads/shortcode'
import { ResolveResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'

export const hosts = [
  'threads.com',
  'www.threads.com',
  'threads.net',
  'www.threads.net',
]
export const ORIGIN = 'https://www.threads.com'
/** Threads usernames are Instagram's: no dot at either end, nor two together. */
export const handlePattern = /^(?!.*\.\.)\w(?:[\w.]{0,28}\w)?$/
const SHORTCODE = /^[\w-]{1,20}$/
// A profile's own tabs are the profile.
const PROFILE_TABS = new Set(['', 'replies', 'media', 'reposts'])

/** A post's page: under its author's handle when known, else Threads' short link. */
export function postURL(shortcode: string, handle?: string): string {
  return handle && handlePattern.test(handle)
    ? `${ORIGIN}/@${handle.toLowerCase()}/post/${shortcode}`
    : `${ORIGIN}/t/${shortcode}`
}

export const profileURL = (handle: string) =>
  `${ORIGIN}/@${handle.toLowerCase()}`

function postTarget(shortcode: string, handle?: string): ResolveResponse {
  return ResolveResponse.fromPartial({
    url: postURL(shortcode, handle),
    platform: 'threads',
    kind: 'post',
    externalId: threadsShortcodeToMediaId(shortcode),
  })
}

export function profileTarget(handle: string): ResolveResponse {
  return ResolveResponse.fromPartial({
    url: profileURL(handle),
    platform: 'threads',
    kind: 'profile',
    externalId: `handle:${handle.toLowerCase()}`,
    refreshOnSubmit: true,
    collection: true,
  })
}

export function resolveTarget(raw: string): ResolveResponse {
  try {
    const url = new URL(raw.trim())
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !hosts.includes(url.hostname)
    )
      throw new Error()
    const short = url.pathname.match(/^\/t\/([^/]+)\/?$/)
    if (short && SHORTCODE.test(short[1]!)) return postTarget(short[1]!)
    const match = url.pathname.match(/^\/@([^/]+)(?:\/(.*))?$/)
    const handle = match?.[1]?.toLowerCase()
    if (!handle || !handlePattern.test(handle)) throw new Error()
    const rest = match![2] ?? ''
    const post = rest.match(/^post\/([^/]+)(?:\/media)?$/)
    if (post && SHORTCODE.test(post[1]!)) return postTarget(post[1]!, handle)
    if (PROFILE_TABS.has(rest)) return profileTarget(handle)
    throw new Error()
  } catch {
    throw new ProviderError(status.INVALID_ARGUMENT, '不支持的 Threads 链接')
  }
}
