import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'vitest'
import { Visibility } from '../protocol.ts'
import { status } from '../rpc.ts'
import {
  attachTimeline,
  fetchPublicProfile,
  normalizeProfile,
} from './profile.ts'
import { resolveTarget } from './resolve.ts'
const user = {
  type: 'profile',
  id: '12345678901234567890',
  name: 'Fixture',
  screen_name: 'fixture',
  protected: false,
  description: 'Bio',
  verification: { verified: true, type: 'organization', verified_at: null },
  followers: 42,
  about_account: { username_changes: { count: 2 } },
  new_upstream_field: { anything: true },
}

test('profile URLs resolve separately, refreshing on explicit submission', () => {
  // A handle names no profile until it is identified; it keeps its case.
  assert.deepEqual(resolveTarget('https://twitter.com/FiXtUrE?lang=en'), {
    url: 'https://x.com/FiXtUrE',
    platform: 'x',
    kind: 'profile',
    objectScope: '',
    externalId: '',
    refreshOnSubmit: true,
    collection: true,
    handle: 'FiXtUrE',
  })
  assert.equal(resolveTarget('https://x.com/i/user/123').externalId, '123')
  assert.equal(resolveTarget('https://x.com/fixture').refreshOnSubmit, true)
  for (const path of [
    '/home',
    '/i',
    '/settings',
    '/fixture/followers',
    '/fixture/status/no',
  ])
    assert.throws(() => resolveTarget(`https://x.com${path}`))
})

test('profile captures exact API responses and the entire first page, never follows cursor', async () => {
  const urls: string[] = []
  const profileBody = JSON.stringify({ code: 200, user })
  const timelineBody = JSON.stringify({
    code: 200,
    results: Array.from({ length: 27 }, (_, i) => ({
      type: 'status',
      id: String(i + 1),
    })),
    cursor: { bottom: 'next-page' },
  })
  const fetcher: typeof fetch = async (input) => {
    urls.push(String(input))
    return new Response(urls.length === 1 ? profileBody : timelineBody, {
      headers: { 'content-type': 'application/json' },
    })
  }
  const r = await fetchPublicProfile(
    user.id,
    true,
    new AbortController().signal,
    'https://provider.test/profile',
    fetcher,
  )
  assert.deepEqual(
    JSON.parse(Buffer.from(r.graph!.entities[0].dataJson).toString()).metadata
      .verification,
    // The badge's date is not given: unknown, so left out.
    { verified: true, type: 'organization' },
  )
  assert.equal(urls.length, 2)
  assert.equal(r.relatedTargets.length, 27)
  assert.equal(r.canonicalTarget?.externalId, user.id)
  assert.equal(r.graph!.entities[0].contextOnly, false)
  assert.equal(r.graph?.root, 'author')
  assert.equal(r.graph?.entities.length, 1)
  assert.equal(Buffer.from(r.sourceResponses[0].body).toString(), profileBody)
  assert.equal(Buffer.from(r.sourceResponses[1].body).toString(), timelineBody)
  assert.equal(new URL(urls[1]).searchParams.get('count'), '100')
  assert.ok(urls.every((url) => !new URL(url).searchParams.has('cursor')))
  // The public API does not say which post is pinned, so the profile says
  // nothing of it rather than that none is.
  assert.equal(
    JSON.parse(Buffer.from(r.graph!.entities[0].dataJson).toString()).metadata
      .pinned_posts,
    undefined,
  )
})

test('automatic profile captures skip timeline; timeline failure keeps full profile', async () => {
  let calls = 0
  const fetcher: typeof fetch = async () => {
    calls++
    return Response.json({ code: 200, user })
  }
  const r = await fetchPublicProfile(
    user.id,
    false,
    new AbortController().signal,
    'https://provider.test/profile',
    fetcher,
  )
  assert.equal(calls, 1)
  assert.equal(r.relatedTargets.length, 0)
  let attempt = 0
  const partial = await fetchPublicProfile(
    user.id,
    true,
    new AbortController().signal,
    'https://provider.test/profile',
    async () =>
      ++attempt === 1
        ? Response.json({ code: 200, user })
        : new Response('{}', { status: 503 }),
  )
  assert.equal(partial.incomplete, true)
  assert.equal(partial.interrupted, true)
  // The core reads why: a source down for now is read again later.
  assert.equal(
    (partial.interruption as Error).message,
    '来源平台暂时不可用，请稍后重试',
  )
  assert.equal(partial.graph?.entities[0].externalId, user.id)
})

test('profile visibility is conservative and account view fields stay out of public entity', () => {
  assert.equal(
    normalizeProfile({ ...user, protected: true }, user.id, 'fxtwitter')
      .visibility,
    Visibility.VISIBILITY_PUBLIC,
  )
  const r = normalizeProfile(
    { ...user, blocked_by: true, following: true },
    user.id,
    'x-session',
  )
  assert.equal(r.visibility, Visibility.VISIBILITY_PUBLIC)
  assert.ok(
    !Buffer.from(r.graph!.entities[0].dataJson)
      .toString()
      .includes('blocked_by'),
  )
  assert.equal(
    normalizeProfile({ ...user, protected: undefined }, user.id, 'x-session')
      .visibility,
    Visibility.VISIBILITY_PRIVATE,
  )
  assert.throws(() => normalizeProfile(user, '123', 'x-session'))
  attachTimeline(r, {
    code: 200,
    results: [
      { type: 'status', id: '42' },
      { type: 'status', id: '42' },
      { type: 'profile', id: '77' },
    ],
  })
  assert.equal(r.relatedTargets.length, 1)
})

test('public pagination sends opaque cursor and count 100 without credentials', async () => {
  const { fetchPublicTimeline } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  await fetchPublicTimeline(
    result,
    AbortSignal.timeout(1000),
    async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.searchParams.get('cursor'), 'next/+ =')
      assert.equal(url.searchParams.get('count'), '100')
      assert.equal(new Headers(init?.headers).has('cookie'), false)
      return Response.json({
        code: 200,
        results: Array.from({ length: 100 }, (_, i) => ({
          type: 'status',
          id: String(i + 1),
        })),
        cursor: { bottom: 'third' },
      })
    },
    'next/+ =',
    1000,
  )
  // A cursor from before names no timeline: it was the plain one's.
  assert.equal(result.nextPageCursor, 'plain:third')
  assert.equal(result.relatedTargets.length, 100)
  attachTimeline(result, {
    code: 200,
    results: [],
    cursor: { bottom: 'stale' },
  })
  assert.equal(result.nextPageCursor, '')
})

test('timeline collection keeps whole pages, deduplicates and resumes after the last page', async () => {
  const { collectTimeline } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  const cursors: string[] = []
  await collectTimeline(result, async (cursor) => {
    cursors.push(cursor)
    const page = cursors.length
    return {
      timeline: {
        code: 200,
        results: Array.from({ length: 18 }, (_, i) => ({
          type: 'status',
          id: i === 0 ? '1' : String(page * 100 + i),
        })),
        cursor: { bottom: `page-${page + 1}` },
      },
    }
  })
  assert.equal(cursors.length, 6)
  assert.equal(result.relatedTargets.length, 103)
  assert.equal(result.nextPageCursor, 'page-7')
})

test('timeline collection preserves progress when a later request fails', async () => {
  const { collectTimeline } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  await assert.rejects(
    collectTimeline(result, async (cursor) => {
      if (cursor) throw new Error('upstream unavailable')
      return {
        timeline: {
          code: 200,
          results: [{ type: 'status', id: '1' }],
          cursor: { bottom: 'retry-here' },
        },
      }
    }),
  )
  assert.equal(result.relatedTargets.length, 1)
  assert.equal(result.nextPageCursor, 'retry-here')
})

test('timeline collection stops at end or a cursor cycle without dropping posts', async () => {
  const { collectTimeline } = await import('./profile.ts')
  for (const bottom of ['', 'start']) {
    const result = normalizeProfile(user, user.id, 'fxtwitter')
    let calls = 0
    await collectTimeline(
      result,
      async () => {
        calls++
        return {
          timeline: {
            code: 200,
            results: [{ type: 'status', id: '1' }],
            cursor: { bottom },
          },
        }
      },
      'start',
    )
    assert.equal(calls, 1)
    assert.equal(result.relatedTargets.length, 1)
    assert.equal(result.nextPageCursor, '')
  }
})

test('banner cache identity uses the complete URL', () => {
  const profile = {
    ...user,
    banner_url: 'https://pbs.twimg.com/profile_banners/123/456?size=large',
  }
  const key = () =>
    normalizeProfile(profile, user.id, 'fxtwitter').resources.find(
      (r) => r.purpose === 'banner',
    )!.immutableKey
  const original = key()
  assert.equal(original, `x:banner:${profile.banner_url}`)
  assert.equal(key(), original)
  profile.banner_url += '&version=2'
  assert.notEqual(key(), original)
})

test('timeline retains repost relations across pages and still collects original posts', async () => {
  const { collectTimeline } = await import('./profile.ts')
  const profile = normalizeProfile(
    { ...user, description: 'with @Other' },
    user.id,
    'fxtwitter',
  )
  let calls = 0
  await collectTimeline(profile, async () => {
    calls++
    return {
      timeline: {
        code: 200,
        results: [
          {
            type: 'status',
            id: String(calls),
            text: 'original',
            reposted_by: user,
          },
        ],
        cursor: { bottom: calls === 1 ? 'next' : '' },
      },
    }
  })
  assert.equal(calls, 2)
  assert.deepEqual(
    profile.graph!.relations.filter((r) => r.type === 'reposted'),
    [
      { source: 'author', target: 'timeline_1', type: 'reposted' },
      { source: 'author', target: 'timeline_2', type: 'reposted' },
    ],
  )
  assert.ok(profile.graph!.relations.some((r) => r.type === 'mentions'))
  assert.ok(profile.relatedTargets.some((t) => t.url === 'https://x.com/Other'))
  for (const id of ['1', '2'])
    assert.ok(
      profile.relatedTargets.some(
        (t) => t.url === `https://x.com/x/status/${id}`,
      ),
    )
})

test("timeline targets carry each post's latest known change", () => {
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  attachTimeline(result, {
    code: 200,
    results: [
      { type: 'status', id: '1', created_at: '2026-01-01T00:00:00Z' },
      {
        type: 'status',
        id: '2',
        created_at: '2026-01-01T00:00:00Z',
        edited_at: '2026-01-01T00:30:00Z',
      },
      { type: 'status', id: '3' },
    ],
  })
  assert.deepEqual(
    result.relatedTargets.map((t) => t.updatedAt),
    ['2026-01-01T00:00:00.000Z', '2026-01-01T00:30:00.000Z', ''],
  )
})

test('profile failures name suspension and missing accounts without blocking retries', async () => {
  const profile = (status: number, body: unknown, id = user.id) =>
    fetchPublicProfile(
      id,
      true,
      new AbortController().signal,
      'https://provider.test/profile',
      async () => Response.json(body, { status }),
    )
  const failure = (message: string) => (e: any) =>
    e.message === message && e.code === status.FAILED_PRECONDITION
  // X's own reason, passed on: explicit, so it needs no second answer.
  await assert.rejects(
    profile(404, {
      code: 404,
      message: 'User is suspended',
      reason: 'suspended',
      id: user.id,
    }),
    (e: any) =>
      failure('账号已被封禁，解封后可重新抓取')(e) &&
      e.metadata.get('source-state')[0] === 'suspended' &&
      e.metadata.get('source-state-explicit')[0] === '1',
  )
  await assert.rejects(
    profile(200, {
      code: 404,
      message: 'User is suspended',
      reason: 'suspended',
    }),
    failure('账号已被封禁，解封后可重新抓取'),
  )
  // Asked by its id, an account not found is gone (once confirmed).
  await assert.rejects(
    profile(404, { code: 404, message: 'User not found' }),
    (e: any) =>
      failure('账号已不存在')(e) &&
      e.metadata.get('source-state')[0] === 'deleted' &&
      !e.metadata.get('source-state-explicit').length,
  )
  await assert.rejects(
    profile(410, { code: 410 }),
    failure('无法获取该账号资料'),
  )
})

test('timeline exposes publication, own media and sharing kind for capture selection', async () => {
  const { attachTimeline } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  attachTimeline(result, {
    code: 200,
    results: [
      {
        type: 'status',
        id: '900001',
        created_timestamp: 1790812800,
        media: { photos: [{ type: 'photo' }] },
      },
      {
        type: 'status',
        id: '900002',
        created_at: '2026-10-01T00:00:00Z',
        quote: { media: { all: [{ type: 'photo' }] } },
        media: { all: [] },
      },
      {
        type: 'status',
        id: '900003',
        reposted_by: user,
        media: { all: [{ type: 'video' }] },
      },
    ],
  })
  const posts = result.relatedTargets.filter((target) => target.postType)
  assert.deepEqual(
    posts.map((target) => target.postType),
    ['post', 'quote', 'repost'],
  )
  assert.deepEqual(
    posts.map((target) => target.mediaTypes),
    [['image'], [], ['video']],
  )
  assert.equal(posts[1]?.publishedAt, '2026-10-01T00:00:00.000Z')
})

test("timeline collection ends at a page without new posts, as past UserTweets' end", async () => {
  const { collectTimeline } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  let calls = 0
  await collectTimeline(result, async () => {
    calls++
    // The pinned post repeats on every page; later pages carry nothing else.
    const results = [{ type: 'status', id: '1' }]
    if (calls <= 2)
      for (let i = 1; i <= 20; i++)
        results.push({ type: 'status', id: String(calls * 100 + i) })
    return {
      timeline: { code: 200, results, cursor: { bottom: `page-${calls + 1}` } },
    }
  })
  assert.equal(calls, 3)
  assert.equal(result.relatedTargets.length, 41)
  assert.equal(result.nextPageCursor, '')
  assert.equal(result.incomplete, false)
})

test('timeline collection stops a source that never runs out of cursors', async () => {
  const { collectTimeline, maxTimelinePages } = await import('./profile.ts')
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  let calls = 0
  await collectTimeline(result, async () => {
    calls++
    return {
      timeline: {
        code: 200,
        results: [{ type: 'status', id: String(calls) }],
        cursor: { bottom: `page-${calls + 1}` },
      },
    }
  })
  assert.equal(calls, maxTimelinePages)
  assert.equal(result.incomplete, true)
  assert.equal(result.nextPageCursor, `page-${calls + 1}`)
})

test('public timeline collection stops past the date cutoff, keeping the cursor', async () => {
  const { collectTimeline } = await import('./profile.ts')
  const day = (d: number) => `2026-11-${String(d).padStart(2, '0')}T00:00:00Z`
  const pages = [
    // The first entry may be the pinned post, old or not; a repost carries
    // the original's time, not when it was reposted.
    [
      { id: '1', created_at: day(1) },
      { id: '20', created_at: day(20) },
      { id: '19', created_at: day(2), reposted_by: { id: '9' } },
    ],
    [
      { id: '1', created_at: day(1) },
      { id: '18', created_at: day(18) },
      { id: '9', created_at: day(9) },
    ],
    [{ id: '8', created_at: day(8) }],
  ]
  const result = normalizeProfile(user, user.id, 'fxtwitter')
  const cursors: string[] = []
  await collectTimeline(
    result,
    async (cursor) => {
      cursors.push(cursor)
      const page = Number(cursor || 0)
      return {
        timeline: {
          code: 200,
          results: pages[page]!.map((post) => ({ type: 'status', ...post })),
          cursor: { bottom: String(page + 1) },
        },
      }
    },
    '',
    100,
    day(15),
  )
  // The second page ends with a post older than the cutoff.
  assert.deepEqual(cursors, ['', '1'])
  assert.equal(result.nextPageCursor, '2')
  const repost = result.relatedTargets.find((t) => t.url.endsWith('/19'))!
  assert.equal(repost.listedAt, '')
  assert.equal(
    result.relatedTargets.find((t) => t.url.endsWith('/1'))!.pinned,
    true,
  )
})

// FxTwitter's plain timeline (UserTweets) has answered this for many
// requests since 2026-12-10 (FxEmbed/FxEmbed#2850); the one with replies
// can fail the same way.
const timelineDown = () =>
  Response.json(
    { code: 500, results: [], cursor: { top: null, bottom: null } },
    { status: 500 },
  )
const self = { id: user.id, screen_name: user.screen_name, name: user.name }
const other = { id: '98765', screen_name: 'someone', name: 'Someone' }
const post = (id: string, extra: Record<string, unknown> = {}) => ({
  type: 'status',
  id,
  text: `post ${id}`,
  created_at: `2026-10-${String(Number(id) % 28 || 1).padStart(2, '0')}T12:00:00.000Z`,
  author: self,
  replying_to: null,
  ...extra,
})
const replyTo = (author: typeof self, status: string) => ({
  replying_to: {
    screen_name: author.screen_name,
    status,
    url: `https://x.com/${author.screen_name}/status/${status}`,
    profile_url: `https://x.com/${author.screen_name}`,
  },
})
const page = (results: unknown[], bottom?: string) => () =>
  Response.json({
    code: 200,
    results,
    cursor: { top: 'top', bottom: bottom ?? null },
  })
/** Requests as `<replies|plain> <cursor>`, answered from `pages`. */
function timelineSource(pages: Record<string, () => Response>) {
  const requests: string[] = []
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input))
    const key =
      `${url.searchParams.get('with_replies') === '1' ? 'replies' : 'plain'} ${url.searchParams.get('cursor') ?? ''}`.trim()
    requests.push(key)
    const answer = pages[key]
    if (!answer) throw new Error(`unexpected request ${key}`)
    return answer()
  }
  return { requests, fetcher }
}
const statusIds = (result: { relatedTargets: { url: string }[] }) =>
  result.relatedTargets.map((t) => t.url.slice(t.url.indexOf('/status/') + 8))
async function readTimeline(
  fetcher: typeof fetch,
  cursor = '',
  size = 3,
  since = '',
  profile: Record<string, unknown> = {},
) {
  const { fetchPublicTimeline } = await import('./profile.ts')
  const result = normalizeProfile({ ...user, ...profile }, user.id, 'fxtwitter')
  await fetchPublicTimeline(
    result,
    AbortSignal.timeout(1000),
    fetcher,
    cursor,
    size,
    since,
  )
  return result
}

test("a public timeline is read with replies, leaving out others' posts shown with them", async () => {
  const { requests, fetcher } = timelineSource({
    replies: page(
      [
        post('11'),
        // A conversation shows the post replied to, by someone else.
        post('12', { author: other }),
        post('13', replyTo(other, '12')),
        // A reply to the account's own post continues a thread.
        post('14', replyTo(self, '11')),
      ],
      'r2',
    ),
    'replies r2': page(
      [post('21', { author: other }), post('22', { author: other })],
      'r3',
    ),
    'replies r3': page(
      [
        post('31', { author: other, reposted_by: self }),
        post('32', { quote: post('33', { author: other }) }),
      ],
      'r4',
    ),
  })
  const result = await readTimeline(fetcher, '', 5)
  // A page of only others' posts does not end the timeline, and counts
  // nothing toward the size.
  assert.deepEqual(requests, ['replies', 'replies r2', 'replies r3'])
  assert.deepEqual(statusIds(result), ['11', '13', '14', '31', '32'])
  assert.deepEqual(
    result.relatedTargets.map((t) => t.postType),
    ['post', 'post', 'post', 'repost', 'quote'],
  )
  assert.equal(result.interrupted, false)
  assert.deepEqual(result.warnings, [])

  // Its cursor is read on with replies again.
  const later = timelineSource({
    'replies r4': page([post('41', replyTo(other, '40'))], 'r5'),
  })
  const next = await readTimeline(later.fetcher, result.nextPageCursor, 1)
  assert.deepEqual(later.requests, ['replies r4'])
  assert.deepEqual(statusIds(next), ['41'])
})

test('a timeline with replies answering 500 is read plain instead, and stays plain', async () => {
  const { requests, fetcher } = timelineSource({
    replies: timelineDown,
    plain: page(
      [post('11'), post('12', { author: other, reposted_by: self })],
      'p2',
    ),
    'plain p2': page([post('21')], 'p3'),
  })
  const result = await readTimeline(fetcher, '', 3)
  assert.deepEqual(requests, ['replies', 'plain', 'plain p2'])
  assert.deepEqual(statusIds(result), ['11', '12', '21'])
  assert.equal(result.interrupted, false)
  assert.deepEqual(result.warnings, [])
  const later = timelineSource({ 'plain p3': page([post('31')], 'p4') })
  await readTimeline(later.fetcher, result.nextPageCursor, 1)
  assert.deepEqual(later.requests, ['plain p3'])
})

test('a timeline with replies failing after its first page is read plain from the top', async () => {
  const { requests, fetcher } = timelineSource({
    replies: page([post('11'), post('12', replyTo(other, '10'))], 'r2'),
    'replies r2': timelineDown,
    plain: page([post('11'), post('13')], 'p2'),
  })
  const result = await readTimeline(fetcher, '', 3)
  assert.deepEqual(requests, ['replies', 'replies r2', 'plain'])
  assert.deepEqual(statusIds(result), ['11', '12', '13'])
  assert.equal(result.interrupted, false)
})

test("cursors are read on in their own timeline only, and other failures don't switch", async () => {
  for (const [cursor, key, answer] of [
    // A cursor from before carries no mode: it was the plain timeline's.
    ['p2', 'plain p2', page([post('21')])],
    // Resumed with replies, it cannot go plain: the cursors differ.
    ['replies:r2', 'replies r2', timelineDown],
    ['', 'replies', () => new Response('unavailable', { status: 503 })],
    [
      '',
      'replies',
      () => Response.json({ code: 404, results: [] }, { status: 404 }),
    ],
  ] as const) {
    const { requests, fetcher } = timelineSource({ [key]: answer })
    const result = await readTimeline(fetcher, cursor, 1)
    assert.deepEqual(requests, [key])
    assert.equal(result.interrupted, key !== 'plain p2')
  }
})

test('both timelines failing interrupts the read as before', async () => {
  const { requests, fetcher } = timelineSource({
    replies: timelineDown,
    plain: timelineDown,
  })
  const result = await readTimeline(fetcher)
  assert.deepEqual(requests, ['replies', 'plain'])
  assert.equal(result.interrupted, true)
  assert.equal(result.interruption?.message, '来源平台暂时不可用，请稍后重试')
})

test('the timeline with replies running out is its end only for a read of the latest posts', async () => {
  // FxTwitter's timeline with replies ends well before the plain one for
  // some accounts: an empty page repeating the cursor.
  const source = () =>
    timelineSource({
      replies: page([post('20'), post('15')], 'r2'),
      // The last page: it repeats its own cursor.
      'replies r2': page([post('7'), post('5')], 'r2'),
      'replies r9': page([post('9'), post('8')], 'r10'),
      'replies r10': page([], 'r10'),
      plain: timelineDown,
    })
  for (const [label, cursor, since, interrupted] of [
    ['latest posts', '', '', false],
    ['since a date it reached', '', '2026-10-10T00:00:00.000Z', false],
    ['since a date it did not reach', '', '2026-10-01T00:00:00.000Z', true],
    ['older posts', 'replies:r9', '', true],
  ] as const) {
    const { fetcher } = source()
    const result = await readTimeline(fetcher, cursor, 5, since)
    assert.equal(result.nextPageCursor, '', label)
    assert.equal(result.interrupted, interrupted, label)
    // Not a failure that passes: the job keeps what it read.
    if (interrupted)
      assert.equal(
        (result.interruption as any).code,
        status.FAILED_PRECONDITION,
      )
  }
})

test('the timeline with replies running out is its end when it read every post the profile counts', async () => {
  const source = () =>
    timelineSource({
      replies: page(
        [
          post('20'),
          post('17', { author: other }),
          post('15', replyTo(other, '17')),
        ],
        'r2',
      ),
      'replies r2': page(
        [post('7', { author: other, reposted_by: self }), post('5')],
        'r2',
      ),
      'replies r9': page([post('9'), post('8')], 'r10'),
      'replies r10': page([], 'r10'),
    })
  const since = '2026-10-01T00:00:00.000Z'
  // The profile counts the account's posts, replies and reposts: the four
  // members here, not the post by someone else listed with them.
  for (const [label, cursor, statuses, interrupted] of [
    ['a small account, every post read', '', 4, false],
    ['a count a little off', '', 7, false],
    ['posts left to read', '', 8, true],
    ['older posts, the rest read', 'replies:r9', 2, false],
    ['older posts, more left', 'replies:r9', 40, true],
  ] as const) {
    const { fetcher } = source()
    const result = await readTimeline(fetcher, cursor, 10, since, { statuses })
    assert.equal(result.nextPageCursor, '', label)
    assert.equal(result.interrupted, interrupted, label)
    assert.equal(result.warnings.length, interrupted ? 1 : 0, label)
  }
})
