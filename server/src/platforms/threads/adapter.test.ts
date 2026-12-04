import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { isDeepStrictEqual } from 'node:util'
import { test } from 'vitest'
import { rateLimitedKey } from '../platform.ts'
import { FetchRequest, Visibility, type FetchResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { postResult, profileResult, type Node } from './entities.ts'
import { LOGIN_LOST, ProviderError } from './errors.ts'
import { resolveTarget } from './resolve.ts'
import { CaptureStrategy, SESSION_PROVIDER } from './strategy.ts'
import {
  code,
  credential,
  image,
  other,
  post,
  postPageHtml,
  profile,
  requireLogin,
  video,
  webFixture,
  type Seen,
} from './test-fixtures.ts'
import { createThreadsPlatform } from './index.ts'

const signal = () => new AbortController().signal
const NOW = Date.parse('2026-06-01T00:00:00Z')

function request(url: string, extra: Partial<FetchRequest> = {}): FetchRequest {
  return FetchRequest.fromPartial({
    ...resolveTarget(url),
    providerId: SESSION_PROVIDER,
    connectionId: 'one',
    accessScope: 'connection:one',
    ...extra,
  })
}
const postURL = (id: string) =>
  `https://www.threads.com/@fixture.writer/post/${code(id)}`
const profileURL = 'https://www.threads.com/@fixture.writer'

/** The strategy over the fixture web, reading with the fixture account. */
const reader = (
  fixture: Parameters<typeof webFixture>[0],
  seen?: Seen[],
  now = NOW,
) => {
  const strategy = new CaptureStrategy(webFixture(fixture, seen), () => now)
  return {
    fetch: (req: FetchRequest, signal: AbortSignal) =>
      strategy.fetch(req, signal, credential),
  }
}

const data = (result: FetchResponse, key: string) =>
  JSON.parse(
    Buffer.from(
      result.graph!.entities.find((e) => e.key === key)!.dataJson,
    ).toString(),
  )
const entity = (result: FetchResponse, type: string, id: string) =>
  result.graph!.entities.find((e) => e.type === type && e.externalId === id)
const relations = (result: FetchResponse, type: string) =>
  result.graph!.relations.filter((r) => r.type === type)
const rejectsWith = (
  promise: Promise<unknown>,
  code: status,
  check: (error: ProviderError) => boolean = () => true,
) =>
  assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof ProviderError && error.code === code && check(error),
  )

test('resolves post and profile links on both domains; rejects others', () => {
  const id = '3100000000000000101'
  for (const url of [
    `https://www.threads.com/@Fixture.Writer/post/${code(id)}`,
    `https://threads.net/@fixture.writer/post/${code(id)}/media`,
    `http://www.threads.net/@fixture.writer/post/${code(id)}?xmt=fixture#x`,
  ]) {
    const target = resolveTarget(url)
    assert.equal(target.kind, 'post')
    assert.equal(target.externalId, id)
    assert.equal(target.url, postURL(id))
  }
  assert.equal(
    resolveTarget(`https://www.threads.net/t/${code(id)}`).url,
    `https://www.threads.com/t/${code(id)}`,
  )
  for (const tab of ['', '/', '/replies', '/media', '/reposts']) {
    const target = resolveTarget(`https://threads.com/@Fixture.Writer${tab}`)
    assert.equal(target.kind, 'profile')
    assert.equal(target.externalId, 'handle:fixture.writer')
    assert.equal(target.url, profileURL)
    assert.equal(target.collection, true)
  }
  for (const url of [
    'https://www.threads.com/',
    'https://www.threads.com/search?q=x',
    'https://www.threads.com/@a..b',
    'https://www.threads.com/@fixture.writer/followers',
    'https://threads.com.evil.test/@fixture.writer',
    'https://user@www.threads.com/@fixture.writer',
    'https://www.threads.com:8443/@fixture.writer',
  ])
    assert.throws(() => resolveTarget(url), url)
})

test('reads a post from its page: text, author, mentions, topic, link card, counts', async () => {
  const id = '3100000000000000101'
  const target = post(id, {
    caption: { text: 'Hello @other.writer' },
    text_post_app_info: {
      text_fragments: {
        fragments: [
          { fragment_type: 'plaintext', plaintext: 'Hello ' },
          {
            fragment_type: 'mention',
            plaintext: '@other.writer',
            mention_fragment: { mentioned_user: other },
          },
        ],
      },
      tag_header: { display_name: 'Fixture Topic', id: '42' },
      link_preview_attachment: {
        url: 'https://l.threads.com/?u=https%3A%2F%2Fexample.test%2Fa&e=x',
        display_url: 'example.test',
        title: 'An example',
      },
      direct_reply_count: 3,
      repost_count: 4,
      quote_count: 5,
    },
  })
  const seen: Seen[] = []
  const result = await reader(
    { posts: { [code(id)]: postPageHtml(target) } },
    seen,
  ).fetch(request(`https://www.threads.com/t/${code(id)}`), signal())
  assert.deepEqual(
    seen.map((s) => new URL(s.url).pathname),
    [`/t/${code(id)}`, `/@fixture.writer/post/${code(id)}`],
  )
  assert.equal(result.text, 'Hello @other.writer')
  assert.equal(result.providerId, SESSION_PROVIDER)
  assert.equal(result.visibility, Visibility.VISIBILITY_PRIVATE)
  assert.equal(result.publishedAt, new Date(1780000101 * 1000).toISOString())
  assert.equal(result.summary, 'Fixture Writer：Hello @other.writer')
  assert.deepEqual(data(result, 'post'), {
    text: 'Hello @other.writer',
    shortcode: code(id),
    published_at: new Date(1780000101 * 1000).toISOString(),
    topic: { name: 'Fixture Topic', id: '42' },
    link_preview: {
      url: 'https://example.test/a',
      site_name: 'example.test',
      title: 'An example',
    },
    replies: 3,
    reposts: 4,
    quotes: 5,
    likes: 7,
  })
  assert.equal(data(result, 'author').username, 'fixture.writer')
  assert.equal(entity(result, 'threads.profile', '9001')!.contextOnly, true)
  const mentioned = entity(result, 'threads.profile', '9002')!
  assert.deepEqual(relations(result, 'mentions'), [
    { source: 'post', target: mentioned.key, type: 'mentions' },
  ])
  assert.deepEqual(
    result.relatedTargets.map((t) => [t.url, t.refreshAfterSeconds]),
    [
      [profileURL, 60],
      ['https://www.threads.com/@other.writer', 3600],
    ],
  )
  // The page's data is kept, not its markup.
  assert.equal(result.sourceResponses.length, 1)
  const source = JSON.parse(
    Buffer.from(result.sourceResponses[0]!.body).toString(),
  )
  assert.deepEqual(Object.keys(source).toSorted(), [
    'BarcelonaPostPageDownwardQuery',
    'BarcelonaPostPageTargetQuery',
    'BarcelonaPostPageUpwardQuery',
  ])
})

test('hidden like counts are left out; an automatic capture does not chase mentions', () => {
  const id = '3100000000000000102'
  const result = postResult(
    {
      post: post(id, {
        like_and_view_counts_disabled: true,
        like_count: 0,
        text_post_app_info: {
          text_fragments: {
            fragments: [
              {
                fragment_type: 'mention',
                plaintext: '@other.writer',
                mention_fragment: { mentioned_user: other },
              },
            ],
          },
        },
      }),
      above: [],
      continuation: [],
    },
    id,
    Visibility.VISIBILITY_PUBLIC,
    { explicit: false, provider: SESSION_PROVIDER },
  )
  assert.equal(data(result, 'post').likes, undefined)
  assert.equal(relations(result, 'mentions').length, 1)
  assert.deepEqual(
    result.relatedTargets.map((t) => t.url),
    [profileURL],
  )
})

test('keeps carousel order, the best rendition of each slide, tags and spoilers', () => {
  const id = '3100000000000000103'
  const result = postResult(
    {
      post: post(id, {
        media_type: 8,
        text_post_app_info: { is_spoiler_media: true },
        carousel_media: [
          { pk: '3100000000000000201', ...image('one') },
          { pk: '3100000000000000202', ...video('two') },
          {
            pk: '3100000000000000203',
            ...image('three'),
            accessibility_caption: 'A made-up picture',
            usertags: { in: [{ user: other }] },
          },
        ],
      }),
      above: [],
      continuation: [],
    },
    id,
    Visibility.VISIBILITY_PUBLIC,
    { explicit: true, provider: SESSION_PROVIDER },
  )
  assert.deepEqual(
    result.resources
      .filter((r) => r.purpose !== 'avatar')
      .map((r) => [r.kind, r.url, r.immutableKey, r.sensitive]),
    [
      [
        'image',
        'https://cdn.test/m/one.jpg?sig=1',
        'threads:media:3100000000000000201:image',
        true,
      ],
      [
        'video',
        'https://cdn.test/m/two.mp4?sig=1',
        'threads:media:3100000000000000202:video',
        true,
      ],
      [
        'image',
        'https://cdn.test/m/three.jpg?sig=1',
        'threads:media:3100000000000000203:image',
        true,
      ],
    ],
  )
  const three = result.resources.find((r) => r.url.includes('three'))!
  assert.equal(three.altText, 'A made-up picture')
  assert.equal(three.width, 1080)
  assert.deepEqual(data(result, 'post').photo_tags, [
    {
      position: result.resources.indexOf(three),
      users: [{ id: '9002', username: 'other.writer', name: 'Other Writer' }],
    },
  ])
  assert.equal(result.incomplete, false)
})

test('a video post keeps its first rendition and its size', () => {
  const id = '3100000000000000104'
  const result = postResult(
    { post: post(id, video('clip')), above: [], continuation: [] },
    id,
    Visibility.VISIBILITY_PUBLIC,
    { explicit: true, provider: SESSION_PROVIDER },
  )
  const media = result.resources.filter((r) => r.purpose !== 'avatar')
  assert.equal(media.length, 1)
  assert.equal(media[0]!.kind, 'video')
  assert.equal(media[0]!.url, 'https://cdn.test/m/clip.mp4?sig=1')
  assert.deepEqual([media[0]!.width, media[0]!.height], [720, 1280])
  assert.ok(media[0]!.thumbnailUrl)
})

test('quotes and reposts point at the other post, captured on its own', () => {
  const id = '3100000000000000105'
  const quotedId = '3100000000000000106'
  const quoted = post(quotedId, {}, other)
  const result = postResult(
    {
      post: post(id, {
        text_post_app_info: { share_info: { quoted_post: quoted } },
      }),
      above: [],
      continuation: [],
    },
    id,
    Visibility.VISIBILITY_PUBLIC,
    { explicit: true, provider: SESSION_PROVIDER },
  )
  const stub = entity(result, 'threads.post', quotedId)!
  assert.equal(stub.contextOnly, true)
  assert.deepEqual(JSON.parse(Buffer.from(stub.dataJson).toString()), {
    text: '',
    shortcode: code(quotedId),
    published_at: new Date(1780000106 * 1000).toISOString(),
  })
  assert.deepEqual(relations(result, 'quoted'), [
    { source: 'post', target: stub.key, type: 'quoted' },
  ])
  const author = entity(result, 'threads.profile', '9002')!
  assert.deepEqual(
    relations(result, 'authored_by').find((r) => r.source === stub.key),
    { source: stub.key, target: author.key, type: 'authored_by' },
  )
  const quotedTarget = result.relatedTargets.find(
    (t) =>
      t.url === `https://www.threads.com/@other.writer/post/${code(quotedId)}`,
  )!
  assert.equal(quotedTarget.refreshAfterSeconds, 60)
  assert.equal(quotedTarget.postType, '')

  const repost = postResult(
    {
      post: post(id, {
        text_post_app_info: { share_info: { reposted_post: quoted } },
      }),
      above: [],
      continuation: [],
    },
    id,
    Visibility.VISIBILITY_PUBLIC,
    { explicit: true, provider: SESSION_PROVIDER },
  )
  assert.equal(relations(repost, 'reposted').length, 1)
})

test('saves the author’s own thread around a post, not other people’s replies', async () => {
  const [root, a, b, focus, c, d, reply] = [
    '3100000000000000110',
    '3100000000000000111',
    '3100000000000000112',
    '3100000000000000113',
    '3100000000000000114',
    '3100000000000000115',
    '3100000000000000116',
  ]
  const page = postPageHtml(
    post(focus),
    // Someone else started it; the writer's own posts lead to this one.
    [post(root, {}, other), post(a), post(b)],
    [post(c), post(d), post(reply, {}, other)],
  )
  const result = await reader({ posts: { [code(focus)]: page } }).fetch(
    request(postURL(focus)),
    signal(),
  )
  const thread = relations(result, 'thread').map(
    (r) => result.graph!.entities.find((e) => e.key === r.target)!.externalId,
  )
  assert.deepEqual(thread, [a, b, c, d])
  const targets = result.relatedTargets.filter((t) => t.postType === 'thread')
  assert.deepEqual(
    targets.map((t) => t.url),
    [a, b, c, d].map(postURL),
  )
  // Each stub carries its time, which orders the thread.
  for (const id of [a, b, c, d])
    assert.ok(
      JSON.parse(
        Buffer.from(entity(result, 'threads.post', id)!.dataJson).toString(),
      ).published_at,
    )
  assert.equal(entity(result, 'threads.post', root), undefined)
  assert.equal(entity(result, 'threads.post', reply), undefined)
})

test('a deleted post is gone; one the account may not see is not', async () => {
  const id = '3100000000000000120'
  await rejectsWith(
    reader({
      posts: { [code(id)]: { location: '/?error=invalid_post' } },
    }).fetch(request(postURL(id)), signal()),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
  // A page without the post is one shown only to some.
  await rejectsWith(
    reader({ posts: { [code(id)]: '<html></html>' } }).fetch(
      request(postURL(id)),
      signal(),
    ),
    status.NOT_FOUND,
    (error) => !error.metadata.get('source-state').length,
  )
  // An offsite redirect is not followed.
  await rejectsWith(
    reader({
      posts: { [code(id)]: { location: 'https://evil.test/' } },
    }).fetch(request(postURL(id)), signal()),
    status.UNAVAILABLE,
  )
  // The post's own page saying it is unavailable.
  const unavailable = post(id, {
    text_post_app_info: { is_post_unavailable: true },
  })
  await rejectsWith(
    reader({ posts: { [code(id)]: postPageHtml(unavailable) } }).fetch(
      request(postURL(id)),
      signal(),
    ),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
})

function timelineFixture() {
  const ids = Array.from({ length: 5 }, (_, i) => `310000000000000013${i}`)
  const reposted = post('3100000000000000140', {}, other)
  return {
    ids,
    reposted,
    fixture: {
      handles: { 'fixture.writer': { pk: '9001', username: 'fixture.writer' } },
      profiles: { '9001': profile() },
      timelines: {
        '': {
          rows: [
            [
              post(ids[0]!, {
                text_post_app_info: {
                  pinned_post_info: { is_pinned_to_profile: true },
                },
              }),
            ],
            // A thread: the writer's continuation goes with its first post.
            [
              post(ids[1]!),
              post(ids[2]!),
              post('3100000000000000141', {}, other),
            ],
            [
              post('3100000000000000142', {
                text_post_app_info: { share_info: { reposted_post: reposted } },
              }),
            ],
          ],
          next: 'cursor-2',
        },
        'cursor-2': {
          rows: [[post(ids[3]!)], [post(ids[4]!, video('later'))]],
        },
      },
    },
  }
}

test('reads a profile and its timeline: pinned posts, threads, reposts, paging', async () => {
  const { ids, reposted, fixture } = timelineFixture()
  const seen: Seen[] = []
  const strategy = reader(fixture, seen)
  const first = await strategy.fetch(
    request(profileURL, { pageSize: 3 }),
    signal(),
  )
  assert.equal(first.canonicalTarget!.externalId, '9001')
  assert.equal(first.canonicalTarget!.url, profileURL)
  const author = data(first, 'author')
  assert.equal(author.username, 'fixture.writer')
  assert.equal(author.avatar_url, 'https://cdn.test/v/writer-640.jpg?sig=1')
  assert.deepEqual(author.metadata, {
    description: 'Writes @other.writer',
    protected: false,
    verified: false,
    followers: 120,
    url: 'https://example.test/',
    instagram_linked: true,
    pinned_posts: [ids[0]],
  })
  assert.equal(
    first.resources[0]!.immutableKey,
    'threads:avatar:/v/writer-640.jpg',
  )
  assert.equal(relations(first, 'mentions').length, 1)
  assert.deepEqual(
    first.relatedTargets
      .filter((t) => t.listedAt)
      .map((t) => [t.url, t.pinned, t.postType]),
    [
      [postURL(ids[0]!), true, 'post'],
      [postURL(ids[1]!), false, 'post'],
      [
        `https://www.threads.com/@other.writer/post/${code('3100000000000000140')}`,
        false,
        'repost',
      ],
    ],
  )
  const listed = first.relatedTargets.find((t) => t.url === postURL(ids[1]!))!
  const prefetch = JSON.parse(Buffer.from(listed.prefetch).toString())
  assert.equal(prefetch.source, 'session')
  assert.deepEqual(
    prefetch.continuation.map((p: Node) => p.pk),
    [ids[2]],
  )
  const repostStub = entity(first, 'threads.post', reposted.pk)!
  assert.deepEqual(relations(first, 'reposted'), [
    { source: 'author', target: repostStub.key, type: 'reposted' },
  ])
  assert.deepEqual(JSON.parse(first.nextPageCursor), {
    user: '9001',
    mode: 'web',
    cursor: 'cursor-2',
  })
  // The home page once, then the queries, with its session.
  const query = seen.find(
    (s) => s.name === 'BarcelonaProfileThreadsTabRefetchableDirectQuery',
  )!
  assert.equal(query.headers.get('x-fb-lsd'), 'fixture-lsd')
  assert.equal(query.headers.get('x-csrftoken'), 'fixture-csrf')
  // Signed in: the account's cookies, renewed by the home page's, and the
  // page's request token; not the header visitors send.
  assert.equal(
    query.headers.get('cookie'),
    'sessionid=9100%3Afixture%3Atoken; csrftoken=fixture-csrf; ds_user_id=9100; mid=fixture-mid',
  )
  assert.equal(query.headers.get('x-logged-out-threads-migrated-request'), null)
  assert.ok(seen.every((s) => s.headers.get('cookie')?.includes('sessionid=')))
  assert.ok(
    first.sourceResponses.every(
      (s) => s.visibility === Visibility.VISIBILITY_PRIVATE,
    ),
  )
  assert.equal(
    seen.filter((s) => s.url === 'https://www.threads.com/').length,
    1,
  )

  // The next page goes on from the cursor, by the account's id.
  const second = await strategy.fetch(
    FetchRequest.fromPartial({
      ...request(profileURL),
      externalId: '9001',
      pageCursor: first.nextPageCursor,
    }),
    signal(),
  )
  assert.deepEqual(
    second.relatedTargets.filter((t) => t.listedAt).map((t) => t.mediaTypes),
    [[], ['video']],
  )
  assert.equal(second.nextPageCursor, '')
  assert.equal(
    JSON.parse(Buffer.from(second.graph!.entities[0]!.dataJson).toString())
      .metadata.pinned_posts,
    undefined,
  )
})

test('a listed post is captured from its listing while fresh', async () => {
  const { ids, fixture } = timelineFixture()
  const first = await reader(fixture).fetch(request(profileURL), signal())
  const listed = first.relatedTargets.find((t) => t.url === postURL(ids[1]!))!
  const seen: Seen[] = []
  const result = await reader({}, seen).fetch(
    request(listed.url, { automatic: true, prefetch: listed.prefetch }),
    signal(),
  )
  assert.equal(seen.length, 0)
  assert.equal(result.text, `Post ${ids[1]}`)
  assert.deepEqual(
    result.relatedTargets
      .filter((t) => t.postType === 'thread')
      .map((t) => t.url),
    [postURL(ids[2]!)],
  )
  // Stale, or for another post: read from the page.
  const stale = reader({}, undefined, NOW + 2 * 3600_000)
  await assert.rejects(
    stale.fetch(
      request(listed.url, { automatic: true, prefetch: listed.prefetch }),
      signal(),
    ),
  )
})

test('stops at the date cutoff, keeping the cursor', async () => {
  const { fixture } = timelineFixture()
  const result = await reader(fixture).fetch(
    request(profileURL, { since: new Date(1780000200 * 1000).toISOString() }),
    signal(),
  )
  assert.equal(JSON.parse(result.nextPageCursor).cursor, 'cursor-2')
})

test('an unknown handle is not gone; a profile id that is no more is', async () => {
  await rejectsWith(
    reader({ handles: {} }).fetch(request(profileURL), signal()),
    status.NOT_FOUND,
    (error) => !error.metadata.get('source-state').length,
  )
  await rejectsWith(
    reader({ profiles: {} }).fetch(
      FetchRequest.fromPartial({ ...request(profileURL), externalId: '9001' }),
      signal(),
    ),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
})

test('a private profile the account follows is read like any', async () => {
  const { fixture } = timelineFixture()
  const result = await reader({
    ...fixture,
    profiles: { '9001': profile({ text_post_app_is_private: true }) },
  }).fetch(request(profileURL), signal())
  assert.equal(data(result, 'author').metadata.protected, true)
  assert.equal(result.relatedTargets.filter((t) => t.listedAt).length, 5)
})

test('lost logins and limits', async () => {
  const { fixture } = timelineFixture()
  const lost = (error: ProviderError) => error.message === LOGIN_LOST
  const limited = (error: ProviderError) =>
    error.metadata.get(rateLimitedKey)[0] === '1'
  // The home page signed in as nobody, or sent to the login page.
  await rejectsWith(
    reader({ ...fixture, signedIn: false }).fetch(
      request(profileURL),
      signal(),
    ),
    status.UNAUTHENTICATED,
    lost,
  )
  const query = '/graphql/query'
  for (const [path, answer, code, check] of [
    [
      '/',
      () => Response.redirect('https://www.threads.com/login', 302),
      status.UNAUTHENTICATED,
      lost,
    ],
    [
      query,
      () => new Response('', { status: 401 }),
      status.UNAUTHENTICATED,
      lost,
    ],
    [
      query,
      () => Response.json({ require_login: true }),
      status.UNAUTHENTICATED,
      lost,
    ],
    // How it refused visitors (2026-12): with a login, a limit.
    [query, () => requireLogin(), status.RESOURCE_EXHAUSTED, limited],
    [query, () => requireLogin(200), status.RESOURCE_EXHAUSTED, limited],
    [
      query,
      () =>
        new Response('', { status: 429, headers: { 'retry-after': '120' } }),
      status.RESOURCE_EXHAUSTED,
      (error: ProviderError) =>
        limited(error) && error.metadata.get('retry-after')[0] === '120',
    ],
    [query, () => new Response('', { status: 403 }), status.PERMISSION_DENIED],
  ] as const)
    await rejectsWith(
      reader({ ...fixture, answers: { [path]: answer } }).fetch(
        request(profileURL),
        signal(),
      ),
      code,
      check,
    )
  // A timeline limited midway keeps what it read, interrupted.
  const partial = await reader({
    ...fixture,
    timelines: { '': fixture.timelines[''] },
  }).fetch(request(profileURL), signal())
  assert.equal(partial.interrupted, true)
  assert.equal(partial.relatedTargets.filter((t) => t.listedAt).length, 3)
})

test('a cursor of the Instagram app starts over; another account’s is refused', async () => {
  const { fixture } = timelineFixture()
  const seen: Seen[] = []
  const cursor = (value: Node) =>
    FetchRequest.fromPartial({
      ...request(profileURL),
      externalId: '9001',
      pageCursor: JSON.stringify(value),
    })
  // Threads read through Instagram accounts until 2026-12.
  const over = await reader(fixture, seen).fetch(
    cursor({ user: '9001', mode: 'session', cursor: 'x' }),
    signal(),
  )
  assert.equal(over.relatedTargets.filter((t) => t.listedAt).length, 5)
  assert.ok(
    seen
      .filter(
        (s) => s.name === 'BarcelonaProfileThreadsTabRefetchableDirectQuery',
      )
      .every((s) => s.variables!.after !== 'x'),
  )
  await rejectsWith(
    reader(fixture).fetch(
      cursor({ user: '9009', mode: 'web', cursor: 'x' }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
  )
  await rejectsWith(
    reader(fixture).fetch(
      request(postURL('3100000000000000101'), { pageCursor: 'x' }),
      signal(),
    ),
    status.INVALID_ARGUMENT,
  )
})

// ------------------------------------------------------------ the platform

test('the platform reads only with a Threads account, and checks its sources', async () => {
  const id = '3100000000000000101'
  const page = postPageHtml(post(id))
  const platform = createThreadsPlatform(
    new CaptureStrategy(webFixture({ posts: { [code(id)]: page } }), () => NOW),
  )
  assert.deepEqual(
    platform.description.providers.map((p) => [p.id, p.authentication]),
    [[SESSION_PROVIDER, 'session']],
  )
  assert.deepEqual(platform.retiredProviders, [
    'threads-web',
    'instagram-session',
  ])
  const lent = {
    credential: {
      data: Buffer.from(JSON.stringify(credential)),
    },
  }
  const result = await platform.fetch(request(postURL(id), lent), signal())
  assert.equal(result.externalId, id)
  assert.equal(result.providerId, SESSION_PROVIDER)
  // A profile may be addressed by its id once known; a post by its own only.
  await assert.rejects(
    platform.fetch(
      FetchRequest.fromPartial({
        ...request(postURL(id), lent),
        externalId: '1',
      }),
      signal(),
    ),
    (error: Error & { code?: status }) =>
      error.code === status.INVALID_ARGUMENT,
  )
  for (const extra of [
    // Without an account, or a source it no longer has.
    { providerId: 'threads-web', connectionId: '', accessScope: 'public' },
    { providerId: 'instagram-session' },
    { connectionId: '' },
    { accessScope: 'public' },
    { credential: { data: Buffer.from('{}') } },
  ])
    await assert.rejects(
      platform.fetch(request(postURL(id), { ...lent, ...extra }), signal()),
      (error: Error & { code?: status }) =>
        error.code === status.INVALID_ARGUMENT,
    )
})

test('an account is added by a threads.com cookie and checked signed in', async () => {
  const platform = createThreadsPlatform(
    undefined,
    webFixture({
      profiles: { '9100': { pk: '9100', username: 'fixture.reader' } },
    }),
  )
  const paste =
    'ig_did=fixture-did; sessionid=9100%3Afixture%3Atoken; other=x; csrftoken=fixture-csrf; ds_user_id=9100'
  const prepared = platform.prepareCredential(
    SESSION_PROVIDER,
    Buffer.from(paste),
  )
  // Only the cookies it needs are kept.
  assert.deepEqual(JSON.parse(Buffer.from(prepared.data).toString()), {
    ig_did: 'fixture-did',
    sessionid: '9100%3Afixture%3Atoken',
    csrftoken: 'fixture-csrf',
    ds_user_id: '9100',
  })
  // Its Base64 too.
  assert.deepEqual(
    platform.prepareCredential(
      SESSION_PROVIDER,
      Buffer.from(Buffer.from(paste).toString('base64')),
    ),
    prepared,
  )
  for (const bad of [
    'csrftoken=fixture-csrf',
    'sessionid=a',
    'sessionid=a; sessionid=b; csrftoken=c',
    'sessionid=a b; csrftoken=c',
    'sessionid=a; csrftoken=c; ds_user_id=me',
    'not a cookie',
  ])
    assert.throws(
      () => platform.prepareCredential(SESSION_PROVIDER, Buffer.from(bad)),
      (error: ProviderError) => error.code === status.INVALID_ARGUMENT,
    )
  assert.deepEqual(
    await platform.checkConnection(SESSION_PROVIDER, prepared, signal()),
    { accountId: '9100', username: 'fixture.reader' },
  )
  // The page names no Threads id signed in: the account is the cookie's,
  // its `sessionid`'s when there is no `ds_user_id`, confirmed by its
  // profile, read with the form the web client sends and without the
  // header Threads refuses signed in (`webFixture`).
  const seen: Seen[] = []
  const checked = (profiles: Record<string, Node>, cookie: string) =>
    createThreadsPlatform(
      undefined,
      webFixture({ profiles }, seen),
    ).checkConnection(
      SESSION_PROVIDER,
      platform.prepareCredential(SESSION_PROVIDER, Buffer.from(cookie)),
      signal(),
    )
  const reader = { '9100': { pk: '9100', username: 'fixture.reader' } }
  assert.deepEqual(
    await checked(reader, 'sessionid=9100%3Afixture%3Atoken; csrftoken=c'),
    { accountId: '9100', username: 'fixture.reader' },
  )
  const query = seen.find((s) => s.name === 'BarcelonaProfilePageDirectQuery')!
  assert.equal(query.headers.has('x-fb-friendly-name'), false)
  assert.equal(query.variables?.userID, '9100')
  assert.deepEqual(
    Object.fromEntries(
      ['av', '__user', '__a', '__comet_req', 'fb_dtsg', 'jazoest', 'lsd'].map(
        (name) => [name, query.form?.get(name)],
      ),
    ),
    {
      av: '9100',
      __user: '0',
      __a: '1',
      __comet_req: '29',
      fb_dtsg: 'fixture-dtsg',
      // '2' and the sum of the token's char codes.
      jazoest: '21254',
      lsd: 'fixture-lsd',
    },
  )
  await rejectsWith(
    checked(
      { '9100': { pk: '9200', username: 'someone.else' } },
      'sessionid=9100%3Afixture%3Atoken; csrftoken=c',
    ),
    status.UNAVAILABLE,
  )
  await rejectsWith(
    checked(reader, 'sessionid=opaque; csrftoken=c'),
    status.INVALID_ARGUMENT,
  )
  // A cookie whose login is gone: the home page signs in nobody.
  await assert.rejects(
    createThreadsPlatform(
      undefined,
      webFixture({ signedIn: false }),
    ).checkConnection(SESSION_PROVIDER, prepared, signal()),
    (error: ProviderError) => error.code === status.UNAUTHENTICATED,
  )
})

test('a query answer behind Meta’s script guard is read; a refusal says its codes', async () => {
  const profiles = { '9100': { pk: '9100', username: 'fixture.reader' } }
  const web = webFixture({ profiles })
  // Every query answered as some Meta endpoints answer: `for (;;);` first.
  const guarded: typeof fetch = async (input, init) => {
    const response = await web(input, init)
    if (new URL(String(input)).pathname !== '/graphql/query') return response
    return new Response(`for (;;);${await response.text()}`, {
      status: response.status,
      headers: response.headers,
    })
  }
  const check = (fetcher: typeof fetch) =>
    createThreadsPlatform(undefined, fetcher).checkConnection(
      SESSION_PROVIDER,
      { data: Buffer.from(JSON.stringify(credential)) },
      signal(),
    )
  assert.deepEqual(await check(guarded), {
    accountId: '9100',
    username: 'fixture.reader',
  })
  const refused = (answer: () => Response) =>
    check(webFixture({ profiles, answers: { '/graphql/query': answer } }))
  await rejectsWith(
    refused(() =>
      Response.json({
        errors: [{ code: 1675030, message: 'Query error', severity: 'x' }],
      }),
    ),
    status.UNAVAILABLE,
    (error) =>
      error.message === 'Threads 拒绝了查询（错误 1675030）' &&
      isDeepStrictEqual(error.details, { graphqlErrors: [1675030] }),
  )
  await rejectsWith(
    refused(
      () =>
        new Response('for (;;);{"error":1357001,"errorSummary":"x"}', {
          headers: { 'content-type': 'application/x-javascript' },
        }),
    ),
    status.UNAVAILABLE,
    (error) => error.message === 'Threads 拒绝了查询（错误 1357001）',
  )
  await rejectsWith(
    refused(
      () =>
        new Response('<!DOCTYPE html><html></html>', {
          headers: { 'content-type': 'text/html' },
        }),
    ),
    status.UNAVAILABLE,
    (error) => error.message === 'Threads 返回的数据无效（不是 JSON）',
  )
})

test('a profile answer for another account is refused', () => {
  assert.throws(
    () => profileResult(profile(), '9009', Visibility.VISIBILITY_PUBLIC),
    (error: ProviderError) => error.code === status.UNAVAILABLE,
  )
})

test('a count an account answer lacks stays unknown, never 0', () => {
  const metadata = (extra: Node) =>
    data(
      profileResult(profile(extra), '9001', Visibility.VISIBILITY_PUBLIC),
      'author',
    ).metadata
  const known = metadata({ follower_count: 7, following_count: 0 })
  assert.equal(known.followers, 7)
  // A count the platform does give as 0 is kept.
  assert.equal(known.following, 0)
  for (const absent of [undefined, null, '', -1]) {
    const unknown = metadata({
      follower_count: absent,
      following_count: absent,
    })
    assert.ok(!('followers' in unknown))
    assert.ok(!('following' in unknown))
  }
})
