import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  forgetPreference,
  savesData,
  STALL_MS,
  VideoSource,
} from './video-source'
import type { Asset } from './api'

const VID = 'https://video.twimg.com/amplify_video/1/vid/avc1'
const screen = () => ({ width: 1440, height: 900, ratio: 2 })

function asset(extra: Partial<Asset> = {}): Asset {
  return {
    id: `v${Math.random()}`,
    position: 0,
    state: 'ready',
    sensitive: false,
    size: 0,
    kind: 'video',
    mime: 'video/mp4',
    url: '/media/ours.mp4',
    platform: {
      url: `${VID}/1920x1080/a.mp4`,
      variants: [
        { url: `${VID}/1920x1080/a.mp4` },
        { url: `${VID}/1280x720/b.mp4` },
      ],
    },
    ...extra,
  } as Asset
}

/** A `<video>` whose playback the test drives. */
function player() {
  const video = document.createElement('video')
  let time = 0
  let paused = true
  Object.defineProperties(video, {
    currentTime: {
      get: () => time,
      set: (value: number) => {
        time = value
      },
    },
    paused: { get: () => paused },
  })
  video.play = vi.fn(async () => {
    paused = false
  })
  video.pause = vi.fn(() => {
    paused = true
  })
  video.load = vi.fn()
  return video
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('VideoSource', () => {
  beforeEach(() => {
    forgetPreference()
  })

  test('plays our file by default, with no referrer', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    expect(video.getAttribute('src')).toBe('/media/ours.mp4')
    expect(video.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(source.state.value).toMatchObject({
      mode: 'saved',
      active: { label: '本站资源' },
    })
    expect(video.play).toHaveBeenCalled()
  })

  test('saving data: auto, the platform’s rendition that fits', () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    const video = player()
    const phone = () => ({ width: 390, height: 844, ratio: 2 })
    const source = new VideoSource(video, asset(), {
      onFail: vi.fn(),
      screen: phone,
    })
    source.start()
    expect(source.state.value).toMatchObject({
      mode: 'auto',
      active: { label: '720p' },
    })
    expect(video.getAttribute('src')).toBe(`${VID}/1280x720/b.mp4`)
    expect(savesData({ effectiveType: '3g' })).toBe(true)
    expect(savesData({ effectiveType: '4g' })).toBe(false)
    expect(savesData({ saveData: false })).toBe(false)
    // A browser that says nothing (Safari): the usual default.
    expect(savesData({})).toBe(false)
    vi.stubGlobal('navigator', {})
    expect(savesData()).toBe(false)
  })

  test('switching quality keeps the position and playing', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    video.dispatchEvent(new Event('loadeddata'))
    video.currentTime = 42
    source.select('720p')
    expect(video.getAttribute('src')).toBe(`${VID}/1280x720/b.mp4`)
    expect(source.state.value).toMatchObject({
      mode: '720p',
      active: { label: '720p' },
    })
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(42)
    expect(video.paused).toBe(false)
    // Kept for the next video of the page.
    const next = new VideoSource(player(), asset(), {
      onFail: vi.fn(),
      screen,
    })
    expect(next.state.value.mode).toBe('720p')
    source.select('saved')
    expect(video.getAttribute('src')).toBe('/media/ours.mp4')
  })

  test('our file erroring or sending nothing in time gives way to the platform’s largest, where it was', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    video.dispatchEvent(new Event('loadeddata'))
    video.currentTime = 7
    video.dispatchEvent(new Event('error'))
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    expect(source.state.value.active?.label).toBe('1080p')
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(7)

    const slow = player()
    const stalled = new VideoSource(slow, asset(), { onFail: vi.fn(), screen })
    stalled.start()
    vi.advanceTimersByTime(STALL_MS - 1)
    expect(slow.getAttribute('src')).toBe('/media/ours.mp4')
    vi.advanceTimersByTime(1)
    expect(slow.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    // Slow too, with ours given up on: it is waited for, not ended.
    vi.advanceTimersByTime(STALL_MS * 2)
    expect(slow.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
  })

  test('a smaller size failing goes back to our file', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    source.select('720p')
    video.dispatchEvent(new Event('error'))
    expect(video.getAttribute('src')).toBe('/media/ours.mp4')
  })

  test('no file here: the platform’s sizes play in turn, the last failing the end', () => {
    const onFail = vi.fn()
    const video = player()
    const source = new VideoSource(
      video,
      asset({ state: 'removed', mime: undefined, url: undefined }),
      { onFail, screen },
    )
    source.start()
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    video.dispatchEvent(new Event('loadeddata'))
    video.currentTime = 3
    video.dispatchEvent(new Event('error'))
    // The next size, where it was, the menu still there to pick from.
    expect(video.getAttribute('src')).toBe(`${VID}/1280x720/b.mp4`)
    expect(source.state.value.active?.label).toBe('720p')
    expect(source.state.value.choices).toHaveLength(2)
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(3)
    expect(onFail).not.toHaveBeenCalled()
    video.dispatchEvent(new Event('error'))
    expect(onFail).toHaveBeenCalledOnce()
    // Slow is not failed: it is waited for.
    const slow = player()
    const waited = new VideoSource(
      slow,
      asset({ state: 'removed', mime: undefined, url: undefined }),
      { onFail, screen },
    )
    waited.start()
    vi.advanceTimersByTime(STALL_MS * 3)
    expect(slow.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
  })

  test('both sides failing goes on to the platform’s other sizes, then ends', () => {
    const onFail = vi.fn()
    const video = player()
    const source = new VideoSource(video, asset(), { onFail, screen })
    source.start()
    video.dispatchEvent(new Event('error'))
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    video.dispatchEvent(new Event('error'))
    expect(video.getAttribute('src')).toBe(`${VID}/1280x720/b.mp4`)
    expect(onFail).not.toHaveBeenCalled()
    video.dispatchEvent(new Event('error'))
    expect(onFail).toHaveBeenCalledOnce()
  })

  test('renditions not known: our file and the stored link, nothing asked', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const item = asset({ platform: { url: `${VID}/1920x1080/a.mp4` } })
    const source = new VideoSource(player(), item, { onFail: vi.fn(), screen })
    source.start()
    expect(source.state.value.choices.map((c) => c.label)).toEqual([
      '本站资源',
      '1080p',
    ])
    expect(fetch).not.toHaveBeenCalled()
  })

  test('stopping ends the request and ignores what follows', () => {
    const onFail = vi.fn()
    const video = player()
    const source = new VideoSource(video, asset(), { onFail, screen })
    source.start()
    source.stop()
    expect(video.hasAttribute('src')).toBe(false)
    expect(video.load).toHaveBeenCalled()
    vi.advanceTimersByTime(STALL_MS * 2)
    video.dispatchEvent(new Event('error'))
    expect(video.hasAttribute('src')).toBe(false)
    expect(onFail).not.toHaveBeenCalled()
  })
})
