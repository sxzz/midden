import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { createServer as httpServer } from 'node:http'
import { test } from 'vitest'
import { FetchRequest, Visibility } from '../protocol.ts'
import { status } from '../rpc.ts'
import {
  fetchPublic,
  normalize,
  ProviderError,
  publicPost,
  responseError,
  sourceState,
} from './provider.ts'
import {
  accountTransport,
  parseSessionResult,
  rawVisibility,
} from './session.ts'
import { createXPlatform } from './index.ts'
const fixture = JSON.parse(
  readFileSync(new URL('testdata/post.json', import.meta.url), 'utf8'),
)
const credential = { authToken: 'a'.repeat(40), csrfToken: 'b'.repeat(64) }
test('the public API types a badge only when it can, and the rest stays unknown', () => {
  const verification = (value: object) => {
    const post = structuredClone(fixture.status)
    post.author.verification = value
    const result = publicPost(post, post.id, {
      body: Buffer.alloc(0),
      contentType: 'application/json',
      sourceUrl: 'https://provider.test/status',
      visibility: Visibility.VISIBILITY_PUBLIC,
    })
    const author = result.graph!.entities.find((e) => e.key === 'author')!
    return JSON.parse(Buffer.from(author.dataJson).toString()).metadata
      .verification
  }
  // Its "individual" is every badge it finds no type for, organisations
  // and governments among them; the date is often not given.
  assert.deepEqual(
    verification({ verified: true, verified_at: null, type: 'individual' }),
    { verified: true },
  )
  assert.deepEqual(
    verification({
      verified: true,
      verified_at: '2024-01-01T00:00:00.000Z',
      type: 'government',
    }),
    {
      verified: true,
      verified_at: '2024-01-01T00:00:00.000Z',
      type: 'government',
    },
  )
  assert.deepEqual(
    verification({ verified: false, verified_at: null, type: null }),
    { verified: false, verified_at: null, type: null },
  )
})

test('public fixture preserves text, alt text and highest quality media', () => {
  const post = structuredClone(fixture.status)
  post.media.all[0].tagged_users = [
    { id: '37', screen_name: 'tag_fixture', name: 'Fixture' },
  ]
  post.media.all.push({
    id: 'video-1',
    type: 'video',
    url: 'https://media.test/low.mp4',
    altText: 'video description',
    sensitive: true,
    formats: [
      {
        container: 'mp4',
        width: 640,
        height: 480,
        bitrate: 1000,
        url: 'https://media.test/low.mp4',
      },
      {
        container: 'mp4',
        width: 1920,
        height: 1080,
        bitrate: 3000,
        url: 'https://media.test/high.mp4',
      },
    ],
  })
  const result = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.deepEqual(
    JSON.parse(
      Buffer.from(
        result.graph!.entities.find((e) => e.key === 'author')!.dataJson,
      ).toString(),
    ).metadata.verification,
    post.author.verification,
  )
  assert.deepEqual(
    JSON.parse(Buffer.from(result.graph!.entities[0].dataJson).toString())
      .photo_tags,
    [
      {
        position: 0,
        users: [{ id: '37', username: 'tag_fixture', name: 'Fixture' }],
      },
    ],
  )
  assert.ok(result.text.includes('合成测试'))
  assert.equal(
    result.summary,
    `${post.author.name}：${result.text}[图片][视频]`,
  )
  const video = result.resources.find((r) => r.kind === 'video')!
  assert.equal(video.url, 'https://media.test/high.mp4')
  assert.equal(video.altText, 'video description')
  assert.equal(video.sensitive, true)
  assert.ok(video.immutableKey.includes('video-1'))
})
const isPublic = (node: any) =>
  rawVisibility(node).visibility === Visibility.VISIBILITY_PUBLIC
test('request-bound accounts cannot mix credentials; errors never retry anonymously', async () => {
  const seen: string[] = []
  const fetcher: typeof fetch = async (_url, init) => {
    assert.ok(
      new Headers(init?.headers).get('authorization')?.startsWith('Bearer '),
    )
    seen.push(new Headers(init?.headers).get('cookie')!)
    await new Promise((r) => setTimeout(r, 5))
    return Response.json({ id_str: '1' })
  }
  const a = accountTransport(credential, new AbortController().signal, {
    target: 'api',
    fetcher,
  })!
  const b = accountTransport(
    { ...credential, authToken: 'c'.repeat(40) },
    new AbortController().signal,
    { target: 'api', fetcher },
  )!
  await Promise.all([
    a.fetch('https://api.x.com/1.1/account/verify_credentials.json'),
    b.fetch('https://api.x.com/1.1/account/verify_credentials.json'),
  ])
  assert.equal(seen.length, 2)
  assert.notEqual(seen[0], seen[1])
  let count = 0
  const rejected = accountTransport(credential, new AbortController().signal, {
    target: 'api',
    fetcher: async () => {
      count++
      return new Response('', { status: 401 })
    },
  })!
  await assert.rejects(
    () =>
      rejected.fetch('https://api.x.com/1.1/account/verify_credentials.json'),
    (e: any) => e.code === status.UNAUTHENTICATED,
  )
  assert.equal(count, 1)
  await assert.rejects(
    () => a.fetch('https://other.test/'),
    (e: any) => e.code === status.FAILED_PRECONDITION,
  )
})
test('public HTTP: no account, malformed JSON, throttling and cancellation', async () => {
  let mode = 'valid'
  const server = httpServer((req, res) => {
    assert.equal(req.headers.cookie, undefined)
    if (mode === 'invalid') {
      res.end('{')
      return
    }
    if (mode === 'limit') {
      res.writeHead(429, { 'retry-after': '15' })
      res.end()
      return
    }
    if (mode === 'slow') return
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(fixture))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const address = server.address() as { port: number }
  const endpoint = `http://127.0.0.1:${address.port}`
  try {
    const r = await fetchPublic(
      fixture.status.id,
      new AbortController().signal,
      endpoint,
    )
    assert.equal(r.visibility, Visibility.VISIBILITY_PUBLIC)
    mode = 'invalid'
    await assert.rejects(
      () =>
        fetchPublic(fixture.status.id, new AbortController().signal, endpoint),
      ProviderError,
    )
    mode = 'limit'
    await assert.rejects(
      () =>
        fetchPublic(fixture.status.id, new AbortController().signal, endpoint),
      (e: any) => e.metadata.get('retry-after')[0] === '15',
    )
    mode = 'slow'
    await assert.rejects(() =>
      fetchPublic(fixture.status.id, AbortSignal.timeout(30), endpoint),
    )
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})
test('describes both providers and resolves links', () => {
  const platform = createXPlatform()
  const result = platform.description
  assert.equal(result.providers[0]!.id, 'fxtwitter')
  assert.equal(result.providers[0]!.authentication, 'none')
  assert.equal(result.providers.length, 2)
  assert.equal(result.protocolVersion, '1.0')
  assert.equal(result.displayName, 'X')
  const resolved = platform.resolve(
    'https://twitter.com/fixture/status/123?source=test',
  )
  assert.equal(resolved.platform, 'x')
  assert.equal(resolved.externalId, '123')
  assert.equal(resolved.url, 'https://x.com/fixture/status/123')
  assert.ok(
    result.providers[0]!.capabilities.some(
      (c) => c.name === 'capture.fetch' && c.major === 1,
    ),
  )
  assert.ok(
    result.providers[0]!.capabilities.every(
      (c) => c.name !== 'connection.check',
    ),
  )
  assert.ok(
    result.providers[1]!.capabilities.some(
      (c) => c.name === 'connection.check' && c.major === 1,
    ),
  )
  assert.throws(
    () => platform.prepareCredential('fxtwitter', Buffer.from('fixture')),
    (e: any) => e.code === status.UNIMPLEMENTED,
  )
})

test('fetch rejects a request whose identity does not match its URL', async () => {
  const platform = createXPlatform()
  await assert.rejects(
    platform.fetch(
      FetchRequest.fromPartial({
        url: 'https://x.com/fixture/status/123',
        externalId: '124',
        platform: 'x',
        kind: 'post',
        providerId: 'fxtwitter',
        accessScope: 'public',
      }),
      AbortSignal.timeout(1000),
    ),
    (e: any) => e.code === status.INVALID_ARGUMENT,
  )
})

test('Atmosphere parses authorized protected and public GraphQL fixtures', async () => {
  const raw: any = {
    __typename: 'Tweet',
    rest_id: '900123',
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: '42',
          legacy: { screen_name: 'fixture', name: 'Fixture', protected: true },
        },
      },
    },
    legacy: {
      id_str: '900123',
      full_text: 'private fixture text',
      created_at: 'Mon Jan 01 00:00:00 +0000 2024',
      entities: { urls: [], hashtags: [], user_mentions: [] },
      extended_entities: { media: [] },
    },
  }
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  let result = await parseSessionResult('900123', structuredClone(raw), host)
  assert.equal(result.visibility, Visibility.VISIBILITY_PRIVATE)
  assert.equal(result.text, 'private fixture text')
  raw.core.user_results.result.legacy.protected = false
  result = await parseSessionResult('900123', structuredClone(raw), host)
  assert.equal(result.visibility, Visibility.VISIBILITY_PUBLIC)
  assert.equal(
    isPublic({ __typename: 'TweetWithVisibilityResults', tweet: raw }),
    true,
  )
  const wrapped = {
    __typename: 'TweetWithVisibilityResults',
    tweet: structuredClone(raw),
    mediaVisibilityResults: {
      blurred_image_interstitial: {
        opacity: 1,
        text: 'Sensitive content',
        title: 'Warning',
      },
    },
  }
  assert.equal(isPublic(wrapped), true)
  assert.equal(
    (await parseSessionResult('900123', wrapped, host)).visibility,
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.equal(isPublic({ ...wrapped, limitedActionResults: {} }), false)
  assert.equal(
    isPublic({
      ...wrapped,
      mediaVisibilityResults: { audience_restriction: {} },
    }),
    false,
  )
  assert.equal(
    isPublic({ ...wrapped, mediaVisibilityResults: { interstitial: {} } }),
    false,
  )
  wrapped.tweet.core.user_results.result.legacy.protected = true
  assert.equal(isPublic(wrapped), false)
  assert.equal(isPublic({ ...raw, limitedActionResults: {} }), false)
  delete raw.core.user_results.result.legacy.protected
  assert.equal(isPublic(raw), false)
  result = await parseSessionResult('900123', structuredClone(raw), host)
  assert.equal(result.visibility, Visibility.VISIBILITY_PRIVATE)
})

test("a post's author decides its visibility and names why it is private", async () => {
  const tweet = (id: string, author: string, protectedFlag: boolean): any => ({
    __typename: 'Tweet',
    rest_id: id,
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: author,
          legacy: {
            screen_name: `user${author}`,
            name: `User ${author}`,
            protected: protectedFlag,
          },
        },
      },
    },
    legacy: {
      id_str: id,
      full_text: `post ${id}`,
      created_at: 'Mon Jan 01 00:00:00 +0000 2024',
      entities: { urls: [], hashtags: [], user_mentions: [] },
      extended_entities: { media: [] },
    },
  })
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  const parse = (raw: any) =>
    parseSessionResult('900123', structuredClone(raw), host)
  const protectedPost = await parse(tweet('900123', '42', true))
  assert.equal(protectedPost.visibility, Visibility.VISIBILITY_PRIVATE)
  assert.equal(protectedPost.privateSubject?.externalId, '42')
  assert.equal(protectedPost.privateSubject?.kind, 'profile')
  assert.deepEqual(protectedPost.publicSubjects, [])
  // A quote of a protected post no longer narrows a public author's post.
  const quoting = tweet('900123', '42', false)
  quoting.quoted_status_result = { result: tweet('900124', '43', true) }
  const open = await parse(quoting)
  assert.equal(open.visibility, Visibility.VISIBILITY_PUBLIC)
  assert.equal(open.privateSubject, undefined)
  assert.deepEqual(
    open.publicSubjects.map((s) => s.externalId),
    ['42'],
  )
  // A post reaching fewer people than its public author stays private and is
  // never opened by its author's publicity.
  const exclusive = tweet('900123', '42', false)
  exclusive.legacy.exclusive_tweet_info = { creator_results: {} }
  const narrowed = await parse(exclusive)
  assert.equal(narrowed.visibility, Visibility.VISIBILITY_PRIVATE)
  assert.equal(narrowed.privateSubject, undefined)
  const protectedExclusive = tweet('900123', '42', true)
  protectedExclusive.legacy.exclusive_tweet_info = { creator_results: {} }
  assert.equal((await parse(protectedExclusive)).privateSubject, undefined)
})

test('summary counts each media item in order, excluding author avatars', () => {
  const post = structuredClone(fixture.status)
  post.media.all = [
    { type: 'photo', url: 'https://media.test/1.jpg' },
    { type: 'photo', url: 'https://media.test/2.jpg' },
    { type: 'video', url: 'https://media.test/3.mp4' },
    { type: 'gif', url: 'https://media.test/4.mp4' },
  ]
  const result = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.equal(
    result.summary,
    `${post.author.name}：${post.text}[图片][图片][视频][视频]`,
  )
  assert.equal(result.authorName, post.author.name)
  assert.equal(result.publishedAt, '2026-01-01T00:00:00.000Z')
})

test('external media is kept as a link with its thumbnail, not as unsupported', () => {
  const post = structuredClone(fixture.status)
  const photo = {
    type: 'photo',
    id: 'media-200',
    url: 'https://media.test/photo.jpg',
  }
  const thumbnail = 'https://img.youtube.com/vi/Fixture_V1d/maxresdefault.jpg'
  post.media = {
    all: [photo],
    photos: [photo],
    external: {
      type: 'video',
      url: 'https://www.youtube.com/embed/Fixture_V1d',
      thumbnail_url: thumbnail,
      width: 1280,
      height: 720,
    },
  }
  const result = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.equal(result.incomplete, false)
  assert.deepEqual(result.warnings, [])
  // The post's own media first, then the embed's thumbnail, then the avatar.
  assert.deepEqual(
    result.resources.map((r) => [r.url, r.purpose]),
    [
      [photo.url, ''],
      [thumbnail, 'external'],
      [post.author.avatar_url, 'avatar'],
    ],
  )
  const entity = result.graph!.entities.find((e) => e.key === 'post')!
  assert.deepEqual(entity.resourceIndices, [0, 1])
  assert.deepEqual(JSON.parse(entity.dataJson.toString()).external_media, {
    url: 'https://www.youtube.com/embed/Fixture_V1d',
    width: 1280,
    height: 720,
  })
  // The thumbnail is not one of the post's media.
  assert.equal(result.summary, `${post.author.name}：${post.text}[图片]`)

  // Only an embed, without a thumbnail or text: still a post to keep.
  post.text = ''
  post.media = {
    external: { type: 'video', url: 'https://player.example.test/embed/1' },
  }
  const bare = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.equal(bare.incomplete, false)
  assert.deepEqual(
    bare.resources.filter((r) => r.purpose !== 'avatar'),
    [],
  )
  const data = JSON.parse(
    bare.graph!.entities.find((e) => e.key === 'post')!.dataJson.toString(),
  )
  assert.deepEqual(data.external_media, {
    url: 'https://player.example.test/embed/1',
  })
})

test('media of an unknown type, or an embed without an address, is unsupported', () => {
  for (const media of [
    { all: [{ type: 'hologram', url: 'https://media.test/1.bin' }] },
    {
      all: [{ type: 'photo', url: 'https://media.test/1.jpg' }],
      external: { type: 'video', url: 'javascript:void(0)' },
    },
  ]) {
    const post = structuredClone(fixture.status)
    post.media = media
    const result = normalize(
      post,
      post.id,
      'fxtwitter',
      Visibility.VISIBILITY_PUBLIC,
    )
    assert.equal(result.incomplete, true)
    assert.deepEqual(result.warnings, ['不支持此类媒体。'])
    const data = JSON.parse(
      result.graph!.entities.find((e) => e.key === 'post')!.dataJson.toString(),
    )
    assert.equal(data.external_media, undefined)
  }
})

for (const type of ['photo', 'video'] as const) {
  test(`${type} cache identity follows media ID rather than download URL`, () => {
    const post = structuredClone(fixture.status)
    const item = {
      id: 'media-100',
      type,
      url: `https://media.test/original.${type === 'photo' ? 'jpg' : 'mp4'}`,
    }
    post.media = { all: [item] }
    const resource = () =>
      normalize(
        post,
        post.id,
        'fxtwitter',
        Visibility.VISIBILITY_PUBLIC,
      ).resources.find((r) => r.purpose === '')!
    const key = resource().immutableKey
    assert.ok(key.includes(item.id))
    item.url = `https://other.test/changed.${type === 'photo' ? 'jpg' : 'mp4'}?token=new`
    assert.equal(resource().immutableKey, key)
    item.id = 'media-101'
    assert.notEqual(resource().immutableKey, key)
    item.id = ''
    const fallback = resource().immutableKey
    assert.ok(fallback.includes(item.url))
    item.url += '&version=2'
    assert.notEqual(resource().immutableKey, fallback)
  })
}

test('session quote capture keeps the quoted post by reference through GraphQL normalization', async () => {
  const tweet = (id: string, author: string, text: string): any => ({
    __typename: 'Tweet',
    rest_id: id,
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: author,
          legacy: {
            screen_name: `user${author}`,
            name: `User ${author}`,
            protected: false,
          },
        },
      },
    },
    legacy: {
      id_str: id,
      full_text: text,
      created_at: 'Mon Jan 01 00:00:00 +0000 2024',
      entities: { urls: [], hashtags: [], user_mentions: [] },
      extended_entities: { media: [] },
    },
  })
  const raw = tweet('900123', '42', 'quoting another post')
  raw.core.user_results.result.is_blue_verified = true
  raw.core.user_results.result.legacy.verified_type = 'Government'
  raw.legacy.extended_entities.media.push({
    id_str: '51',
    type: 'photo',
    media_url_https: 'https://media.test/tag.jpg',
    original_info: { width: 200, height: 150 },
    indices: [0, 0],
    features: {
      all: {
        tags: [{ user_id: '37', screen_name: 'tag_fixture', name: 'Fixture' }],
      },
    },
  })
  raw.legacy.quoted_status_id_str = '900124'
  raw.quoted_status_result = {
    result: tweet('900124', '43', 'quoted original'),
  }
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  const result = await parseSessionResult('900123', structuredClone(raw), host)
  assert.deepEqual(
    JSON.parse(Buffer.from(result.graph!.entities[0].dataJson).toString())
      .photo_tags,
    [
      {
        position: 0,
        users: [{ id: '37', username: 'tag_fixture', name: 'Fixture' }],
      },
    ],
  )
  assert.deepEqual(
    JSON.parse(
      Buffer.from(
        result.graph!.entities.find((e) => e.key === 'author')!.dataJson,
      ).toString(),
    ).metadata.verification,
    { verified: true, type: 'government' },
  )
  const reference = result.graph!.entities.find(
    (e) => e.externalId === '900124',
  )!
  assert.ok(reference)
  assert.equal(result.visibility, Visibility.VISIBILITY_PUBLIC)
  assert.ok(
    result.graph!.relations.some(
      (r) =>
        r.source === 'post' &&
        r.target === reference.key &&
        r.type === 'quoted',
    ),
  )
  assert.ok(
    result.relatedTargets.some(
      (t) => t.url === 'https://x.com/x/status/900124',
    ),
  )
  // The quoted post's author belongs to the quoted post's own capture.
  assert.equal(
    result.relatedTargets.some((t) => t.url === 'https://x.com/i/user/43'),
    false,
  )
  // A quote nested in the quote (GraphQL may carry one) is the quoted
  // post's own: only its capture reads it, as the next card down.
  const nested = structuredClone(raw)
  nested.quoted_status_result.result.legacy.quoted_status_id_str = '900125'
  nested.quoted_status_result.result.quoted_status_result = {
    result: tweet('900125', '44', 'quoted by the quoted post'),
  }
  const outer = await parseSessionResult('900123', nested, host)
  assert.deepEqual(
    outer
      .graph!.entities.filter((e) => e.type === 'x.post')
      .map((e) => e.externalId),
    ['900123', '900124'],
  )
  assert.equal(
    outer.relatedTargets.some((t) => t.url.endsWith('/900125')),
    false,
  )
  // A protected quoted post is kept by reference and does not narrow this one.
  raw.quoted_status_result.result.core.user_results.result.legacy.protected = true
  assert.equal(
    (await parseSessionResult('900123', structuredClone(raw), host)).visibility,
    Visibility.VISIBILITY_PUBLIC,
  )
  await assert.rejects(
    () => parseSessionResult('900125', structuredClone(raw), host),
    /平台返回的动态数据无效/,
  )
})

test('public provider keeps a protected quote or repost by reference only', async () => {
  for (const field of ['quote', 'repost']) {
    const server = httpServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          code: 200,
          status: {
            type: 'status',
            id: '20',
            text: 'root',
            media: { all: [] },
            author: { protected: false },
            [field]: {
              type: 'status',
              id: '21',
              text: 'private',
              author: { id: '456', screen_name: 'hidden', protected: true },
            },
          },
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address() as any
      const result = await fetchPublic(
        '20',
        AbortSignal.timeout(2000),
        `http://127.0.0.1:${address.port}`,
      )
      const reference = result.graph!.entities.find(
        (e) => e.externalId === '21',
      )!
      assert.deepEqual(JSON.parse(Buffer.from(reference.dataJson).toString()), {
        text: '',
      })
      assert.equal(
        result.graph!.entities.some((e) => e.externalId === '456'),
        false,
      )
    } finally {
      server.close()
    }
  }
})

test("a repost's link is saved as the reposted post", async () => {
  const server = httpServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        code: 200,
        status: {
          type: 'status',
          id: '21',
          text: 'original',
          media: { all: [] },
          author: { id: '456', screen_name: 'author', protected: false },
          reposted_by: { id: '123', screen_name: 'reposter' },
        },
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address() as any
    const result = await fetchPublic(
      '20',
      AbortSignal.timeout(2000),
      `http://127.0.0.1:${address.port}`,
    )
    assert.equal(result.externalId, '20')
    assert.equal(result.canonicalTarget?.externalId, '21')
    assert.equal(result.canonicalTarget?.url, 'https://x.com/x/status/21')
    const graph = result.graph!
    assert.equal(
      graph.entities.find((e) => e.key === graph.root)?.externalId,
      '21',
    )
    assert.equal(
      graph.relations.some((r) => r.type === 'reposted'),
      false,
    )
  } finally {
    server.close()
  }
})

test('missing posts are reported as not found, other failures stay generic', () => {
  for (const [error, message] of [
    [responseError(404, null, 'post'), '动态不存在或已删除'],
    [responseError(404, null, 'profile'), '账号不存在或已改名'],
    // An X endpoint's 404 refuses the request; it says nothing about a post.
    [responseError(404, null, 'api'), 'X 接口请求被拒绝'],
    [responseError(404, null, 'list'), 'X 接口请求被拒绝'],
    [
      responseError(404, null, 'post', 'suspended'),
      '账号已被封禁，解封后可重新抓取',
    ],
    [responseError(400, null, 'post'), '无法获取该动态'],
    [responseError(400, null, 'list'), '无法获取关注列表'],
  ] as const) {
    assert.equal(error.message, message)
    assert.equal(error.code, status.FAILED_PRECONDITION)
  }
})

test('the public post API marks a missing post deleted and a suspended one suspended', async () => {
  let body: unknown
  let code = 200
  const server = httpServer((_req, res) => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const failure = () =>
    fetchPublic('42', new AbortController().signal, endpoint).then(
      () => assert.fail('expected a failure'),
      (error) => error,
    )
  try {
    body = { code: 404, message: 'NOT_FOUND' }
    assert.equal(sourceState(await failure()), 'deleted')
    body = {
      code: 404,
      status: { type: 'tombstone', reason: 'suspended' },
      author: null,
    }
    const suspended = await failure()
    assert.equal(sourceState(suspended), 'suspended')
    assert.equal(suspended.message, '账号已被封禁，解封后可重新抓取')
    // X's own reasons, passed on: no second answer needed. A bare 404 may
    // be the instance's own failure and waits for one.
    const explicit = (e: any) => e.metadata.get('source-state-explicit')[0]
    assert.equal(explicit(suspended), '1')
    body = { code: 404, status: { type: 'tombstone', reason: 'deleted' } }
    const deleted = await failure()
    assert.equal(sourceState(deleted), 'deleted')
    assert.equal(explicit(deleted), '1')
    // Other reasons name a post that exists.
    for (const reason of ['private', 'blocked', 'unavailable']) {
      body = { code: 404, status: { type: 'tombstone', reason } }
      const error = await failure()
      assert.equal(sourceState(error), undefined)
      assert.equal(error.message, '无法获取该动态')
    }
    body = { code: 404, message: 'NOT_FOUND' }
    assert.equal(explicit(await failure()), undefined)
    // A protected post exists; only the account cannot read it.
    body = { code: 401, message: 'PRIVATE_TWEET' }
    assert.equal(sourceState(await failure()), undefined)
    code = 404
    body = { code: 404 }
    assert.equal(sourceState(await failure()), 'deleted')
  } finally {
    server.close()
  }
  // GraphQL 404s mean a stale query, never a missing post.
  assert.equal(sourceState(responseError(404, null, 'api')), undefined)
})
