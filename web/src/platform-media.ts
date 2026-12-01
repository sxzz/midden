// Post media is shown from this server's copy; the platform's CDN (X's
// pbs.twimg.com and video.twimg.com) stands in where there is no file here
// (downloading, failed, removed) or it fails to load, and serves a video's
// smaller renditions. The server says where (`Asset.platform`,
// platform media in docs/architecture.md). No cookie and no referrer go with these
// requests: the page's referrer policy is no-referrer (index.html, and the
// Worker's headers).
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
  // No file here: what the platform has, or had (removed media).
  if (!asset.platform && asset.state !== 'removed' && !asset.restoring) return
  return asset.kind === 'video'
    ? 'video'
    : asset.kind === 'image'
      ? 'image'
      : undefined
}

/**
 * Media that can be shown now: saved here, or on the platform while it
 * downloads or after its download failed. Removed media keeps its own
 * presentation (`keptSource`).
 */
export const isShown = (asset: Asset) =>
  asset.state === 'ready' ||
  ((asset.state === 'pending' || asset.state === 'failed') && !!asset.platform)

/**
 * Media the viewer can open: shown here, or removed (or downloading again
 * after a restore) and still on the platform, which it is shown from, or
 * at least with the thumbnail its removal kept (where restore is).
 */
export const isViewable = (asset: Asset) =>
  !!mediaKind(asset) &&
  (isShown(asset) ||
    ((asset.state === 'removed' || !!asset.restoring) &&
      (!!asset.platform || !!asset.thumbnail_url)))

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
  /** The platform's copy, tried when ours fails to load. */
  fallback?: string
}

/** Our own copy for a slot: the small derived image in lists. */
function ownImage(asset: Asset, slot: ImageSlot): string | undefined {
  if (slot === 'thumb' && asset.thumbnail && asset.thumbnail_url)
    return asset.thumbnail_url
  return asset.url || undefined
}

/** The first address, the second in its place or when the first fails. */
function preferOwn(own: string | undefined, platform: string | undefined) {
  if (own) return { src: own, ...(platform ? { fallback: platform } : {}) }
  return { src: platform ?? '' }
}

/** The platform's image at the slot's size, for an image. */
const platformOf = (asset: Asset, slot: ImageSlot) =>
  asset.platform && asset.kind === 'image'
    ? platformImage(asset.platform.url, slot)
    : undefined

/**
 * An image to show: ours, else the platform's; with no file here (removed
 * media) the thumbnail kept stands in when the platform's fails too.
 */
export function imageSource(asset: Asset, slot: ImageSlot): ImageSource {
  const own = ownImage(asset, slot)
  const platform = platformOf(asset, slot)
  if (own || !asset.thumbnail_url) return preferOwn(own, platform)
  return preferOwn(platform, asset.thumbnail_url)
}

/** A video's still: ours, else the platform's. Empty when there is none. */
export function posterSource(asset: Asset): ImageSource {
  return preferOwn(asset.thumbnail_url, asset.platform?.poster)
}

/**
 * Removed media (or media a restore downloads again) by the thumbnail its
 * removal kept, else the platform's small size or poster.
 */
export function keptSource(asset: Asset): ImageSource {
  return preferOwn(
    asset.thumbnail_url,
    asset.kind === 'video'
      ? asset.platform?.poster
      : platformOf(asset, 'thumb'),
  )
}

/** One source a video can play from, as its quality menu lists it. */
export interface VideoChoice {
  /** `saved` for our file, else the label. */
  key: string
  /** `1080p`, or the local copy label for our file. */
  label: string
  url: string
  /** The short edge in pixels, when known. */
  edge?: number
  saved?: true
}

export const SAVED_LABEL = '本站资源'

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
 * The sources of a video: our file first (the highest quality) once saved,
 * then the platform's renditions largest first, one per size (or the one a
 * capture downloads while they are not known).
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
    out.unshift({
      key: 'saved',
      label: SAVED_LABEL,
      url: asset.url,
      saved: true,
    })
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
 * What auto plays: the largest platform rendition whose short edge fits the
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

/**
 * What the viewer asks for: our file (`saved`, the default), auto (the
 * platform's rendition that fits the screen), or a rendition by key.
 */
export type VideoMode = 'saved' | 'auto' | string

/** Our file, else the platform's largest rendition. */
const best = (choices: readonly VideoChoice[]) =>
  choices.find((choice) => choice.saved) ?? choices[0]

/**
 * The source for `mode`: the one named; for `saved`, or one not offered,
 * our file or else the platform's largest; for auto the fitting one.
 */
export function chooseSource(
  choices: readonly VideoChoice[],
  mode: VideoMode,
  screen: Screen,
): VideoChoice | undefined {
  if (mode === 'auto') return autoChoice(choices, screen)
  return (
    (mode !== 'saved' && choices.find((choice) => choice.key === mode)) ||
    best(choices)
  )
}

/**
 * Where a source that failed (an error, or no data in time) goes on: our
 * file to the platform's largest rendition, a platform rendition to our
 * file; never to one that failed already.
 */
export function fallbackSource(
  choices: readonly VideoChoice[],
  failed: VideoChoice,
  tried: ReadonlySet<string> = new Set(),
): VideoChoice | undefined {
  const next = failed.saved
    ? choices.find((choice) => !choice.saved)
    : choices.find((choice) => choice.saved)
  return next && next.key !== failed.key && !tried.has(next.key)
    ? next
    : undefined
}
