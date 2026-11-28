// Post media shown from the platform's CDN first (X's pbs.twimg.com and
// video.twimg.com), with this server's copy as the fallback: the server
// says where (`Asset.platform`, docs/architecture.md「平台媒体」). No
// cookie and no referrer go with these requests: the page's referrer
// policy is no-referrer (index.html, and the Worker's headers).
import type { Asset } from './api'

export type PlatformMedia = NonNullable<Asset['platform']>
export type VideoVariant = NonNullable<PlatformMedia['variants']>[number]

/** What the media is, by its stored file or else by the platform's. */
export function mediaKind(asset: Asset): 'image' | 'video' | undefined {
  if (asset.mime) {
    if (asset.mime.startsWith('image/')) return 'image'
    if (asset.mime.startsWith('video/')) return 'video'
    return
  }
  if (!asset.platform) return
  return asset.kind === 'video'
    ? 'video'
    : asset.kind === 'image'
      ? 'image'
      : undefined
}

/** Media that can be shown now: saved here, or on the platform while it downloads. */
export const isShown = (asset: Asset) =>
  asset.state === 'ready' || (asset.state === 'pending' && !!asset.platform)

/** Where an image is shown: a list's tile, a post's page, the viewer. */
export type ImageSlot = 'thumb' | 'detail' | 'full'

// X's image CDN serves sizes by `name` (small: 680 px on the long edge,
// medium 1200, orig the upload), only for a path without an extension;
// `format` then picks the encoding. See server/src/platforms/x/thumbnails.ts.
const SIZES: Record<Exclude<ImageSlot, 'full'>, string> = {
  thumb: 'small',
  detail: 'medium',
}
const EXTENSION = /\.\w+$/
const SIZED_PATH =
  /^\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//

/** The platform's image at a size suited to `slot`; the address as given otherwise. */
export function platformImage(url: string, slot: ImageSlot): string {
  if (slot === 'full') return url
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  if (parsed.hostname !== 'pbs.twimg.com' || !SIZED_PATH.test(parsed.pathname))
    return url
  parsed.pathname = parsed.pathname.replace(EXTENSION, '')
  parsed.search = `?format=webp&name=${SIZES[slot]}`
  return parsed.href
}

export interface ImageSource {
  src: string
  /** This server's copy, tried when `src` fails to load. */
  fallback?: string
}

/** Our own copy for a slot: the small derived image in lists. */
function ownImage(asset: Asset, slot: ImageSlot): string | undefined {
  if (slot === 'thumb' && asset.thumbnail && asset.thumbnail_url)
    return asset.thumbnail_url
  return asset.url || undefined
}

/** An image to show: the platform's first, then ours. */
export function imageSource(asset: Asset, slot: ImageSlot): ImageSource {
  const own = ownImage(asset, slot)
  if (asset.platform && asset.kind === 'image')
    return {
      src: platformImage(asset.platform.url, slot),
      ...(own ? { fallback: own } : {}),
    }
  return { src: own ?? '' }
}

/** A video's still: the platform's, then ours. Empty when there is none. */
export function posterSource(asset: Asset): ImageSource {
  const own = asset.thumbnail_url
  const platform = asset.platform?.poster
  if (platform) return { src: platform, ...(own ? { fallback: own } : {}) }
  return { src: own ?? '' }
}

/** One source a video can play from, as its quality menu lists it. */
export interface VideoChoice {
  /** `saved` for our file, else the label. */
  key: string
  /** `1080p`, or 已保存 for our file. */
  label: string
  url: string
  /** The short edge in pixels, when known. */
  edge?: number
  saved?: true
}

export const SAVED_LABEL = '已保存'

// The size is in the address of X's renditions (`/vid/avc1/1280x720/…`).
const SIZE = /\/(\d{2,5})x(\d{2,5})\//
function sizeOf(variant: VideoVariant) {
  if (variant.width && variant.height)
    return { width: variant.width, height: variant.height }
  const match = SIZE.exec(variant.url)
  return match
    ? { width: Number(match[1]), height: Number(match[2]) }
    : undefined
}

/**
 * The sources of a video, largest first and our file last: the platform's
 * renditions (or the one a capture would download while they are not
 * known), one per size, then ours once saved.
 */
export function videoChoices(
  asset: Asset,
  variants = asset.platform?.variants,
): VideoChoice[] {
  const out: VideoChoice[] = []
  const platform = asset.platform
  const listed =
    platform && asset.kind === 'video'
      ? variants?.length
        ? variants
        : [{ url: platform.url }]
      : []
  for (const variant of listed) {
    const size = sizeOf(variant)
    const edge = size ? Math.min(size.width, size.height) : undefined
    const label = edge ? `${edge}p` : '原站'
    // Variants come largest first, and the highest bitrate of a size first.
    if (out.some((choice) => choice.key === label)) continue
    out.push({ key: label, label, url: variant.url, ...(edge ? { edge } : {}) })
  }
  out.sort((a, b) => (b.edge ?? 0) - (a.edge ?? 0))
  if (asset.state === 'ready' && asset.url)
    out.push({ key: 'saved', label: SAVED_LABEL, url: asset.url, saved: true })
  return out
}

export interface Screen {
  width: number
  height: number
  /** Device pixels per CSS pixel. */
  ratio: number
}

// Past 2× the extra pixels are not seen, and cost the visitor data.
const MAX_RATIO = 2

/**
 * What 自动 plays: the largest platform rendition whose short edge fits the
 * screen's, else the smallest; our file when the platform has none.
 */
export function autoChoice(
  choices: readonly VideoChoice[],
  screen: Screen,
): VideoChoice | undefined {
  const platform = choices.filter((choice) => !choice.saved)
  if (!platform.length) return choices.find((choice) => choice.saved)
  const limit =
    Math.min(screen.width, screen.height) *
    Math.min(screen.ratio || 1, MAX_RATIO)
  return (
    platform.find((choice) => !choice.edge || choice.edge <= limit) ??
    platform.at(-1)
  )
}

/** What the viewer asks for (自动, or a source by key) and gets. */
export type VideoMode = 'auto' | string

/** The source for `mode`: the one named, else as 自动 picks. */
export function chooseSource(
  choices: readonly VideoChoice[],
  mode: VideoMode,
  screen: Screen,
): VideoChoice | undefined {
  return (
    (mode !== 'auto' && choices.find((choice) => choice.key === mode)) ||
    autoChoice(choices, screen)
  )
}

/** Where a platform source that failed falls back to: our file, once. */
export function fallbackSource(
  choices: readonly VideoChoice[],
  failed: VideoChoice,
): VideoChoice | undefined {
  if (failed.saved) return
  return choices.find((choice) => choice.saved)
}
