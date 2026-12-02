// A player card's media hosted elsewhere (FxTwitter's `media.external`): a
// YouTube, Bandcamp or Bilibili embed and the like. Atmosphere also makes
// one from a YouTube link in the text of a post without a card. None of it
// is a file to download as the post's media; the post keeps the embed's
// address and size, and its thumbnail when the source gives one.

import { Resource } from '../protocol.ts'
import type { ExternalMedia } from '@midden/shared'

/** What the post's thumbnail of its external media is saved as. */
export const EXTERNAL_PURPOSE = 'external'

const YOUTUBE_THUMBNAIL =
  /^\/vi\/[\w-]+\/(?:maxresdefault|sddefault|hqdefault)\.jpg$/

function webURL(value: unknown, https = false): URL | undefined {
  if (typeof value !== 'string' || !value) return
  try {
    const url = new URL(value)
    if (
      (https ? ['https:'] : ['https:', 'http:']).includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url
  } catch {}
}

function dimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined
}

/**
 * The external media of a post, and the resource of its thumbnail; none
 * without a usable address.
 */
export function externalMedia(
  item: any,
): { media: ExternalMedia; thumbnail?: Resource } | undefined {
  const url = webURL(item?.url)
  if (!url) return
  const width = dimension(item.width)
  const height = dimension(item.height)
  const media: ExternalMedia = {
    url: url.href,
    ...(width && height ? { width, height } : {}),
  }
  const image = webURL(item.thumbnail_url, true)
  if (!image) return { media }
  return {
    media,
    thumbnail: Resource.fromPartial({
      url: image.href,
      kind: 'image',
      purpose: EXTERNAL_PURPOSE,
      // The address names the image: a later capture reuses the file.
      immutableKey: `x:external:${image.href}`,
    }),
  }
}

/**
 * What to download instead when YouTube has no `maxresdefault` for a
 * video, which it answers 404 for when the upload is below 720p:
 * `sddefault`, then `hqdefault`, which every video has. Atmosphere always
 * names `maxresdefault`.
 */
export function externalThumbnailFallbacks(image: string): string[] {
  const url = webURL(image, true)
  if (
    !url ||
    !['img.youtube.com', 'i.ytimg.com'].includes(url.hostname) ||
    !YOUTUBE_THUMBNAIL.test(url.pathname)
  )
    return []
  const names = ['maxresdefault', 'sddefault', 'hqdefault']
  const at = names.findIndex((name) => url.pathname.endsWith(`/${name}.jpg`))
  return names.slice(at + 1).map((name) => {
    const next = new URL(url)
    next.pathname = url.pathname.replace(/[^/]+\.jpg$/, `${name}.jpg`)
    return next.href
  })
}
