import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { forgetPreference } from './video-source'
import { VIDEO_HEAD_BYTES, ViewerPreload } from './viewer-preload'
import type { Asset } from './api'

const VID = 'https://video.twimg.com/amplify_video/1/vid/avc1'
const video = (id: string, extra: Partial<Asset> = {}): Asset =>
  ({
    id,
    position: 0,
    state: 'ready',
    sensitive: false,
    size: 1,
    kind: 'video',
    mime: 'video/mp4',
    url: `/media/${id}.mp4`,
    thumbnail_url: `/media/${id}.webp`,
    platform: { url: `${VID}/1280x720/${id}.mp4` },
    ...extra,
  }) as Asset
const image = (id: string): Asset =>
  ({
    id,
    position: 0,
    state: 'ready',
    sensitive: false,
    size: 1,
    kind: 'image',
    mime: 'image/jpeg',
    url: `/media/${id}.jpg`,
  }) as Asset

let fetches: { url: string; range: string | null; signal: AbortSignal }[]
beforeEach(() => {
  forgetPreference()
  fetches = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      fetches.push({
        url,
        range: new Headers(init.headers).get('range'),
        signal: init.signal!,
      })
      return new Response('')
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ViewerPreload', () => {
  const list = [
    video('v0'),
    image('i1'),
    video('v2'),
    image('i3'),
    video('v4'),
    video('v5'),
    video('v6', { state: 'pending', url: undefined, mime: undefined }),
  ]

  test('the beginning of the videos two either side, from the source they start from', () => {
    const preload = new ViewerPreload()
    preload.update(list, 3)
    // Ours, a range of the start; not the one shown, nothing further out.
    expect(fetches.map((f) => [f.url, f.range])).toEqual([
      ['/media/v2.mp4', `bytes=0-${VIDEO_HEAD_BYTES - 1}`],
      ['/media/v4.mp4', `bytes=0-${VIDEO_HEAD_BYTES - 1}`],
      ['/media/v5.mp4', `bytes=0-${VIDEO_HEAD_BYTES - 1}`],
    ])
    // Moving on: what left the window is let go, what came in readied, and
    // what stayed is not asked for again.
    preload.update(list, 5)
    expect(fetches[0]!.signal.aborted).toBe(true)
    expect(fetches[1]!.signal.aborted).toBe(false)
    expect(fetches.slice(3).map((f) => f.url)).toEqual([
      // Not saved yet: the platform's largest, as it would play.
      `${VID}/1280x720/v6.mp4`,
    ])
    preload.clear()
    expect(fetches.every((f) => f.signal.aborted)).toBe(true)
  })

  test('saving data, nothing is preloaded', () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    const preload = new ViewerPreload()
    preload.update(list, 3)
    expect(fetches).toEqual([])
  })
})
