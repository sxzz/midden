import { externalThumbnailFallbacks } from './external.ts'

// The smaller renditions X's image CDN serves, used as thumbnails. Checked
// against pbs.twimg.com: `name` is one of thumb (a 150 px square crop),
// tiny (64), 240x240, 360x360, small (680), 900x900, medium (1200), large
// (2048) and orig; all but thumb fit the image in that box, never enlarging
// it. `small` is the smallest at least 400 px on the long edge. The
// `format` parameter picks the encoding (WebP is about a third of the JPEG,
// a twentieth of a PNG), and it and `name` only take effect without an
// extension in the path: a video poster's `.jpg?name=small` is the full
// size. Profile images come in fixed sizes by suffix (_normal 48, _bigger
// 73, _200x200, _400x400, none for the upload), banners by a last path
// segment (300x100, 600x200, 1500x500 and others).
//
// Banners uploaded before X's 3:1 headers (2014) were 2:1. Checked on
// 2026-12-06 with two from 2012 and 2013: the CDN answers 404 for their
// bare address, which names the upload, and serves the sizes, of which
// `ipad_retina` (1252x626) is the whole picture at its own resolution;
// `1500x500` is it enlarged and cut to 3:1. For a later banner the bare
// address is the 1500x500 upload and `ipad_retina` a 2:1 cut of it.

const CDN = 'pbs.twimg.com'
/** The long edge of `name=small`. */
export const SMALL_EDGE = 680
const MEDIA_PATH =
  /^\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//
const AVATAR =
  /^(\/profile_images\/\d+\/[^/]+?)(_normal|_bigger|_mini|_x96|_200x200|_400x400)?(\.\w+)?$/
const BANNER = /^(\/profile_banners\/\d+\/\d+)(?:\/[^/]+)?$/
const BARE_BANNER = /^\/profile_banners\/\d+\/\d+$/
// Sizes asked for when a banner's bare address is refused: the 2:1
// picture old banners have, then the largest 3:1 one.
const BANNER_FALLBACKS = ['ipad_retina', '1500x500']

function cdnURL(value: string): URL | undefined {
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      url.hostname === CDN &&
      !url.username &&
      !url.password &&
      !url.port
    )
      return url
  } catch {}
}

/**
 * The thumbnail of a post's image, or of a video by its poster: `small` as
 * WebP. None for an image already no larger than that, which stands for
 * itself; a poster off the CDN is used as it is.
 */
export function mediaThumbnail(
  image: string,
  size: { width?: number; height?: number },
  poster = false,
): string | undefined {
  const url = cdnURL(image)
  if (!url || !MEDIA_PATH.test(url.pathname)) return poster ? image : undefined
  const edge = Math.max(size.width ?? 0, size.height ?? 0)
  if (!poster && edge && edge <= SMALL_EDGE) return
  url.pathname = url.pathname.replace(/\.\w+$/, '')
  url.search = '?format=webp&name=small'
  return url.href
}

/**
 * An avatar's 200 px size, enough for the at most 96 px it is shown at;
 * none when the avatar is that size or smaller already.
 */
export function avatarThumbnail(avatar: string): string | undefined {
  const url = cdnURL(avatar)
  const match = url && AVATAR.exec(url.pathname)
  if (!url || !match) return
  const [, base, suffix, extension = ''] = match
  if (suffix && suffix !== '_400x400') return
  url.pathname = `${base}_200x200${extension}`
  return url.href
}

/**
 * A picture of some 20 KB for a list of Telegram's: a post's image or
 * video still fitted in 360 px, uncropped (thumb would crop a square), an
 * avatar at 200 px. JPEG, as the Bot API does not say it takes a WebP
 * thumbnail. Undefined for anything else.
 */
export function listThumbnail(image: string): string | undefined {
  const url = cdnURL(image)
  if (!url) return
  if (!MEDIA_PATH.test(url.pathname)) return avatarThumbnail(image)
  url.pathname = url.pathname.replace(/\.\w+$/, '')
  url.search = '?format=jpg&name=360x360'
  return url.href
}

/** A banner's 600 by 200 size. */
export function bannerThumbnail(banner: string): string | undefined {
  const url = cdnURL(banner)
  const match = url && BANNER.exec(url.pathname)
  if (!url || !match) return
  url.pathname = `${match[1]}/600x200`
  url.search = ''
  return url.href
}

// Sizes asked for after `orig`, largest first. Each fits the image in its
// box, so the aspect ratio stays.
const FALLBACK_NAMES = ['4096x4096', 'large']

/**
 * What to download instead when the CDN refuses an avatar's upload, a
 * banner's bare address, or a post image's `orig` (or YouTube an external
 * media's thumbnail, see `externalThumbnailFallbacks`). For `orig`, which X
 * answers 404 for on some images: the next sizes down, then the address
 * without any query, which serves its default size; on 2026-12-02 one image
 * answered 404 to every `name` (and `format`) and 200 only to the plain
 * `/media/<id>.jpg`. For an old banner: `BANNER_FALLBACKS`. The asset then
 * records the address it got (`source_url`) and keeps the banner's key, so
 * later captures of the same banner reuse that file.
 */
export function mediaFallbacks(image: string): string[] {
  const external = externalThumbnailFallbacks(image)
  if (external.length) return external
  const url = cdnURL(image)
  // An avatar's upload, which the CDN does not keep for every account: its
  // `_normal`, what `preferOriginalAvatars` keeps when it finds none.
  const avatar = url && AVATAR.exec(url.pathname)
  if (avatar && !avatar[2]) {
    url.pathname = `${avatar[1]}_normal${avatar[3] ?? ''}`
    return [url.href]
  }
  if (url && BARE_BANNER.test(url.pathname))
    return BANNER_FALLBACKS.map((size) => {
      const next = new URL(url)
      next.pathname += `/${size}`
      next.search = ''
      return next.href
    })
  if (!url || !url.pathname.startsWith('/media/')) return []
  if (url.searchParams.get('name') !== 'orig') return []
  const sized = FALLBACK_NAMES.map((name) => {
    const next = new URL(url)
    next.searchParams.set('name', name)
    return next.href
  })
  const plain = new URL(url)
  plain.search = ''
  // Without an extension, the format names it; JPEG when none does.
  if (!/\.\w+$/.test(plain.pathname))
    plain.pathname += `.${url.searchParams.get('format') || 'jpg'}`
  return [...sized, plain.href]
}
