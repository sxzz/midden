import type { VideoVariant } from '../protocol.ts'

// X serves each video as a few progressive MP4s of different sizes and an
// HLS playlist. The web plays the MP4s straight from video.twimg.com (see
// platform media in docs/architecture.md); the playlist needs a player library,
// so it is left out. FxTwitter lists the MP4s with their bitrate only: the
// size is in the path (`/vid/avc1/1280x720/…`, older `/vid/1280x720/…`).
const SIZE = /\/(\d{2,5})x(\d{2,5})\//

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined
}

/** The MP4 renditions among a video's `formats`, largest first. */
export function videoVariants(formats: unknown): VideoVariant[] {
  if (!Array.isArray(formats)) return []
  const seen = new Set<string>()
  const out: VideoVariant[] = []
  for (const format of formats) {
    const url = typeof format?.url === 'string' ? format.url : ''
    if (!url || seen.has(url)) continue
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !/\.mp4$/i.test(parsed.pathname) ||
      (format.container !== undefined && format.container !== 'mp4') ||
      // HEVC does not play in most browsers. X's own API names it only in
      // the path.
      format.codec === 'hevc' ||
      parsed.pathname.includes('/hevc/')
    )
      continue
    seen.add(url)
    const size = SIZE.exec(parsed.pathname)
    const width = positive(format.width) ?? (size ? Number(size[1]) : undefined)
    const height =
      positive(format.height) ?? (size ? Number(size[2]) : undefined)
    const bitrate = positive(format.bitrate)
    out.push({
      url,
      ...(bitrate ? { bitrate } : {}),
      ...(width && height ? { width, height } : {}),
    })
  }
  return out.toSorted(
    (a, b) =>
      (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) ||
      (b.bitrate ?? 0) - (a.bitrate ?? 0),
  )
}
