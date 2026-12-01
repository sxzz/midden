import { describe, expect, test } from 'vitest'
import {
  autoChoice,
  chooseSource,
  fallbackSource,
  imageSource,
  isShown,
  isViewable,
  keptSource,
  mediaKind,
  platformImage,
  posterSource,
  videoChoices,
} from './platform-media'
import type { Asset } from './api'

const PBS = 'https://pbs.twimg.com/media/AAAAfixtureAAA2.jpg?name=orig'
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
  test('ours at the slot’s size, the platform’s as the fallback', () => {
    const image = asset({
      mime: 'image/jpeg',
      url: '/media/ours.jpg',
      thumbnail: true,
      thumbnail_url: '/media/ours-small.webp',
      platform: { url: PBS },
    })
    expect(imageSource(image, 'thumb')).toEqual({
      src: '/media/ours-small.webp',
      fallback:
        'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=small',
    })
    expect(imageSource(image, 'detail')).toEqual({
      src: '/media/ours.jpg',
      fallback:
        'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=medium',
    })
    expect(imageSource(image, 'full')).toEqual({
      src: '/media/ours.jpg',
      fallback: PBS,
    })
  })

  test('no file here (downloading, failed): the platform’s alone', () => {
    for (const state of ['pending', 'failed']) {
      const missing = asset({ state, platform: { url: PBS } })
      expect(isShown(missing)).toBe(true)
      expect(mediaKind(missing)).toBe('image')
      expect(imageSource(missing, 'full')).toEqual({ src: PBS })
      expect(imageSource(missing, 'thumb')).toEqual({
        src: 'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=small',
      })
    }
    const ours = asset({ mime: 'image/png', url: '/media/x.png' })
    expect(imageSource(ours, 'thumb')).toEqual({ src: '/media/x.png' })
    expect(isShown(asset({ state: 'pending' }))).toBe(false)
    expect(isShown(asset({ state: 'failed' }))).toBe(false)
    expect(mediaKind(asset({ state: 'pending' }))).toBeUndefined()
  })

  test('removed media: the thumbnail its removal kept, else the platform’s', () => {
    const removed = asset({
      state: 'removed',
      thumbnail_url: '/media/kept.webp',
      platform: { url: PBS },
    })
    expect(isShown(removed)).toBe(false)
    expect(keptSource(removed)).toEqual({
      src: '/media/kept.webp',
      fallback:
        'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=small',
    })
    expect(keptSource({ ...removed, thumbnail_url: undefined })).toEqual({
      src: 'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=small',
    })
    expect(
      keptSource(video({ state: 'removed', thumbnail_url: undefined })),
    ).toEqual({ src: video().platform!.poster })
  })

  test('removed media opens from the platform, the kept thumbnail standing in', () => {
    const removed = asset({
      state: 'removed',
      thumbnail: true,
      thumbnail_url: '/media/kept.webp',
      platform: { url: PBS },
    })
    expect(isViewable(removed)).toBe(true)
    // The viewer: X's original, else the thumbnail kept.
    expect(imageSource(removed, 'full')).toEqual({
      src: PBS,
      fallback: '/media/kept.webp',
    })
    // Its tile: the thumbnail kept, else X's.
    expect(imageSource(removed, 'thumb')).toEqual({
      src: '/media/kept.webp',
      fallback:
        'https://pbs.twimg.com/media/AAAAfixtureAAA2?format=webp&name=small',
    })
    // Off the platforms (or gone from them): the kept thumbnail, where its
    // restore is.
    const elsewhere = { ...removed, platform: undefined }
    expect(isViewable(elsewhere)).toBe(true)
    expect(mediaKind(elsewhere)).toBe('image')
    expect(imageSource(elsewhere, 'full')).toEqual({ src: '/media/kept.webp' })
    expect(
      isViewable({
        ...elsewhere,
        thumbnail: undefined,
        thumbnail_url: undefined,
      }),
    ).toBe(false)
    expect(
      isViewable(
        asset({ state: 'pending', restoring: true, platform: { url: PBS } }),
      ),
    ).toBe(true)
    expect(isViewable(asset({ mime: 'image/png', url: '/x.png' }))).toBe(true)
    expect(isViewable(asset({ state: 'failed' }))).toBe(false)
  })

  test('only X’s media paths are resized', () => {
    const other = 'https://example.test/a.jpg'
    expect(platformImage(other, 'thumb')).toBe(other)
    const avatar = 'https://pbs.twimg.com/profile_images/1/a_normal.jpg'
    expect(platformImage(avatar, 'thumb')).toBe(avatar)
    expect(platformImage('not a url', 'thumb')).toBe('not a url')
  })

  test('a video’s poster: ours, then the platform’s', () => {
    expect(posterSource(video())).toEqual({
      src: '/media/ours.webp',
      fallback: video().platform!.poster,
    })
    expect(posterSource(video({ thumbnail_url: undefined }))).toEqual({
      src: video().platform!.poster,
    })
  })
})

describe('video sources', () => {
  test('our file first, then one per size, largest first', () => {
    expect(videoChoices(video()).map((c) => [c.label, c.url])).toEqual([
      ['本站资源', '/media/ours.mp4'],
      ['1080p', `${VID}/1920x1080/a.mp4`],
      ['720p', `${VID}/1280x720/b.mp4`],
      ['360p', `${VID}/640x360/c.mp4`],
      ['270p', `${VID}/480x270/d.mp4`],
    ])
    // A portrait video is named by its short edge as well.
    const portrait = video({
      platform: {
        url: `${VID}/720x1280/a.mp4`,
        variants: [{ url: `${VID}/720x1280/a.mp4` }],
      },
    })
    expect(videoChoices(portrait).map((c) => c.label)).toEqual([
      '本站资源',
      '720p',
    ])
  })

  test('renditions not known: the one a capture downloads', () => {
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
    ).toEqual(['本站资源'])
  })

  test('auto fits the screen’s short edge, at most twice its pixels', () => {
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
    ).toBe('本站资源')
  })

  test('local copy by default, else the platform’s largest; a size picked plays', () => {
    const choices = videoChoices(video())
    const screen = { width: 390, height: 844, ratio: 2 }
    expect(chooseSource(choices, 'saved', screen)!.label).toBe('本站资源')
    expect(chooseSource(choices, '360p', screen)!.label).toBe('360p')
    expect(chooseSource(choices, '4320p', screen)!.label).toBe('本站资源')
    expect(chooseSource(choices, 'auto', screen)!.label).toBe('720p')
    // No file here: the platform's largest, not the fitting one.
    const pending = videoChoices(video({ state: 'pending', url: undefined }))
    expect(chooseSource(pending, 'saved', screen)!.label).toBe('1080p')
  })

  test('a failed source gives way to the other side, once', () => {
    const choices = videoChoices(video())
    const [saved, largest] = choices
    // Ours fails: the platform's largest; a platform rendition: ours.
    expect(fallbackSource(choices, saved!)!.label).toBe('1080p')
    expect(fallbackSource(choices, choices.at(-1)!)!.label).toBe('本站资源')
    // Never back to one that failed.
    expect(
      fallbackSource(choices, largest!, new Set(['saved', '1080p'])),
    ).toBeUndefined()
    const pending = videoChoices(video({ state: 'pending', url: undefined }))
    expect(fallbackSource(pending, pending[0]!)).toBeUndefined()
    expect(
      fallbackSource(videoChoices(video({ platform: undefined })), saved!),
    ).toBeUndefined()
  })
})
