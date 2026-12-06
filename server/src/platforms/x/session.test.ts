import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'vitest'
import { status } from '../rpc.ts'
import { traceUpstream } from '../upstream.ts'
import { recordingLogger } from '#testing/logs.ts'
import { unavailableMedia } from './availability.ts'
import {
  accountTransport,
  checkSession,
  parseSessionResult,
  unavailableState,
} from './session.ts'
import type { SourceResponse } from '../protocol.ts'

const credential = { authToken: 'a'.repeat(40), csrfToken: 'b'.repeat(64) }
const viewer = (id = '900000000000000002') => ({
  data: {
    viewer: {
      is_tfe_restricted_session: false,
      user_results: {
        result: {
          __typename: 'User',
          rest_id: id,
          core: { screen_name: 'fixture' },
        },
      },
    },
  },
})

test('Viewer verifies the session owner directly, preserving large string IDs', async () => {
  let calls = 0
  const result = await checkSession(
    credential,
    AbortSignal.timeout(1000),
    async (input, init) => {
      calls++
      const url = new URL(String(input))
      assert.equal(url.origin, 'https://api.x.com')
      assert.ok(url.pathname.endsWith('/Viewer'))
      const h = new Headers(init?.headers)
      assert.equal(
        h.get('cookie'),
        `auth_token=${credential.authToken}; ct0=${credential.csrfToken}`,
      )
      assert.equal(h.get('x-client-transaction-id'), null)
      assert.equal(init?.redirect, 'error')
      return Response.json(viewer())
    },
  )
  assert.deepEqual(result, {
    accountId: '900000000000000002',
    username: 'fixture',
  })
  assert.equal(calls, 1)
})

test('post GraphQL never needs the homepage or an inherited transaction ID', async () => {
  const calls: string[] = []
  const transport = accountTransport(credential, AbortSignal.timeout(1000), {
    target: 'post',
    fetcher: async (input, init) => {
      calls.push(String(input))
      assert.equal(
        new Headers(init?.headers).get('x-client-transaction-id'),
        null,
      )
      return Response.json({
        data: { tweetResult: { result: { __typename: 'Tweet' } } },
      })
    },
  })!
  await transport.fetch(
    'https://api.x.com/graphql/fixture/TweetResultByRestId',
    { headers: { 'x-client-transaction-id': 'stale' } },
  )
  assert.deepEqual(calls, [
    'https://api.x.com/graphql/fixture/TweetResultByRestId',
  ])
})

test('required signing does not silently proceed after a homepage challenge', async () => {
  const calls: string[] = []
  const transport = accountTransport(credential, AbortSignal.timeout(1000), {
    target: 'api',
    fetcher: async (input) => {
      calls.push(String(input))
      return new Response('challenge', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      })
    },
  })!
  await assert.rejects(
    () => transport.fetch('https://api.x.com/graphql/fixture/SearchTimeline'),
    (e: any) =>
      e.code === status.UNAVAILABLE && e.message.includes('浏览器验证'),
  )
  assert.deepEqual(calls, ['https://x.com/home'])
})

test('verification rejects errors and missing identity without fallback', async () => {
  const restricted = viewer()
  restricted.data.viewer.is_tfe_restricted_session = true
  for (const [response, code] of [
    [
      Response.json({ errors: [{ code: 32 }, { code: 215 }] }),
      status.UNAUTHENTICATED,
    ],
    [new Response('', { status: 401 }), status.UNAUTHENTICATED],
    [
      new Response('challenge', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      }),
      status.UNAVAILABLE,
    ],
    [
      new Response('', { status: 429, headers: { 'retry-after': '10' } }),
      status.UNAVAILABLE,
    ],
    [new Response('', { status: 404 }), status.FAILED_PRECONDITION],
    [Response.json(restricted), status.PERMISSION_DENIED],
    [
      Response.json({ data: { tweetResult: { result: { rest_id: '123' } } } }),
      status.FAILED_PRECONDITION,
    ],
    [Response.json(viewer('not-an-id')), status.FAILED_PRECONDITION],
    [new Response('bad json'), status.UNAVAILABLE],
  ] as const) {
    let calls = 0
    await assert.rejects(
      () =>
        checkSession(credential, AbortSignal.timeout(1000), async () => {
          calls++
          return response
        }),
      (e: any) => e.code === code,
    )
    assert.equal(calls, 1)
  }
})

test('parallel Viewer requests keep account credentials and results separate', async () => {
  const fetcher: typeof fetch = async (_url, init) =>
    Response.json(
      viewer(
        new Headers(init?.headers).get('cookie')!.includes(credential.authToken)
          ? '123'
          : '456',
      ),
    )
  const results = await Promise.all([
    checkSession(credential, AbortSignal.timeout(1000), fetcher),
    checkSession(
      { ...credential, authToken: 'c'.repeat(40) },
      AbortSignal.timeout(1000),
      fetcher,
    ),
  ])
  assert.deepEqual(
    results.map((r) => r.accountId),
    ['123', '456'],
  )
})

const tweet = (id: string, author: string, protectedFlag = false): any => ({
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
const quoting = (quoted: any) => {
  const raw = tweet('900123', '42')
  raw.legacy.quoted_status_id_str = '900124'
  raw.quoted_status_result = { result: quoted }
  return raw
}
test('session Fetch lists no restricted embedded posts: their content is not kept', async () => {
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  for (const quoted of [tweet('900124', '43'), tweet('900124', '43', true)]) {
    const result = await parseSessionResult('900123', quoting(quoted), host)
    assert.deepEqual(result.restrictedTargets, [])
    const reference = result.graph!.entities.find(
      (e) => e.externalId === '900124',
    )!
    assert.deepEqual(JSON.parse(Buffer.from(reference.dataJson).toString()), {
      text: '',
    })
  }
})

test("session Fetch reads the author's badge from legacy, and says nothing when X does not", async () => {
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  const verification = async (raw: any) => {
    const result = await parseSessionResult(raw.rest_id, raw, host)
    const author = result.graph!.entities.find((e) => e.key === 'author')!
    return JSON.parse(Buffer.from(author.dataJson).toString()).metadata
      .verification
  }
  const business = tweet('900130', '42')
  Object.assign(business.core.user_results.result, {
    is_blue_verified: true,
    verification_info: { verified_since_msec: '1700000000000' },
  })
  business.core.user_results.result.legacy.verified_type = 'Business'
  assert.deepEqual(await verification(business), {
    verified: true,
    verified_at: '2023-11-14T22:13:20.000Z',
    type: 'organization',
  })
  // Atmosphere would write `verified: false` here.
  assert.equal(await verification(tweet('900131', '43')), undefined)
  const unverified = tweet('900132', '44')
  unverified.core.user_results.result.is_blue_verified = false
  assert.deepEqual(await verification(unverified), {
    verified: false,
    verified_at: null,
    type: null,
  })
})

/** A post's media as X lists it, `availability` its `ext_media_availability`. */
const media = (id: string, type: 'photo' | 'video', availability?: object) => ({
  id_str: id,
  media_key: `3_${id}`,
  type,
  display_url: 'pic.example.test/fixture',
  expanded_url: 'https://example.test/fixture/photo/1',
  url: 'https://t.example.test/fixture',
  indices: [0, 0],
  media_url_https: `https://media.test/${id}.jpg`,
  original_info: { width: 800, height: 600 },
  ...(type === 'video'
    ? {
        video_info: {
          variants: [
            {
              bitrate: 832000,
              content_type: 'video/mp4',
              url: `https://media.test/${id}/vid/avc1/640x360/v.mp4`,
            },
          ],
        },
      }
    : {}),
  ...(availability ? { ext_media_availability: availability } : {}),
})
test('session Fetch keeps media X marks unavailable as entries marked so, with the reason', async () => {
  const host = {
    t: (key: string) => key,
    twitterProxy: {
      fetch: async () => {
        throw new Error('Unexpected extra request')
      },
    },
  }
  const raw = tweet('900123', '42')
  raw.legacy.extended_entities.media = [
    media('101', 'photo', { status: 'Available' }),
    media('102', 'photo', { status: 'Unavailable', reason: 'Deleted' }),
    media('103', 'photo'),
    media('104', 'video', { status: 'Unavailable', reason: 'Copyright' }),
    media('105', 'video'),
  ]
  // As X lists a deleted video: no renditions left to name.
  raw.legacy.extended_entities.media[3].video_info.variants = []
  const result = await parseSessionResult('900123', raw, host)
  assert.deepEqual(
    result.resources.map((r) => [r.immutableKey, r.unavailable]),
    [
      ['x:media:image:101', undefined],
      ['x:media:image:102', { reason: 'Deleted' }],
      ['x:media:image:103', undefined],
      ['x:media:video:104', { reason: 'Copyright' }],
      ['x:media:video:105', undefined],
    ],
  )
  // Not a media item it failed to read, and no marker for what X hides.
  assert.equal(result.incomplete, false)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.summary, 'User 42：post 900123[图片][图片][视频]')
})

test("a reposted tweet's unavailable media is marked on the repost too", () => {
  const inner = tweet('900124', '43')
  inner.legacy.extended_entities.media = [
    media('201', 'photo', { status: 'Unavailable' }),
  ]
  const outer = tweet('900125', '42')
  outer.legacy.retweeted_status_result = {
    result: { __typename: 'TweetWithVisibilityResults', tweet: inner },
  }
  assert.deepEqual([...unavailableMedia(outer)], [['201', '']])
})

test("the account's tombstones and unavailable reasons say why a post is gone", () => {
  const tombstone = (text: string) => ({
    __typename: 'TweetTombstone',
    tombstone: { text: { text, entities: [] } },
  })
  assert.equal(
    unavailableState(tombstone('This Post was deleted by the Post author.')),
    'deleted',
  )
  assert.equal(
    unavailableState(tombstone('This Post is from a suspended account.')),
    'suspended',
  )
  assert.equal(
    unavailableState({ __typename: 'TweetUnavailable', reason: 'Suspended' }),
    'suspended',
  )
  // A protected author's post is only unreadable, which is no state.
  assert.equal(
    unavailableState({ __typename: 'TweetUnavailable', reason: 'Protected' }),
    undefined,
  )
  assert.equal(
    unavailableState(
      tombstone('This Post is from an account that limits who can view.'),
    ),
    undefined,
  )
})

test('past the raw archive budget a response is still read, only not kept', async () => {
  // About 1.5 MB each: the third goes past the 4 MiB the call keeps.
  const big = { data: { text: 'x'.repeat(1_500_000) } }
  const responses: SourceResponse[] = []
  const transport = accountTransport(credential, AbortSignal.timeout(5000), {
    target: 'post',
    fetcher: async () => Response.json(big),
    responses,
  })!
  const { logger, entries } = recordingLogger()
  const read = await traceUpstream(
    { logger, classify: () => undefined },
    async () => {
      const answers: { data: { text: string } }[] = []
      for (let i = 0; i < 3; i++) {
        const response = await transport.fetch(
          'https://api.x.com/graphql/fixture/TweetResultByRestId',
        )
        answers.push((await response.json()) as { data: { text: string } })
      }
      return answers
    },
  )
  assert.equal(read.length, 3)
  assert.ok(read.every((answer) => answer.data.text.length === 1_500_000))
  assert.equal(responses.length, 2)
  const logged = entries.find(
    (e) => e.msg === 'raw responses past the archive budget were not kept',
  )
  assert.equal(logged?.sourcesLeftOut, 1)
})
