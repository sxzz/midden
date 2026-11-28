import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { STALL_MS, VideoSource } from './video-source'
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
  test('plays the platform’s rendition that fits, with no referrer', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    expect(video.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(source.state.value.active?.label).toBe('1080p')
    expect(video.play).toHaveBeenCalled()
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
    source.select('saved')
    expect(video.getAttribute('src')).toBe('/media/ours.mp4')
    // Kept for the next video of the page.
    const next = new VideoSource(player(), asset(), {
      onFail: vi.fn(),
      screen,
    })
    expect(next.state.value.mode).toBe('saved')
    next.select('auto')
  })

  test('an error or no data in time falls back to our file where it was', () => {
    const video = player()
    const source = new VideoSource(video, asset(), { onFail: vi.fn(), screen })
    source.start()
    video.dispatchEvent(new Event('loadeddata'))
    video.currentTime = 7
    video.dispatchEvent(new Event('error'))
    expect(video.getAttribute('src')).toBe('/media/ours.mp4')
    expect(source.state.value.active?.label).toBe('已保存')
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(7)

    const slow = player()
    const stalled = new VideoSource(slow, asset(), { onFail: vi.fn(), screen })
    stalled.start()
    vi.advanceTimersByTime(STALL_MS - 1)
    expect(slow.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    vi.advanceTimersByTime(1)
    expect(slow.getAttribute('src')).toBe('/media/ours.mp4')
    // Ours is never timed out.
    vi.advanceTimersByTime(STALL_MS * 2)
    expect(slow.getAttribute('src')).toBe('/media/ours.mp4')
  })

  test('not saved yet: the platform’s plays, and its failure is the end', () => {
    const onFail = vi.fn()
    const video = player()
    const source = new VideoSource(
      video,
      asset({ state: 'pending', mime: undefined, url: undefined }),
      { onFail, screen },
    )
    source.start()
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
    video.dispatchEvent(new Event('error'))
    expect(onFail).toHaveBeenCalledOnce()
  })

  test('renditions not known: the stored link and our file, nothing asked', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const video = player()
    const item = asset({ platform: { url: `${VID}/1920x1080/a.mp4` } })
    const source = new VideoSource(video, item, { onFail: vi.fn(), screen })
    source.start()
    expect(source.state.value.choices.map((c) => c.label)).toEqual([
      '1080p',
      '已保存',
    ])
    expect(video.getAttribute('src')).toBe(`${VID}/1920x1080/a.mp4`)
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
