import { describe, expect, test } from 'vitest'
import {
  autoChoice,
  chooseSource,
  fallbackSource,
  imageSource,
  isShown,
  mediaKind,
  platformImage,
  posterSource,
  videoChoices,
} from './platform-media'
import type { Asset } from './api'

const PBS = 'https://pbs.twimg.com/media/HX0uyZuWoAAiyNR.jpg?name=orig'
const VID = 'https://video.twimg.com/amplify_video/1/vid/avc1'
const asset = (extra: Partial<Asset>): Asset =>
  ({
    id: 'a',
    position: 0,
    state: 'ready',
    sensitive: false,
    size: 0,
    kind: 'image',
    ...extra,
  }) as Asset

const video = (extra: Partial<Asset> = {}) =>
  asset({
    kind: 'video',
    mime: 'video/mp4',
    url: '/media/ours.mp4',
    thumbnail: true,
    thumbnail_url: '/media/ours.webp',
    platform: {
      url: `${VID}/1920x1080/a.mp4`,
      poster:
        'https://pbs.twimg.com/amplify_video_thumb/1/img/p?format=webp&name=small',
      variants: [
        { url: `${VID}/1920x1080/a.mp4`, bitrate: 10_000_000 },
        { url: `${VID}/1280x720/b.mp4`, bitrate: 2_176_000 },
        { url: `${VID}/1280x720/b2.mp4`, bitrate: 1_000_000 },
        { url: `${VID}/640x360/c.mp4`, bitrate: 832_000 },
        { url: `${VID}/480x270/d.mp4`, bitrate: 288_000 },
      ],
    },
    ...extra,
  })

describe('images', () => {
  test('the platform’s at the slot’s size, ours as the fallback', () => {
    const image = asset({
      mime: 'image/jpeg',
      url: '/media/ours.jpg',
      thumbnail: true,
      thumbnail_url: '/media/ours-small.webp',
      platform: { url: PBS },
    })
    expect(imageSource(image, 'thumb')).toEqual({
      src: 'https://pbs.twimg.com/media/HX0uyZuWoAAiyNR?format=webp&name=small',
      fallback: '/media/ours-small.webp',
    })
    expect(imageSource(image, 'detail')).toEqual({
      src: 'https://pbs.twimg.com/media/HX0uyZuWoAAiyNR?format=webp&name=medium',
      fallback: '/media/ours.jpg',
    })
    expect(imageSource(image, 'full')).toEqual({
      src: PBS,
      fallback: '/media/ours.jpg',
    })
  })

  test('still downloading: the platform’s alone; elsewhere ours alone', () => {
    const pending = asset({ state: 'pending', platform: { url: PBS } })
    expect(isShown(pending)).toBe(true)
    expect(mediaKind(pending)).toBe('image')
    expect(imageSource(pending, 'full')).toEqual({ src: PBS })
    const ours = asset({ mime: 'image/png', url: '/media/x.png' })
    expect(imageSource(ours, 'thumb')).toEqual({ src: '/media/x.png' })
    expect(isShown(asset({ state: 'pending' }))).toBe(false)
    expect(mediaKind(asset({ state: 'pending' }))).toBeUndefined()
    expect(isShown(asset({ state: 'failed', platform: { url: PBS } }))).toBe(
      false,
    )
  })

  test('only X’s media paths are resized', () => {
    const other = 'https://example.test/a.jpg'
    expect(platformImage(other, 'thumb')).toBe(other)
    const avatar = 'https://pbs.twimg.com/profile_images/1/a_normal.jpg'
    expect(platformImage(avatar, 'thumb')).toBe(avatar)
    expect(platformImage('not a url', 'thumb')).toBe('not a url')
  })

  test('a video’s poster: the platform’s, then ours', () => {
    expect(posterSource(video())).toEqual({
      src: video().platform!.poster,
      fallback: '/media/ours.webp',
    })
    expect(
      posterSource(video({ platform: { url: `${VID}/1920x1080/a.mp4` } })),
    ).toEqual({ src: '/media/ours.webp' })
  })
})

describe('video sources', () => {
  test('one per size, largest first, then our file', () => {
    expect(videoChoices(video()).map((c) => [c.label, c.url])).toEqual([
      ['1080p', `${VID}/1920x1080/a.mp4`],
      ['720p', `${VID}/1280x720/b.mp4`],
      ['360p', `${VID}/640x360/c.mp4`],
      ['270p', `${VID}/480x270/d.mp4`],
      ['已保存', '/media/ours.mp4'],
    ])
    // A portrait video is named by its short edge as well.
    const portrait = video({
      platform: {
        url: `${VID}/720x1280/a.mp4`,
        variants: [{ url: `${VID}/720x1280/a.mp4` }],
      },
    })
    expect(videoChoices(portrait).map((c) => c.label)).toEqual([
      '720p',
      '已保存',
    ])
  })

  test('renditions not known yet: the one a capture downloads', () => {
    const pending = video({
      state: 'pending',
      mime: undefined,
      url: undefined,
      platform: { url: `${VID}/1280x720/b.mp4` },
    })
    expect(mediaKind(pending)).toBe('video')
    expect(videoChoices(pending).map((c) => c.label)).toEqual(['720p'])
    expect(
      videoChoices(pending, [{ url: `${VID}/640x360/c.mp4` }]).map(
        (c) => c.label,
      ),
    ).toEqual(['360p'])
    // Ours alone off the platforms.
    expect(
      videoChoices(video({ platform: undefined })).map((c) => c.label),
    ).toEqual(['已保存'])
  })

  test('自动 fits the screen’s short edge, at most twice its pixels', () => {
    const choices = videoChoices(video())
    const phone = { width: 390, height: 844, ratio: 3 }
    expect(autoChoice(choices, phone)!.label).toBe('720p')
    const laptop = { width: 1440, height: 900, ratio: 2 }
    expect(autoChoice(choices, laptop)!.label).toBe('1080p')
    const small = { width: 320, height: 240, ratio: 1 }
    expect(autoChoice(choices, small)!.label).toBe('270p')
    const tiny = { width: 100, height: 100, ratio: 1 }
    expect(autoChoice(choices, tiny)!.label).toBe('270p')
    expect(
      autoChoice(videoChoices(video({ platform: undefined })), laptop)!.label,
    ).toBe('已保存')
  })

  test('a mode picked plays, one not offered falls to 自动', () => {
    const choices = videoChoices(video())
    const screen = { width: 390, height: 844, ratio: 2 }
    expect(chooseSource(choices, '360p', screen)!.label).toBe('360p')
    expect(chooseSource(choices, 'saved', screen)!.label).toBe('已保存')
    expect(chooseSource(choices, '4320p', screen)!.label).toBe('720p')
    expect(chooseSource(choices, 'auto', screen)!.label).toBe('720p')
  })

  test('a failed platform source falls back to our file, ours to nothing', () => {
    const choices = videoChoices(video())
    expect(fallbackSource(choices, choices[0]!)!.label).toBe('已保存')
    expect(fallbackSource(choices, choices.at(-1)!)).toBeUndefined()
    const pending = videoChoices(video({ state: 'pending', url: undefined }))
    expect(fallbackSource(pending, pending[0]!)).toBeUndefined()
  })
})
