import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import { Visibility } from '../protocol.ts'
import { ARTICLE_BODY_MISSING, normalizeArticle } from './article.ts'
import { normalize } from './provider.ts'
import { resolveTarget } from './resolve.ts'
import type { Article } from '@midden/shared'

// Shaped like FxTwitter's `/2/status/<id>` for a post publishing an article
// (and like a timeline's listing of it), with made-up values.
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`testdata/${name}`, import.meta.url), 'utf8'))
const fixture = read('article.json').status
const listed = read('article-listed.json')

const capture = (post: any) =>
  normalize(post, post.id, 'fxtwitter', Visibility.VISIBILITY_PUBLIC)
const data = (result: ReturnType<typeof capture>, key = 'post') =>
  JSON.parse(
    Buffer.from(
      result.graph!.entities.find((e) => e.key === key)!.dataJson,
    ).toString(),
  )

test('an article is kept in its post: title, cover, body, times and media', () => {
  const result = capture(structuredClone(fixture))
  assert.deepEqual(result.warnings, [])
  assert.equal(result.incomplete, false)
  const post = data(result)
  // The post's own text and counts stay as they are.
  assert.equal(post.text, 'https://x.com/i/article/900000000000000100')
  assert.equal(post.likes, 5)
  const pin = '📌 详见 example.test/guide 与 @fixture_friend 的说明。'
  const expected: Article = {
    id: '900000000000000100',
    title: '合成测试文章',
    cover: 0,
    published_at: '2026-01-02T03:04:05.000Z',
    edited_at: '2026-01-03T04:05:06.000Z',
    blocks: [
      {
        type: 'paragraph',
        text: pin,
        // The pin is one code point and two UTF-16 units.
        spans: [
          { start: 3, end: 5, style: 'bold' },
          { start: 6, end: 24, link: 'https://example.test/guide' },
        ],
      },
      { type: 'heading', level: 1, text: '第一部分' },
      { type: 'heading', level: 2, text: 'A smaller heading' },
      {
        type: 'quote',
        text: 'Quoted words stay.',
        spans: [{ start: 0, end: 6, style: 'italic' }],
      },
      { type: 'list_item', ordered: false, text: '一个要点' },
      { type: 'list_item', ordered: false, text: '另一个要点' },
      { type: 'list_item', ordered: true, text: 'First step' },
      {
        type: 'list_item',
        ordered: true,
        text: 'Second step',
        spans: [{ start: 0, end: 6, style: 'strikethrough' }],
      },
      { type: 'image', media: [1, 2], caption: '两张示意图' },
      // The cover shown again in the body is the same media.
      { type: 'image', media: [0] },
      { type: 'post', id: '900000000000000201' },
      { type: 'markdown', markdown: '```ts\nconst answer = 42\n```' },
      { type: 'divider' },
      { type: 'paragraph', text: '结尾 #fixture' },
    ],
  }
  assert.deepEqual(post.article, expected)
  const first = expected.blocks[0] as { text: string; spans: any[] }
  assert.equal(
    first.text.slice(first.spans[1].start, first.spans[1].end),
    'example.test/guide',
  )
  // Content media, in the order the article's positions name, then the
  // author's avatar.
  assert.deepEqual(
    result.resources.map((r) => [
      r.purpose,
      r.url,
      r.thumbnailUrl ?? '',
      r.immutableKey,
    ]),
    [
      [
        '',
        'https://pbs.twimg.com/media/FixtureCover.jpg?name=orig',
        'https://pbs.twimg.com/media/FixtureCover?format=webp&name=small',
        'x:media:image:900000000000000101',
      ],
      [
        '',
        'https://pbs.twimg.com/media/FixtureOne.jpg?name=orig',
        'https://pbs.twimg.com/media/FixtureOne?format=webp&name=small',
        'x:media:image:900000000000000102',
      ],
      // No larger than a thumbnail: it stands for itself.
      [
        '',
        'https://pbs.twimg.com/media/FixtureTwo.jpg?name=orig',
        '',
        'x:media:image:900000000000000103',
      ],
      ['avatar', 'https://media.test/avatar.jpg', '', ''],
    ],
  )
  assert.deepEqual(
    result.resources.slice(0, 3).map((r) => [r.width, r.height]),
    [
      [1700, 680],
      [1200, 600],
      [400, 300],
    ],
  )
  assert.deepEqual(
    result.graph!.entities.find((e) => e.key === 'post')!.resourceIndices,
    [0, 1, 2],
  )
  // The embedded post is kept by reference and captured on its own, as a
  // quoted one is; the mentioned account is a mention of the post.
  const embedded = result.graph!.entities.find(
    (e) => e.externalId === '900000000000000201',
  )!
  assert.equal(embedded.contextOnly, true)
  const mentioned = result.graph!.entities.find(
    (e) => e.externalId === 'handle:fixture_friend',
  )!
  assert.deepEqual(
    result
      .graph!.relations.filter((r) => r.source === 'post')
      .map((r) => [r.type, r.target])
      .toSorted(),
    [
      ['authored_by', 'author'],
      ['embedded', embedded.key],
      ['mentions', mentioned.key],
    ],
  )
  assert.ok(
    result.relatedTargets.some(
      (t) => t.url === 'https://x.com/x/status/900000000000000201',
    ),
  )
  // A post that only links its article is summarized by the title.
  assert.equal(result.summary, '测试作者：[文章] 合成测试文章')
})

test('a post with words of its own keeps them in the summary', () => {
  const post = structuredClone(fixture)
  post.text = `读一读 https://x.com/i/article/${post.article.id}`
  assert.equal(capture(post).summary, '测试作者：读一读 [文章] 合成测试文章')
})

test('an article published and never modified has no edit time', () => {
  const post = structuredClone(fixture)
  post.article.modified_at = post.article.created_at
  const article = data(capture(post)).article
  assert.equal(article.published_at, '2026-01-02T03:04:05.000Z')
  assert.equal('edited_at' in article, false)
})

test("a listing's article has no body: the title is kept, the capture is incomplete", () => {
  const result = capture(structuredClone(listed))
  assert.deepEqual(result.warnings, [ARTICLE_BODY_MISSING])
  assert.equal(result.incomplete, true)
  // Zero times and an empty cover are no values.
  assert.deepEqual(data(result).article, {
    id: '900000000000000100',
    title: '合成测试文章',
    blocks: [],
  })
  assert.equal(result.resources.filter((r) => !r.purpose).length, 0)
})

test('what the body names but the response lacks is a warning, not a failure', () => {
  const post = structuredClone(fixture)
  const { content } = post.article
  // An image whose media entity is missing, an unknown block kind and an
  // unknown atomic entity.
  post.article.media_entities = post.article.media_entities.slice(1)
  content.blocks.push(
    {
      data: {},
      entityRanges: [],
      inlineStyleRanges: [],
      key: 'z1x0a',
      text: 'Some new kind',
      type: 'code-block',
    },
    {
      data: {},
      entityRanges: [{ key: 9, length: 1, offset: 0 }],
      inlineStyleRanges: [],
      key: 'z1x0b',
      text: ' ',
      type: 'atomic',
    },
  )
  content.entityMap.push({
    key: '9',
    value: { data: {}, mutability: 'Immutable', type: 'POLL' },
  })
  const result = capture(post)
  assert.deepEqual(result.warnings, [
    '部分文章图片缺少下载地址。',
    '文章含不支持的内容。',
  ])
  assert.equal(result.incomplete, true)
  const { blocks } = data(result).article
  assert.deepEqual(blocks[8], {
    type: 'image',
    media: [1],
    caption: '两张示意图',
  })
  assert.deepEqual(blocks.at(-1), { type: 'paragraph', text: 'Some new kind' })
})

test("a video in an article is a video like a post's", () => {
  const capture = normalizeArticle(
    {
      id: '900000000000000300',
      title: 'Video',
      cover_media: {},
      content: {
        blocks: [
          {
            data: {},
            entityRanges: [{ key: 0, length: 1, offset: 0 }],
            inlineStyleRanges: [],
            key: 'v1x0a',
            text: ' ',
            type: 'atomic',
          },
        ],
        entityMap: [
          {
            key: '0',
            value: {
              data: {
                mediaItems: [
                  {
                    mediaCategory: 'DraftTweetVideo',
                    mediaId: '900000000000000301',
                  },
                ],
              },
              mutability: 'Immutable',
              type: 'MEDIA',
            },
          },
        ],
      },
      media_entities: [
        {
          media_id: '900000000000000301',
          media_key: '13_900000000000000301',
          media_info: {
            __typename: 'ApiVideo',
            media_url_https:
              'https://pbs.twimg.com/amplify_video_thumb/1/img/FixtureStill.jpg',
            original_info: { width: 1280, height: 720 },
            video_info: {
              variants: [
                {
                  content_type: 'application/x-mpegURL',
                  url: 'https://video.twimg.com/amplify_video/1/pl/fixture.m3u8',
                },
                {
                  content_type: 'video/mp4',
                  bitrate: 832000,
                  url: 'https://video.twimg.com/amplify_video/1/vid/avc1/640x360/fixture.mp4',
                },
                {
                  content_type: 'video/mp4',
                  bitrate: 2176000,
                  url: 'https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/fixture.mp4',
                },
              ],
            },
          },
        },
      ],
    },
    3,
    true,
  )!
  assert.deepEqual(capture.warnings, [])
  assert.deepEqual(capture.article.blocks, [{ type: 'image', media: [3] }])
  const [video] = capture.resources
  assert.equal(
    video.url,
    'https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/fixture.mp4',
  )
  assert.equal(video.kind, 'video')
  assert.equal(video.sensitive, true)
  assert.equal(video.immutableKey, 'x:media:video:900000000000000301')
  assert.equal(
    video.thumbnailUrl,
    'https://pbs.twimg.com/amplify_video_thumb/1/img/FixtureStill?format=webp&name=small',
  )
  assert.deepEqual(
    video.variants!.map((v) => v.width),
    [1280, 640],
  )
})

test('an article’s share link names its post, and is read as the post’s link; one by the article’s own id asks for the post', () => {
  // X shares an article as `/<user>/article/<post id>`: the id is the
  // post's, which FxTwitter finds as any other.
  for (const url of [
    'https://x.com/fixture_user/article/1860000000000000001',
    'https://x.com/fixture_user/article/1860000000000000001/',
    'https://x.com/fixture_user/article/1860000000000000001?s=20&t=AbCdEf',
    'https://twitter.com/fixture_user/article/1860000000000000001',
    'https://www.x.com/fixture_user/article/1860000000000000001',
    'https://mobile.twitter.com/fixture_user/article/1860000000000000001',
  ])
    assert.deepEqual(
      [url, resolveTarget(url)],
      [
        url,
        resolveTarget('https://x.com/fixture_user/status/1860000000000000001'),
      ],
    )
  assert.throws(
    () => resolveTarget('https://x.com/i/article/900000000000000100'),
    /请提交发布文章的动态链接/,
  )
  assert.throws(
    () => resolveTarget('https://x.com/i/bookmarks'),
    /不支持的 X 链接/,
  )
})

test('an article post can carry its own media and an external embed too', () => {
  const photo = {
    type: 'photo',
    id: '900000000000000150',
    url: 'https://media.test/photo.jpg?name=orig',
  }
  const media = {
    all: [photo, { type: 'poll' }],
    photos: [photo],
    external: {
      type: 'video',
      url: 'https://www.youtube.com/embed/Fixture_V1d',
      thumbnail_url: 'https://img.youtube.com/vi/Fixture_V1d/maxresdefault.jpg',
      width: 1280,
      height: 720,
    },
  }
  const result = capture({ ...structuredClone(fixture), media })
  // The media's warning and the article's add up.
  assert.deepEqual(result.warnings, ['不支持此类媒体。'])
  // The post's photo, the embed's thumbnail (not content media), then the
  // article's: its positions count content media only.
  assert.deepEqual(
    result.resources.map((r) => [r.purpose, r.immutableKey]),
    [
      ['', 'x:media:image:900000000000000150'],
      [
        'external',
        'x:external:https://img.youtube.com/vi/Fixture_V1d/maxresdefault.jpg',
      ],
      ['', 'x:media:image:900000000000000101'],
      ['', 'x:media:image:900000000000000102'],
      ['', 'x:media:image:900000000000000103'],
      ['avatar', ''],
    ],
  )
  const post = data(result)
  assert.equal(post.external_media.url, media.external.url)
  assert.equal(post.article.cover, 1)
  assert.deepEqual(
    post.article.blocks
      .filter((b: any) => b.type === 'image')
      .map((b: any) => b.media),
    [[2, 3], [1]],
  )
  assert.equal(result.summary, '测试作者：[文章] 合成测试文章[图片]')

  const stub = capture({ ...structuredClone(listed), media })
  assert.deepEqual(stub.warnings, ['不支持此类媒体。', ARTICLE_BODY_MISSING])
})
