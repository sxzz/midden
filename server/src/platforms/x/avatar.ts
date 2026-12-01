import { avatarImmutableKey } from './entities.ts'
import { avatarThumbnail, bannerThumbnail } from './thumbnails.ts'
import type { FetchResponse, Resource } from '../protocol.ts'

// Probe only X's image CDN. Keep the upstream metadata and raw response intact.
// An avatar path names one particular image, so an original found once stays.
const maxKnownOriginals = 5000
const knownOriginals = new Map<string, string>()

export async function preferOriginalAvatars(
  result: FetchResponse,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  known = knownOriginals,
): Promise<void> {
  const resolved = new Map<string, string>()
  for (const resource of result.resources) {
    if (resource.purpose !== 'avatar' || !avatarImmutableKey(resource.url))
      continue
    const original = resource.url
    const candidate = new URL(original)
    if (!/_normal\.[^/.]+$/.test(candidate.pathname)) continue
    candidate.pathname = candidate.pathname.replace(/_normal(\.[^/.]+)$/, '$1')
    if (known.has(original)) resolved.set(original, known.get(original)!)
    if (!resolved.has(original)) {
      let selected = original
      try {
        const response = await fetcher(candidate.href, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
          headers: { Accept: 'image/*', Range: 'bytes=0-0' },
        })
        try {
          if (
            response.ok &&
            response.headers
              .get('content-type')
              ?.toLowerCase()
              .startsWith('image/')
          ) {
            selected = candidate.href
            known.set(original, selected)
            while (known.size > maxKnownOriginals)
              known.delete(known.keys().next().value!)
          }
        } finally {
          await response.body?.cancel()
        }
      } catch {}
      resolved.set(original, selected)
    }
    resource.url = resolved.get(original)!
    resource.immutableKey = avatarImmutableKey(resource.url)
    const thumbnail = avatarThumbnail(resource.url)
    if (thumbnail) resource.thumbnailUrl = thumbnail
    else delete resource.thumbnailUrl
  }
}

const NORMAL = /_normal(\.[^/.]+)$/

/**
 * A listed account's image as a capture of its profile keeps it, without
 * asking the CDN first: the avatar's upload in place of the list's
 * `_normal` (which its download falls back to when the upload is refused,
 * as `preferOriginalAvatars` would, see `mediaFallbacks`), with the
 * `_200x200` thumbnail; the banner as listed, with its `600x200`.
 */
export function listedMedia(resource: Resource): Resource {
  if (resource.purpose === 'avatar' && avatarImmutableKey(resource.url)) {
    const url = new URL(resource.url)
    url.pathname = url.pathname.replace(NORMAL, '$1')
    const thumbnail = avatarThumbnail(url.href)
    const { thumbnailUrl: _, ...rest } = resource
    return {
      ...rest,
      url: url.href,
      immutableKey: avatarImmutableKey(url.href),
      ...(thumbnail ? { thumbnailUrl: thumbnail } : {}),
    }
  }
  if (resource.purpose === 'banner') {
    const thumbnail = bannerThumbnail(resource.url)
    return {
      ...resource,
      immutableKey: resource.immutableKey || `x:banner:${resource.url}`,
      ...(thumbnail ? { thumbnailUrl: thumbnail } : {}),
    }
  }
  return resource
}
