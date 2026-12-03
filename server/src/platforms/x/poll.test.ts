import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import { Visibility, type FetchResponse } from '../protocol.ts'
import { Platforms } from '../registry.ts'
import { ignoredPaths, revisionDigest } from '#capture/finalize.ts'
import { validateGraph } from '#capture/graph.ts'
import { rawPoll } from './poll.ts'
import { normalize } from './provider.ts'
import { parseSessionResult } from './session.ts'
import { createXPlatform } from './index.ts'
import type { Payload } from '#capture/payload.ts'

const fixture = JSON.parse(
  readFileSync(new URL('testdata/post.json', import.meta.url), 'utf8'),
)

/** A poll card as X's GraphQL sends it: binding values as `[{ key, value }]`. */
function card(
  name: string,
  choices: [label: string, count?: string][],
  extra: Record<string, unknown> = {},
) {
  const values: Record<string, unknown> = {
    end_datetime_utc: { string_value: '2026-01-02T12:00:00Z', type: 'STRING' },
    duration_minutes: { string_value: '1440', type: 'STRING' },
    last_updated_datetime_utc: {
      string_value: '2026-01-01T20:00:00Z',
      type: 'STRING',
    },
    ...extra,
  }
  choices.forEach(([label, count], i) => {
    values[`choice${i + 1}_label`] = { string_value: label, type: 'STRING' }
    if (count !== undefined)
      values[`choice${i + 1}_count`] = { string_value: count, type: 'STRING' }
  })
  return {
    rest_id: 'card://1',
    legacy: {
      name,
      url: 'card://1',
      binding_values: Object.entries(values).map(([key, value]) => ({
        key,
        value,
      })),
    },
  }
}

const final = (value: boolean) => ({
  counts_are_final: { boolean_value: value, type: 'BOOLEAN' },
})

/** An account's raw post node, as TweetResultByRestId or UserTweets give it. */
function tweet(id: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    __typename: 'Tweet',
    rest_id: id,
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: '42',
          legacy: { screen_name: 'poller', name: 'Poller', protected: false },
        },
      },
    },
    legacy: {
      id_str: id,
      full_text: text,
      created_at: 'Thu Jan 01 00:00:00 +0000 2026',
      entities: { urls: [], hashtags: [], user_mentions: [] },
    },
    ...extra,
  }
}

const host = {
  t: (key: string) => key,
  twitterProxy: {
    fetch: async () => {
      throw new Error('Unexpected request')
    },
  },
  shouldTranscodeGif: () => false,
}

function postData(result: FetchResponse): Record<string, unknown> {
  const entity = result.graph!.entities.find((e) => e.key === 'post')!
  return JSON.parse(Buffer.from(entity.dataJson).toString())
}

test('two choices of the same label stay two, with their own votes', () => {
  const parsed = rawPoll(
    tweet('1', 'Which?', {
      card: card('poll2choice_text_only', [
        ['Same', '7'],
        ['Same', '3'],
      ]),
    }),
  )
  assert.deepEqual(parsed, {
    poll: {
      choices: [{ label: 'Same' }, { label: 'Same' }],
      ends_at: '2026-01-02T12:00:00.000Z',
    },
    counts: { poll_votes_1: 7, poll_votes_2: 3 },
    warnings: [],
  })
})

test('numeric labels keep the order X gives them', () => {
  const parsed = rawPoll(
    tweet('1', 'How many?', {
      card: card('poll4choice_text_only', [
        ['10', '1'],
        ['5', '2'],
        ['x', '3'],
        ['1', '4'],
      ]),
    }),
  )
  assert.deepEqual(
    parsed?.poll?.choices.map((c) => c.label),
    ['10', '5', 'x', '1'],
  )
  assert.deepEqual(parsed?.counts, {
    poll_votes_1: 1,
    poll_votes_2: 2,
    poll_votes_3: 3,
    poll_votes_4: 4,
  })
})

test("an account's open poll has live votes; an ended one says they are final", async () => {
  const open = await parseSessionResult(
    '100',
    tweet('100', 'Tea or coffee?', {
      card: card(
        'poll2choice_text_only',
        [
          ['Tea', '6'],
          ['Coffee', '0'],
        ],
        final(false),
      ),
    }),
    host,
  )
  assert.deepEqual(open.warnings, [])
  const data = postData(open)
  assert.deepEqual(data.poll, {
    choices: [{ label: 'Tea' }, { label: 'Coffee' }],
    ends_at: '2026-01-02T12:00:00.000Z',
  })
  assert.equal(data.poll_votes_1, 6)
  assert.equal(data.poll_votes_2, 0)
  assert.equal(data.poll_final, false)

  const ended = await parseSessionResult(
    '100',
    {
      __typename: 'TweetWithVisibilityResults',
      tweet: tweet('100', 'Tea or coffee?', {
        card: card(
          'poll2choice_text_only',
          [
            ['Tea', '9'],
            ['Tea', '4'],
          ],
          final(true),
        ),
      }),
    },
    host,
  )
  const after = postData(ended)
  // Atmosphere's own reading of the card would merge these two.
  assert.deepEqual(after.poll, {
    choices: [{ label: 'Tea' }, { label: 'Tea' }],
    ends_at: '2026-01-02T12:00:00.000Z',
  })
  assert.equal(after.poll_votes_1, 9)
  assert.equal(after.poll_votes_2, 4)
  assert.equal(after.poll_final, true)
})

test("FxTwitter's poll, open or ended, has votes but no word on finality", () => {
  for (const endsAt of ['2099-01-01T00:00:00Z', '2022-01-01T00:00:00Z']) {
    const post = structuredClone(fixture.status)
    post.poll = {
      ends_at: endsAt,
      time_left_en: 'Final results',
      total_votes: 100,
      choices: [
        { label: '选项 A', count: 25, percentage: 25 },
        { label: '选项 B', count: 75, percentage: 75 },
      ],
    }
    const data = postData(
      normalize(post, post.id, 'fxtwitter', Visibility.VISIBILITY_PUBLIC),
    )
    assert.deepEqual(data.poll, {
      choices: [{ label: '选项 A' }, { label: '选项 B' }],
      ends_at: new Date(endsAt).toISOString(),
    })
    assert.equal(data.poll_votes_1, 25)
    assert.equal(data.poll_votes_2, 75)
    assert.equal('poll_final' in data, false)
    // Totals and shares are worked out where they are shown.
    assert.equal('total_votes' in data, false)
  }
})

test("a quoted post's poll is that post's, not the quoting one's", async () => {
  const quoted = tweet('200', 'Left or right?', {
    card: card('poll2choice_text_only', [
      ['Left', '2'],
      ['Right', '5'],
    ]),
  })
  const quoting = await parseSessionResult(
    '201',
    tweet('201', 'Vote here', {
      quoted_status_result: { result: quoted },
    }),
    host,
  )
  assert.equal('poll' in postData(quoting), false)
  assert.equal('poll_votes_1' in postData(quoting), false)
  // The quoted post is captured on its own, with its poll.
  const own = postData(await parseSessionResult('200', quoted, host))
  assert.deepEqual(own.poll, {
    choices: [{ label: 'Left' }, { label: 'Right' }],
    ends_at: '2026-01-02T12:00:00.000Z',
  })
  assert.equal(own.poll_votes_2, 5)

  // FxTwitter nests the quoted post's poll under `quote`.
  const post = structuredClone(fixture.status)
  post.quote = {
    ...structuredClone(fixture.status),
    id: '900000000000000009',
    poll: {
      ends_at: '2026-01-02T12:00:00Z',
      choices: [
        { label: 'Left', count: 2 },
        { label: 'Right', count: 5 },
      ],
    },
  }
  const data = postData(
    normalize(post, post.id, 'fxtwitter', Visibility.VISIBILITY_PUBLIC),
  )
  assert.equal('poll' in data, false)
})

test('a poll alone is a post to keep', () => {
  const post = structuredClone(fixture.status)
  post.text = ''
  post.media = { all: [] }
  post.poll = {
    choices: [
      { label: 'A', count: 1 },
      { label: 'B', count: 2 },
    ],
  }
  const result = normalize(
    post,
    post.id,
    'fxtwitter',
    Visibility.VISIBILITY_PUBLIC,
  )
  assert.deepEqual(postData(result).poll, {
    choices: [{ label: 'A' }, { label: 'B' }],
  })
})

test('an image poll keeps its choices and votes and says its media is not kept', () => {
  const parsed = rawPoll(
    tweet('1', 'Which photo?', {
      card: card('poll2choice_image', [
        ['A', '1'],
        ['B', '2'],
      ]),
    }),
  )
  assert.equal(parsed?.poll?.choices.length, 2)
  assert.deepEqual(parsed?.warnings, ['不支持投票中的图片或视频。'])
})

test('a poll that cannot be read is a warning, not a poll', () => {
  const parsed = rawPoll(
    tweet('1', 'One?', {
      card: card('poll2choice_text_only', [['Only', '1']]),
    }),
  )
  assert.equal(parsed?.poll, undefined)
  assert.deepEqual(parsed?.warnings, ['投票数据无效。'])
  // Not a poll at all: a link card.
  assert.equal(
    rawPoll(tweet('1', 'Link', { card: card('summary', []) })),
    undefined,
  )
  assert.equal(rawPoll(tweet('1', 'Plain')), undefined)
})

test('votes and finality are counts; the choices and end time are content', () => {
  const platforms = new Platforms([createXPlatform()])
  const x = platforms.byId('x').description
  const provider = x.providers.find((p) => p.id === 'fxtwitter')!
  const digest = (poll: unknown) => {
    const post = structuredClone(fixture.status)
    post.poll = poll
    const response = normalize(
      post,
      post.id,
      'fxtwitter',
      Visibility.VISIBILITY_PUBLIC,
    )
    const { graph, metrics, metricPaths } = validateGraph(
      response,
      provider,
      x.entityTypes,
    )!
    const payload: Payload = {
      text: response.text,
      text_kind: response.textKind,
      warnings: [],
      adapter_version: response.adapterVersion,
      graph,
      metric_paths: metricPaths,
    }
    const context = new Set(
      graph.entities
        .filter((e) => e.context_only)
        .map((e) => `${e.type}/${e.external_id}`),
    )
    return {
      metrics: metrics[`x.post/${post.id}`],
      digest: revisionDigest(
        payload,
        [],
        context,
        ignoredPaths(platforms, 'x', metricPaths),
      ),
    }
  }
  const poll = (a: number, b: number, label = 'B', endsAt = '2026-01-02') => ({
    ends_at: `${endsAt}T12:00:00Z`,
    choices: [
      { label: 'A', count: a },
      { label, count: b },
    ],
  })
  const base = digest(poll(1, 2))
  assert.deepEqual(base.metrics, {
    '/replies': 1,
    '/reposts': 1,
    '/likes': 1,
    '/bookmarks': 1,
    '/quotes': 1,
    '/views': 1,
    '/poll_votes_1': 1,
    '/poll_votes_2': 2,
  })
  assert.equal(digest(poll(10, 20)).digest, base.digest)
  assert.notEqual(digest(poll(1, 2, 'C')).digest, base.digest)
  assert.notEqual(digest(poll(1, 2, 'B', '2026-01-03')).digest, base.digest)
})
