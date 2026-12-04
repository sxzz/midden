import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'vitest'
import { rateLimitedKey } from '../platform.ts'
import { FetchRequest, Visibility, type FetchResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { postResult, profileResult, type Node } from './entities.ts'
import { ANONYMOUS_BLOCKED, LOGIN_NEEDED, ProviderError } from './errors.ts'
import { resolveTarget } from './resolve.ts'
import {
  CaptureStrategy,
  PUBLIC_PROVIDER,
  SESSION_PROVIDER,
} from './strategy.ts'
import {
  accountFixture,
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
    providerId: PUBLIC_PROVIDER,
    accessScope: 'public',
    ...extra,
  })
}
const postURL = (id: string) =>
  `https://www.threads.com/@fixture.writer/post/${code(id)}`
const profileURL = 'https://www.threads.com/@fixture.writer'

const anonymous = (fixture: Parameters<typeof webFixture>[0], seen?: Seen[]) =>
  new CaptureStrategy(webFixture(fixture, seen), () => NOW)
const withAccount = (
  fixture: Parameters<typeof accountFixture>[0],
  seen?: Seen[],
) => new CaptureStrategy(accountFixture(fixture, seen), () => NOW)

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
const credentialRequired = (error: ProviderError) =>
  error.message === LOGIN_NEEDED &&
  error.metadata.get('credential-required')[0] === '1'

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
  const result = await anonymous(
    { posts: { [code(id)]: postPageHtml(target) } },
    seen,
  ).fetch(request(`https://www.threads.com/t/${code(id)}`), signal())
  assert.deepEqual(
    seen.map((s) => new URL(s.url).pathname),
    [`/t/${code(id)}`, `/@fixture.writer/post/${code(id)}`],
  )
  assert.equal(result.text, 'Hello @other.writer')
  assert.equal(result.providerId, PUBLIC_PROVIDER)
  assert.equal(result.visibility, Visibility.VISIBILITY_PUBLIC)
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
    { explicit: false, provider: PUBLIC_PROVIDER },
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
    { explicit: true, provider: PUBLIC_PROVIDER },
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
    { explicit: true, provider: PUBLIC_PROVIDER },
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
    { explicit: true, provider: PUBLIC_PROVIDER },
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
    { explicit: true, provider: PUBLIC_PROVIDER },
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
  const result = await anonymous({ posts: { [code(focus)]: page } }).fetch(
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

test('a deleted post is gone; a post hidden from visitors needs an account', async () => {
  const id = '3100000000000000120'
  const deleted = {
    posts: { [code(id)]: { location: '/?error=invalid_post' } },
  }
  await rejectsWith(
    anonymous(deleted).fetch(request(postURL(id)), signal()),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
  // With an account to ask, the account tells deleted from hidden.
  await rejectsWith(
    anonymous(deleted).fetch(
      request(postURL(id), { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
  const login = { posts: { [code(id)]: { location: '/login?next=%2Ft%2Fx' } } }
  await rejectsWith(
    anonymous(login).fetch(request(postURL(id)), signal()),
    status.FAILED_PRECONDITION,
    (error) =>
      error.message === LOGIN_NEEDED &&
      !error.metadata.get('credential-required').length,
  )
  await rejectsWith(
    anonymous(login).fetch(
      request(postURL(id), { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
  // A page without the post is one shown only to some.
  await rejectsWith(
    anonymous({ posts: { [code(id)]: '<html></html>' } }).fetch(
      request(postURL(id), { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
  // An offsite redirect is not followed.
  await rejectsWith(
    anonymous({
      posts: { [code(id)]: { location: 'https://evil.test/' } },
    }).fetch(request(postURL(id)), signal()),
    status.UNAVAILABLE,
  )
  // The post's own page saying it is unavailable.
  const unavailable = post(id, {
    text_post_app_info: { is_post_unavailable: true },
  })
  await rejectsWith(
    anonymous({ posts: { [code(id)]: postPageHtml(unavailable) } }).fetch(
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
  const strategy = anonymous(fixture, seen)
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
  assert.equal(prefetch.source, 'web')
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
  assert.equal(
    query.headers.get('cookie'),
    'csrftoken=fixture-csrf; mid=fixture-mid',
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
  const first = await anonymous(fixture).fetch(request(profileURL), signal())
  const listed = first.relatedTargets.find((t) => t.url === postURL(ids[1]!))!
  const seen: Seen[] = []
  const result = await anonymous({}, seen).fetch(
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
  const stale = new CaptureStrategy(webFixture({}), () => NOW + 2 * 3600_000)
  await assert.rejects(
    stale.fetch(
      request(listed.url, { automatic: true, prefetch: listed.prefetch }),
      signal(),
    ),
  )
})

test('stops at the date cutoff, keeping the cursor', async () => {
  const { fixture } = timelineFixture()
  const result = await anonymous(fixture).fetch(
    request(profileURL, { since: new Date(1780000200 * 1000).toISOString() }),
    signal(),
  )
  assert.equal(JSON.parse(result.nextPageCursor).cursor, 'cursor-2')
})

test('an unknown handle is not gone; a profile id that is no more is', async () => {
  await rejectsWith(
    anonymous({ handles: {} }).fetch(request(profileURL), signal()),
    status.NOT_FOUND,
    (error) => !error.metadata.get('source-state').length,
  )
  await rejectsWith(
    anonymous({ profiles: {} }).fetch(
      FetchRequest.fromPartial({ ...request(profileURL), externalId: '9001' }),
      signal(),
    ),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
})

test('a private profile is saved without posts, or read with the account', async () => {
  const fixture = {
    handles: { 'fixture.writer': { pk: '9001' } },
    profiles: { '9001': profile({ text_post_app_is_private: true }) },
  }
  const result = await anonymous(fixture).fetch(request(profileURL), signal())
  assert.equal(result.incomplete, true)
  assert.deepEqual(result.warnings, ['私密账号的动态需要登录读取。'])
  assert.equal(data(result, 'author').metadata.protected, true)
  await rejectsWith(
    anonymous(fixture).fetch(
      request(profileURL, { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
})

test('a rate limit passes to the account when there is one, else waits', async () => {
  const limited = { queryStatus: 429 }
  await rejectsWith(
    anonymous(limited).fetch(request(profileURL), signal()),
    status.RESOURCE_EXHAUSTED,
    (error) =>
      error.metadata.get(rateLimitedKey)[0] === '1' &&
      error.metadata.get('retry-after')[0] === '120',
  )
  await rejectsWith(
    anonymous(limited).fetch(
      request(profileURL, { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
  // A timeline limited midway keeps what it read, interrupted.
  const { fixture } = timelineFixture()
  const partial = await anonymous({
    ...fixture,
    timelines: { '': fixture.timelines[''] },
  }).fetch(request(profileURL), signal())
  assert.equal(partial.interrupted, true)
  assert.equal(partial.relatedTargets.filter((t) => t.listedAt).length, 3)
})

const blocked = (error: ProviderError) =>
  error.message === ANONYMOUS_BLOCKED &&
  error.metadata.get(rateLimitedKey)[0] === '1'

test('a visitor told to sign in reads with the account, else waits', async () => {
  const id = '3100000000000000101'
  const query = '/graphql/query'
  const cases = [
    { path: query, answer: () => requireLogin(), url: profileURL },
    // The same body counts whatever its status, and so does a bare 401.
    { path: query, answer: () => requireLogin(200), url: profileURL },
    { path: query, answer: () => requireLogin(400), url: profileURL },
    {
      path: query,
      answer: () => new Response('', { status: 401 }),
      url: profileURL,
    },
    {
      path: query,
      answer: () => Response.redirect('https://www.threads.com/login', 302),
      url: profileURL,
    },
    { path: '/', answer: () => requireLogin(), url: profileURL },
    { path: `/t/${code(id)}`, answer: () => requireLogin(), url: postURL(id) },
  ]
  for (const { path, answer, url } of cases) {
    const strategy = anonymous({ answers: { [path]: answer } })
    await rejectsWith(
      strategy.fetch(request(url), signal()),
      status.RESOURCE_EXHAUSTED,
      blocked,
    )
    await rejectsWith(
      strategy.fetch(request(url, { credentialDeferred: true }), signal()),
      status.FAILED_PRECONDITION,
      credentialRequired,
    )
  }

  // Lent the account, the same request reads through it.
  const platform = createThreadsPlatform(
    withAccount({
      users: {
        'fixture.writer': { status: 'ok', user: profile() },
      },
      timelines: { '': { status: 'ok', threads: [] } },
    }),
  )
  const result = await platform.fetch(
    accountRequest(profileURL, {
      credentialDeferred: true,
      credential: { data: Buffer.from(JSON.stringify(credential)) },
    }),
    signal(),
  )
  assert.equal(result.providerId, SESSION_PROVIDER)
  assert.equal(result.canonicalTarget!.externalId, '9001')
})

test('a blocked timeline: the account for a first page, a wait for a later one', async () => {
  const { fixture } = timelineFixture()
  const blockedAfterProfile = new CaptureStrategy(
    (input, init) =>
      String(init?.body).includes('ProfileThreadsTab')
        ? Promise.resolve(requireLogin())
        : webFixture(fixture)(input, init),
    () => NOW,
  )
  await rejectsWith(
    blockedAfterProfile.fetch(
      request(profileURL, { credentialDeferred: true }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    credentialRequired,
  )
  // The account could not go on from an anonymous cursor.
  const later = request(profileURL, {
    credentialDeferred: true,
    pageCursor: JSON.stringify({ user: '9001', mode: 'web', cursor: 'x' }),
  })
  later.externalId = '9001'
  await rejectsWith(
    blockedAfterProfile.fetch(later, signal()),
    status.RESOURCE_EXHAUSTED,
    blocked,
  )
})

test('a blocked profile page leaves a follower count of 0 unknown', async () => {
  const { fixture } = timelineFixture()
  const result = await anonymous({
    ...fixture,
    profiles: { '9001': profile({ follower_count: 0 }) },
    answers: { '/@fixture.writer': () => requireLogin() },
  }).fetch(request(profileURL, { pageSize: 3 }), signal())
  assert.equal(data(result, 'author').metadata.followers, undefined)
})

test('a cursor from the other reader or another account is refused', async () => {
  const { fixture } = timelineFixture()
  const cursor = (value: Node) =>
    FetchRequest.fromPartial({
      ...request(profileURL),
      externalId: '9001',
      pageCursor: JSON.stringify(value),
    })
  await rejectsWith(
    anonymous(fixture).fetch(
      cursor({ user: '9001', mode: 'session', cursor: 'x' }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
    (error) => error.message === LOGIN_NEEDED,
  )
  await rejectsWith(
    anonymous(fixture).fetch(
      cursor({ user: '9009', mode: 'web', cursor: 'x' }),
      signal(),
    ),
    status.FAILED_PRECONDITION,
  )
  await rejectsWith(
    anonymous(fixture).fetch(
      request(postURL('3100000000000000101'), { pageCursor: 'x' }),
      signal(),
    ),
    status.INVALID_ARGUMENT,
  )
})

// ------------------------------------------------------------- the account

function accountRequest(url: string, extra: Partial<FetchRequest> = {}) {
  return request(url, {
    providerId: SESSION_PROVIDER,
    connectionId: 'one',
    accessScope: 'connection:one',
    ...extra,
  })
}

test('with the account: a post, its thread above and the author’s continuation', async () => {
  const [a, focus, c, d] = [
    '3100000000000000150',
    '3100000000000000151',
    '3100000000000000152',
    '3100000000000000153',
  ]
  const seen: Seen[] = []
  const strategy = withAccount(
    {
      replies: {
        [focus]: {
          status: 'ok',
          containing_thread: {
            thread_items: [{ post: post(a) }, { post: post(focus) }],
          },
          reply_threads: [
            {
              thread_items: [{ post: post('3100000000000000154', {}, other) }],
            },
            { thread_items: [{ post: post(c) }, { post: post(d) }] },
          ],
        },
      },
    },
    seen,
  )
  const result = await strategy.fetch(
    accountRequest(postURL(focus)),
    signal(),
    credential,
  )
  assert.equal(result.providerId, SESSION_PROVIDER)
  assert.equal(result.visibility, Visibility.VISIBILITY_PRIVATE)
  assert.deepEqual(
    relations(result, 'thread').map(
      (r) => result.graph!.entities.find((e) => e.key === r.target)!.externalId,
    ),
    [a, c, d],
  )
  assert.equal(seen.length, 1)
  assert.equal(
    new URL(seen[0]!.url).pathname,
    `/api/v1/text_feed/${focus}/replies/`,
  )
  assert.match(
    seen[0]!.headers.get('cookie')!,
    /sessionid=9100%3Afixture%3Atoken/,
  )
  assert.equal(
    result.sourceResponses[0]!.visibility,
    Visibility.VISIBILITY_PRIVATE,
  )
  // Deleted, as the account sees it.
  await rejectsWith(
    withAccount({ replies: {} }).fetch(
      accountRequest(postURL(focus)),
      signal(),
      credential,
    ),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
})

test('with the account: a profile by handle and its timeline pages', async () => {
  const strategy = withAccount({
    users: {
      'fixture.writer': {
        status: 'ok',
        user: profile({ text_post_app_is_private: true }),
      },
    },
    timelines: {
      '': {
        status: 'ok',
        items: [{ thread_items: [{ post: post('3100000000000000160') }] }],
        paging_tokens: { downwards: 'down-2' },
      },
      'down-2': {
        status: 'ok',
        items: [{ thread_items: [{ post: post('3100000000000000161') }] }],
        has_more: false,
      },
    },
  })
  const first = await strategy.fetch(
    accountRequest(profileURL, { pageSize: 1 }),
    signal(),
    credential,
  )
  assert.equal(first.canonicalTarget!.externalId, '9001')
  assert.equal(first.relatedTargets.filter((t) => t.listedAt).length, 1)
  assert.deepEqual(JSON.parse(first.nextPageCursor), {
    user: '9001',
    mode: 'session',
    cursor: 'down-2',
  })
  const fixtureWithId = withAccount({
    users: { '9001': { status: 'ok', user: profile() } },
    timelines: {
      'down-2': {
        status: 'ok',
        items: [{ thread_items: [{ post: post('3100000000000000161') }] }],
        has_more: false,
      },
    },
  })
  const second = await fixtureWithId.fetch(
    FetchRequest.fromPartial({
      ...accountRequest(profileURL),
      externalId: '9001',
      pageCursor: first.nextPageCursor,
    }),
    signal(),
    credential,
  )
  assert.equal(second.nextPageCursor, '')
  // A web cursor means nothing to the account's walk.
  await rejectsWith(
    fixtureWithId.fetch(
      FetchRequest.fromPartial({
        ...accountRequest(profileURL),
        externalId: '9001',
        pageCursor: JSON.stringify({ user: '9001', mode: 'web', cursor: 'x' }),
      }),
      signal(),
      credential,
    ),
    status.FAILED_PRECONDITION,
  )
})

test('with the account: lost logins, checkpoints and limits', async () => {
  const run = (fixture: Parameters<typeof accountFixture>[0]) =>
    withAccount(fixture).fetch(accountRequest(profileURL), signal(), credential)
  await rejectsWith(run({ body: '<html>login</html>' }), status.UNAUTHENTICATED)
  await rejectsWith(
    run({
      body: JSON.stringify({ status: 'fail', message: 'login_required' }),
    }),
    status.UNAUTHENTICATED,
  )
  await rejectsWith(
    run({
      body: JSON.stringify({ status: 'fail', message: 'checkpoint_required' }),
    }),
    status.PERMISSION_DENIED,
  )
  await rejectsWith(
    run({
      body: JSON.stringify({
        status: 'fail',
        message: 'Please wait a few minutes',
      }),
    }),
    status.RESOURCE_EXHAUSTED,
    (error) => error.metadata.get(rateLimitedKey)[0] === '1',
  )
  await rejectsWith(
    run({ users: { 'fixture.writer': 429 } }),
    status.RESOURCE_EXHAUSTED,
  )
  await rejectsWith(
    run({ users: { 'fixture.writer': 401 } }),
    status.UNAUTHENTICATED,
  )
  // A numeric id the account cannot find is gone.
  await rejectsWith(
    withAccount({ users: {} }).fetch(
      FetchRequest.fromPartial({
        ...accountRequest(profileURL),
        externalId: '9001',
      }),
      signal(),
      credential,
    ),
    status.NOT_FOUND,
    (error) => error.metadata.get('source-state')[0] === 'deleted',
  )
})

// ------------------------------------------------------------ the platform

test('the platform reads through Instagram’s accounts and checks its sources', async () => {
  const id = '3100000000000000101'
  const page = postPageHtml(post(id))
  const platform = createThreadsPlatform(
    new CaptureStrategy(webFixture({ posts: { [code(id)]: page } }), () => NOW),
  )
  assert.equal(platform.accountsOf, 'instagram')
  assert.deepEqual(
    platform.description.providers.map((p) => [p.id, p.authentication]),
    [
      [PUBLIC_PROVIDER, 'none'],
      [SESSION_PROVIDER, 'session'],
    ],
  )
  const result = await platform.fetch(request(postURL(id)), signal())
  assert.equal(result.externalId, id)
  // A profile may be addressed by its id once known; a post by its own only.
  await assert.rejects(
    platform.fetch(
      FetchRequest.fromPartial({ ...request(postURL(id)), externalId: '1' }),
      signal(),
    ),
    (error: Error & { code?: status }) =>
      error.code === status.INVALID_ARGUMENT,
  )
  for (const extra of [
    { providerId: SESSION_PROVIDER },
    { providerId: PUBLIC_PROVIDER, connectionId: 'one' },
    {
      providerId: SESSION_PROVIDER,
      connectionId: 'one',
      accessScope: 'public',
    },
  ])
    await assert.rejects(
      platform.fetch(request(postURL(id), extra), signal()),
      (error: Error & { code?: status }) =>
        error.code === status.INVALID_ARGUMENT,
    )
  // Accounts are added as Instagram's.
  assert.throws(
    () => platform.prepareCredential(SESSION_PROVIDER, Buffer.from('x')),
    (error: ProviderError) => error.code === status.UNIMPLEMENTED,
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

test('a follower count of 0 from the query is checked against the profile page', async () => {
  const read = async (pages?: Record<string, Node>) => {
    const seen: Seen[] = []
    const result = await anonymous(
      {
        profiles: { '9001': profile({ follower_count: 0 }) },
        pages,
      },
      seen,
    ).fetch(
      request(profileURL, { externalId: '9001', automatic: true }),
      signal(),
    )
    return { metadata: data(result, 'author').metadata, seen }
  }
  const page = (follower_count?: number, pk = '9001') => ({
    'fixture.writer': { pk, follower_count },
  })
  assert.equal((await read(page(37))).metadata.followers, 37)
  assert.equal((await read(page(0))).metadata.followers, 0)
  // No page, a page without the count, or another account's: unknown.
  for (const pages of [undefined, page(), page(37, '9002')])
    assert.ok(!('followers' in (await read(pages)).metadata))
  // A count the query does give needs no page.
  const seen: Seen[] = []
  await anonymous({ profiles: { '9001': profile() } }, seen).fetch(
    request(profileURL, { externalId: '9001', automatic: true }),
    signal(),
  )
  assert.ok(seen.every((s) => !s.url.endsWith('/@fixture.writer')))
})
