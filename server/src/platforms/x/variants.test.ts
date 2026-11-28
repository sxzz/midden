import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Visibility } from '../protocol.ts'
import { normalize } from './provider.ts'
import { rawVideoVariants, videoVariants } from './variants.ts'
import { createXPlatform } from './index.ts'

const fixture = JSON.parse(
  readFileSync(new URL('testdata/post.json', import.meta.url), 'utf8'),
)
const BASE = 'https://video.twimg.com/amplify_video/2102713644429766656'
// As FxTwitter lists them: the playlist first, MP4s by bitrate, no sizes.
const formats = [
  { url: `${BASE}/pl/wX5F.m3u8?tag=29`, container: 'm3u8' },
  {
    url: `${BASE}/vid/avc1/320x568/soa3.mp4?tag=29`,
    bitrate: 432000,
    container: 'mp4',
    codec: 'h264',
  },
  {
    url: `${BASE}/vid/avc1/720x1280/MuO2.mp4?tag=29`,
    bitrate: 2176000,
    container: 'mp4',
    codec: 'h264',
  },
  {
    url: `${BASE}/vid/avc1/480x852/tWkC.mp4?tag=29`,
    bitrate: 950000,
    container: 'mp4',
    codec: 'h264',
  },
  {
    url: `${BASE}/vid/hevc/720x1280/Hevc.mp4?tag=29`,
    bitrate: 1000000,
    container: 'mp4',
    codec: 'hevc',
  },
]
const video = {
  id: '2102713644429766656',
  type: 'video',
  url: `${BASE}/vid/avc1/720x1280/MuO2.mp4?tag=29`,
  thumbnail_url: 'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg',
  width: 720,
  height: 1280,
  formats,
}

test('keeps the MP4 renditions, largest first, sized from their path', () => {
  expect(videoVariants(formats)).toEqual([
    { url: formats[2]!.url, bitrate: 2176000, width: 720, height: 1280 },
    { url: formats[3]!.url, bitrate: 950000, width: 480, height: 852 },
    { url: formats[1]!.url, bitrate: 432000, width: 320, height: 568 },
  ])
  // An older path without the codec; a size the API gave wins.
  expect(
    videoVariants([
      { url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/a.mp4' },
      {
        url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/b.mp4',
        width: 1920,
        height: 1080,
      },
      { url: 'http://video.twimg.com/c.mp4' },
      { url: 'not a url' },
      'nothing',
    ]),
  ).toEqual([
    {
      url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/b.mp4',
      width: 1920,
      height: 1080,
    },
    {
      url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/a.mp4',
      width: 640,
      height: 360,
    },
  ])
  expect(videoVariants(undefined)).toEqual([])
})

test('a capture keeps each video’s renditions, an image none', () => {
  const post = structuredClone(fixture.status)
  post.media.all.push(video)
  const result = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  const [photo, clip] = result.resources
  expect(photo!.variants).toBeUndefined()
  expect(clip!.url).toBe(formats[2]!.url)
  expect(clip!.variants?.map((v) => v.height)).toEqual([1280, 852, 568])
})

test('reads renditions from a raw FxTwitter or X response', () => {
  // FxTwitter, as a timeline page lists the post: by media `id`.
  const timeline = {
    results: [{ id: '1', media: { all: [video], videos: [video] } }],
  }
  expect(rawVideoVariants(timeline)).toEqual([
    {
      immutableKey: `x:media:video:${video.id}`,
      variants: videoVariants(formats),
    },
  ])
  // X's own API: `video_info.variants` by `id_str`, HEVC named by path.
  const graphql = {
    data: {
      tweetResult: {
        result: {
          legacy: {
            extended_entities: {
              media: [
                { id_str: '55', type: 'photo' },
                {
                  id_str: '77',
                  type: 'video',
                  video_info: {
                    variants: [
                      {
                        content_type: 'application/x-mpegURL',
                        url: 'https://video.twimg.com/ext_tw_video/77/pu/pl/a.m3u8',
                      },
                      {
                        bitrate: 832000,
                        content_type: 'video/mp4',
                        url: 'https://video.twimg.com/ext_tw_video/77/pu/vid/avc1/640x360/b.mp4',
                      },
                      {
                        bitrate: 900000,
                        content_type: 'video/mp4',
                        url: 'https://video.twimg.com/ext_tw_video/77/pu/vid/hevc/640x360/c.mp4',
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    },
  }
  expect(rawVideoVariants(graphql)).toEqual([
    {
      immutableKey: 'x:media:video:77',
      variants: [
        {
          url: 'https://video.twimg.com/ext_tw_video/77/pu/vid/avc1/640x360/b.mp4',
          bitrate: 832000,
          width: 640,
          height: 360,
        },
      ],
    },
  ])
  const platform = createXPlatform()
  expect(
    platform.rawVariants!(new TextEncoder().encode(JSON.stringify(graphql))),
  ).toHaveLength(1)
  expect(platform.rawVariants!(new TextEncoder().encode('not json'))).toEqual(
    [],
  )
})
