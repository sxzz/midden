import { expect, test } from 'vitest'
import {
  externalMedia,
  externalThumbnailFallbacks,
  youtubeThumbnail,
} from './external.ts'
import { mediaFallbacks } from './thumbnails.ts'

const youtube = 'https://img.youtube.com/vi/Fixture_V1d/maxresdefault.jpg'

test('an external embed keeps its address and size, and its thumbnail as a resource', () => {
  const found = externalMedia({
    type: 'video',
    url: 'https://www.youtube.com/embed/Fixture_V1d',
    thumbnail_url: youtube,
    width: 1280,
    height: 720,
  })
  expect(found?.media).toEqual({
    url: 'https://www.youtube.com/embed/Fixture_V1d',
    width: 1280,
    height: 720,
  })
  expect(found?.thumbnail).toMatchObject({
    url: youtube,
    kind: 'image',
    purpose: 'external',
    immutableKey: `x:external:${youtube}`,
  })
})

test('an embed without a thumbnail is kept as a link; one without an address is not', () => {
  expect(
    externalMedia({
      type: 'video',
      url: 'https://player.example.test/embed/album=42/',
      width: 350,
      height: 0,
    }),
  ).toEqual({ media: { url: 'https://player.example.test/embed/album=42/' } })
  // A thumbnail over plain HTTP, or with credentials, is not downloaded.
  for (const thumbnail of [
    'http://img.example.test/1.jpg',
    'https://user:pass@img.example.test/1.jpg',
  ])
    expect(
      externalMedia({
        url: 'https://player.example.test/1',
        thumbnail_url: thumbnail,
      })?.thumbnail,
    ).toBeUndefined()
  for (const url of [undefined, '', 'javascript:alert(1)', 'not a url'])
    expect(externalMedia({ type: 'video', url })).toBeUndefined()
})

test('a YouTube thumbnail falls back to the smaller sizes every video has', () => {
  const sized = (name: string) => youtube.replace('maxresdefault', name)
  expect(externalThumbnailFallbacks(youtube)).toEqual([
    sized('sddefault'),
    sized('hqdefault'),
  ])
  expect(mediaFallbacks(youtube)).toEqual([
    sized('sddefault'),
    sized('hqdefault'),
  ])
  expect(externalThumbnailFallbacks(sized('hqdefault'))).toEqual([])
  expect(
    externalThumbnailFallbacks(
      'https://i.ytimg.com/vi/Fixture_V1d/sddefault.jpg',
    ),
  ).toEqual(['https://i.ytimg.com/vi/Fixture_V1d/hqdefault.jpg'])
  // Other hosts and paths are left alone.
  expect(
    externalThumbnailFallbacks(
      'https://img.example.test/vi/x/maxresdefault.jpg',
    ),
  ).toEqual([])
  expect(
    externalThumbnailFallbacks('https://img.youtube.com/vi/Fixture_V1d/0.jpg'),
  ).toEqual([])
})

test('a YouTube thumbnail with what followed the id in a share link is repaired', () => {
  // What Atmosphere makes of `youtu.be/Fixture_V1d?si=Track1ng`.
  const broken =
    'https://img.youtube.com/vi/Fixture_V1d?si=Track1ng/maxresdefault.jpg'
  expect(youtubeThumbnail(broken)).toBe(youtube)
  for (const tail of ['?t=42', '?si=Track1ng&t=42', '#t=42', ')', '%E3%80%8D'])
    expect(
      youtubeThumbnail(
        `https://i.ytimg.com/vi/Fixture_V1d${tail}/maxresdefault.jpg`,
      ),
    ).toBe('https://i.ytimg.com/vi/Fixture_V1d/maxresdefault.jpg')
  expect(youtubeThumbnail(`${youtube}?si=Track1ng`)).toBe(youtube)
  expect(
    youtubeThumbnail('https://i.ytimg.com/vi_webp/Fixture_V1d/hqdefault.webp'),
  ).toBe('https://i.ytimg.com/vi_webp/Fixture_V1d/hqdefault.webp')
  // Already right, or not YouTube's: as it is.
  for (const image of [
    youtube,
    'https://img.example.test/vi/Fixture_V1d?si=x/maxresdefault.jpg',
    'not a url',
  ])
    expect(youtubeThumbnail(image)).toBe(image)

  // Read from the post: the repaired address, keyed by it, and falling back
  // to the smaller sizes as any other.
  const found = externalMedia({
    type: 'video',
    url: 'https://www.youtube.com/embed/Fixture_V1d?si=Track1ng',
    thumbnail_url: broken,
    width: 1280,
    height: 720,
  })
  // The embed works with the query; the web takes the id from its path.
  expect(found?.media.url).toBe(
    'https://www.youtube.com/embed/Fixture_V1d?si=Track1ng',
  )
  expect(found?.thumbnail).toMatchObject({
    url: youtube,
    immutableKey: `x:external:${youtube}`,
  })
  expect(mediaFallbacks(found!.thumbnail!.url)).toHaveLength(2)
})
