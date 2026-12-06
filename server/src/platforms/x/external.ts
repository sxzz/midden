// A player card's media hosted elsewhere (FxTwitter's `media.external`): a
// YouTube, Bandcamp or Bilibili embed and the like. Atmosphere also makes
// one from a YouTube link in the text of a post without a card. None of it
// is a file to download as the post's media; the post keeps the embed's
// address and size, and its thumbnail when the source gives one.

import { Resource } from '../protocol.ts'
import type { ExternalMedia } from '@midden/shared'

/** What the post's thumbnail of its external media is saved as. */
export const EXTERNAL_PURPOSE = 'external'

const YOUTUBE_HOSTS = new Set(['img.youtube.com', 'i.ytimg.com'])
const YOUTUBE_THUMBNAIL =
  /^\/vi\/[\w-]+\/(?:maxresdefault|sddefault|hqdefault)\.jpg$/
// A thumbnail's path and what follows it: the video id, anything the link
// it came from had after the id, the file name, and a query.
const YOUTUBE_THUMBNAIL_PARTS =
  /^\/(vi|vi_webp)\/([\w-]+)(?:[^\w/-][\s\S]*)?\/([\w-]+\.(?:jpg|webp))(?:[?#][^/]*)?$/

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
 * A YouTube thumbnail's address as YouTube serves it. Atmosphere takes the
 * video id from a link in the post's text up to a space or `&`, so a share
 * link's `youtu.be/<id>?si=<tracking>` makes
 * `img.youtube.com/vi/<id>?si=<tracking>/maxresdefault.jpg`, which YouTube
 * answers 404 for; a `?t=` or a closing bracket after the id does the same.
 * The id is what the path starts with, the file name what it ends with; a
 * query is dropped, as YouTube needs none. Anything else is returned as it
 * is.
 */
export function youtubeThumbnail(image: string): string {
  let url: URL
  try {
    url = new URL(image)
  } catch {
    return image
  }
  if (!YOUTUBE_HOSTS.has(url.hostname)) return image
  const parts = YOUTUBE_THUMBNAIL_PARTS.exec(
    url.pathname + url.search + url.hash,
  )
  if (!parts) return image
  const [, folder, id, name] = parts
  url.pathname = `/${folder}/${id}/${name}`
  url.search = ''
  url.hash = ''
  return url.href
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
  const image = webURL(
    typeof item.thumbnail_url === 'string'
      ? youtubeThumbnail(item.thumbnail_url)
      : undefined,
    true,
  )
  if (!image) return { media }
  return { media, thumbnail: externalThumbnail(image.href) }
}

/** The resource of an external media's thumbnail at this address. */
export function externalThumbnail(image: string): Resource {
  return Resource.fromPartial({
    url: image,
    kind: 'image',
    purpose: EXTERNAL_PURPOSE,
    // The address names the image: a later capture reuses the file.
    immutableKey: `x:external:${image}`,
  })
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
    !YOUTUBE_HOSTS.has(url.hostname) ||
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
