import { Buffer } from 'node:buffer'
import { describe, expect, test } from 'vitest'
import { rateLimitedKey, type Platform } from '../platform.ts'
import { FetchRequest, type FetchResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { resolveTarget } from './resolve.ts'
import {
  answer,
  BANNER,
  BV,
  card,
  CDN_URL,
  COVER,
  detail,
  FACE,
  fixture,
  FRAME,
  MID,
  ok,
  page,
  type Route,
  type Seen,
} from './test-fixtures.ts'
import { createBilibiliPlatform, PUBLIC_PROVIDER, SAVING_OFF } from './index.ts'

const signal = () => new AbortController().signal
const DETAIL = 'x/web-interface/wbi/view/detail'
const VIDEO = `https://www.bilibili.com/video/${BV}`

function platform(routes: Route[], seen: Seen[] = []): Platform {
  return createBilibiliPlatform({
    fetcher: fixture(routes, seen),
    gap: 0,
    now: () => 1_780_000_000_000,
  })
}

function request(url: string, extra: Partial<FetchRequest> = {}) {
  return FetchRequest.fromPartial({
    ...resolveTarget(url),
    providerId: PUBLIC_PROVIDER,
    accessScope: 'public',
    ...extra,
  })
}

const data = (result: FetchResponse, key: string) =>
  JSON.parse(
    Buffer.from(
      result.graph!.entities.find((e) => e.key === key)!.dataJson,
    ).toString(),
  )

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(error).toBeDefined()
  return error as { code: status; message: string; metadata: any }
}

describe('a part of a video', () => {
  test('is the part, its video, its uploader and the whole list of parts', async () => {
    const seen: Seen[] = []
    const p = platform([answer(DETAIL, ok(detail()))], seen)
    const result = await p.fetch(request(VIDEO), signal())

    expect(result).toMatchObject({
      externalId: BV,
      // The capture checks the answer is of the identity it asked for.
      providerId: PUBLIC_PROVIDER,
      text: '一次完整的潮汐\n\n在海边待了一整天。',
      textKind: 'post_text',
      authorName: '潮汐观测站',
      summary: '潮汐观测站：一次完整的潮汐',
      publishedAt: new Date(1_780_000_000_000).toISOString(),
      canonicalTarget: { url: VIDEO, externalId: BV, kind: 'post' },
    })
    expect(data(result, 'post')).toEqual({
      bvid: BV,
      aid: '2222222222222222',
      part: 1,
      cid: '900001',
      title: '一次完整的潮汐',
      description: '在海边待了一整天。',
      published_at: new Date(1_780_000_000_000).toISOString(),
      duration: 60,
      category: { id: 201, name: '科学科普' },
      copyright: 'original',
      tags: [
        { id: '11', name: '海洋' },
        { id: '12', name: '自然' },
      ],
      pages: [{ part: 1, cid: '900001', title: '退潮', duration: 60 }],
      season: { id: '5000001', name: '海边日记' },
      mentions: [{ mid: '4200002', name: '海风' }],
      views: 10_000,
      danmaku: 120,
      likes: 980,
      coins: 210,
      favorites: 300,
      shares: 18,
      replies: 45,
    })
    // The video is named by an address of ours; the cover is its still.
    expect(result.resources[0]).toMatchObject({
      url: `${VIDEO}/?p=1&cid=900001`,
      kind: 'video',
      immutableKey: 'bilibili:video:900001',
      width: 1920,
      height: 1080,
      thumbnailUrl: `${COVER.replace('http:', 'https:')}@672w_378h_1c.jpg`,
    })
    // The uploader, from the card the answer has, is context, captured
    // on its own with that card.
    expect(data(result, 'author')).toEqual({
      name: '潮汐观测站',
      avatar_url: FACE,
      metadata: {
        description: '记录每一次涨落',
        followers: 1234,
        following: 56,
        videos: 78,
        likes: 9012,
        official: { type: 0, title: '科普视频创作者' },
      },
    })
    expect(result.graph!.relations).toEqual([
      { source: 'post', target: 'author', type: 'authored_by' },
    ])
    expect(result.resources[1]).toMatchObject({
      url: FACE,
      purpose: 'avatar',
      thumbnailUrl: `${FACE}@200w_200h_1c.webp`,
    })
    const [author] = result.relatedTargets
    expect(author).toMatchObject({
      url: `https://space.bilibili.com/${MID}`,
      refreshAfterSeconds: 60,
    })
    expect(JSON.parse(author!.prefetch.toString())).toEqual(card())
    expect(result.sourceResponses).toHaveLength(1)

    // As a visitor: an identity first, then the keys, then the signed
    // request with that identity.
    expect(seen.map((s) => s.url.pathname)).toEqual([
      '/x/frontend/finger/spi',
      '/x/web-interface/nav',
      `/${DETAIL}`,
    ])
    const asked = seen[2]!
    expect(asked.url.searchParams.get('bvid')).toBe(BV)
    expect(asked.url.searchParams.get('wts')).toBe('1780000000')
    expect(asked.url.searchParams.get('w_rid')).toMatch(/^[\da-f]{32}$/)
    expect(asked.headers.get('cookie')).toMatch(
      /^buvid3=FIXTURE-1infoc; buvid4=/,
    )
    expect(asked.headers.get('referer')).toBe('https://www.bilibili.com/')
  })

  test('a later part has its own id, title and still; one the video lacks is gone', async () => {
    const pages = [page(1), page(2), page(3)]
    const p = platform([answer(DETAIL, ok(detail({ pages })))])
    const result = await p.fetch(request(`${VIDEO}?p=2`), signal())
    expect(result.externalId).toBe(`${BV}_p2`)
    expect(result.text).toBe('一次完整的潮汐\nP2 涨潮 2\n\n在海边待了一整天。')
    expect(data(result, 'post')).toMatchObject({
      part: 2,
      cid: '900002',
      part_title: '涨潮 2',
      duration: 120,
      pages: pages.map((p) => ({
        part: p.page,
        cid: String(p.cid),
        title: p.part,
        duration: p.duration,
      })),
    })
    expect(result.resources[0]).toMatchObject({
      url: `${VIDEO}/?p=2&cid=900002`,
      immutableKey: 'bilibili:video:900002',
      altText: '涨潮 2',
      thumbnailUrl: `${FRAME.replace('http:', 'https:')}@672w_378h_1c.jpg`,
    })
    expect(result.canonicalTarget).toMatchObject({ url: `${VIDEO}?p=2` })

    const error = await failure(p.fetch(request(`${VIDEO}?p=4`), signal()))
    expect(error).toMatchObject({
      code: status.NOT_FOUND,
      message: '视频没有第 4 P',
    })
  })

  test('a turned video has its sides swapped', async () => {
    const pages = [
      page(1, { dimension: { width: 1920, height: 1080, rotate: 1 } }),
    ]
    const p = platform([answer(DETAIL, ok(detail({ pages })))])
    const result = await p.fetch(request(VIDEO), signal())
    expect(result.resources[0]).toMatchObject({ width: 1080, height: 1920 })
  })

  test('series and films are not videos of ours', async () => {
    const p = platform([
      answer(
        DETAIL,
        ok(
          detail({ redirect_url: 'https://www.bilibili.com/bangumi/play/ep1' }),
        ),
      ),
    ])
    const error = await failure(p.fetch(request(VIDEO), signal()))
    expect(error).toMatchObject({ code: status.FAILED_PRECONDITION })
  })
})

describe('an account', () => {
  test('captured from the card its video came with, asking nothing', async () => {
    const seen: Seen[] = []
    const p = platform([], seen)
    const result = await p.fetch(
      request(`https://space.bilibili.com/${MID}`, {
        automatic: true,
        prefetch: Buffer.from(JSON.stringify(card())),
      }),
      signal(),
    )
    expect(seen).toEqual([])
    expect(result).toMatchObject({
      externalId: MID,
      providerId: PUBLIC_PROVIDER,
      textKind: 'profile',
      text: '记录每一次涨落',
      authorName: '潮汐观测站',
      canonicalTarget: { url: `https://space.bilibili.com/${MID}` },
    })
    expect(result.graph!.entities[0]).toMatchObject({
      key: 'author',
      type: 'bilibili.profile',
      externalId: MID,
      contextOnly: false,
    })
    expect(result.resources.map((r) => r.purpose)).toEqual(['avatar', 'banner'])
    expect(result.resources[1]!.url).toBe(BANNER.replace('http:', 'https:'))
  })

  test('else asked for its card; one that is no more is gone', async () => {
    const seen: Seen[] = []
    const p = platform(
      [
        answer('x/web-interface/card', ok(card()), {
          code: -404,
          message: '啥都木有',
        }),
      ],
      seen,
    )
    const url = `https://space.bilibili.com/${MID}`
    const result = await p.fetch(request(url), signal())
    expect(data(result, 'author').name).toBe('潮汐观测站')
    expect(seen.at(-1)!.url.searchParams.get('mid')).toBe(MID)
    expect(result.sourceResponses).toHaveLength(1)

    const error = await failure(p.fetch(request(url), signal()))
    expect(error).toMatchObject({ code: status.NOT_FOUND })
    expect(error.metadata.get('source-state')).toEqual(['deleted'])
  })
})

describe('what Bilibili refuses', () => {
  test('a video removed or hidden says so', async () => {
    const p = platform([
      answer(
        DETAIL,
        { code: -404, message: '啥都木有' },
        { code: 62_012, message: '仅UP主自己可见' },
        { code: -10_403, message: '地区限制' },
      ),
    ])
    const gone = await failure(p.fetch(request(VIDEO), signal()))
    expect(gone).toMatchObject({ code: status.NOT_FOUND })
    expect(gone.metadata.get('source-state')).toEqual(['deleted'])
    expect(await failure(p.fetch(request(VIDEO), signal()))).toMatchObject({
      code: status.PERMISSION_DENIED,
      message: '视频仅 UP 主自己可见',
    })
    expect(await failure(p.fetch(request(VIDEO), signal()))).toMatchObject({
      code: status.PERMISSION_DENIED,
      message: '该视频在当前地区不可观看',
    })
  })

  test('risk control is asked again once with a new identity and keys', async () => {
    const seen: Seen[] = []
    const p = platform(
      [answer(DETAIL, { code: -352, message: '风控校验失败' }, ok(detail()))],
      seen,
    )
    await p.fetch(request(VIDEO), signal())
    expect(seen.map((s) => s.url.pathname)).toEqual([
      '/x/frontend/finger/spi',
      '/x/web-interface/nav',
      `/${DETAIL}`,
      '/x/frontend/finger/spi',
      '/x/web-interface/nav',
      `/${DETAIL}`,
    ])
    expect(seen[5]!.headers.get('cookie')).toMatch(/^buvid3=FIXTURE-4infoc;/)

    const again = platform([answer(DETAIL, { code: -352, message: '风控' })])
    expect(await failure(again.fetch(request(VIDEO), signal()))).toMatchObject({
      code: status.UNAVAILABLE,
      message: 'Bilibili 风控校验失败，请稍后重试',
    })
  })

  test('a blocked address or too many requests is a rate limit', async () => {
    for (const refusal of [412, { code: -412, message: '请求被拦截' }]) {
      const seen: Seen[] = []
      const p = platform([answer(DETAIL, refusal)], seen)
      const error = await failure(p.fetch(request(VIDEO), signal()))
      expect(error).toMatchObject({ code: status.RESOURCE_EXHAUSTED })
      expect(error.metadata.get(rateLimitedKey)).toEqual(['1'])
      // Once more with a new identity first.
      expect(seen.filter((s) => s.url.pathname === `/${DETAIL}`)).toHaveLength(
        2,
      )
    }
    const busy = platform([
      answer(DETAIL, { code: -799, message: '请求过于频繁' }),
    ])
    const error = await failure(busy.fetch(request(VIDEO), signal()))
    expect(error.metadata.get(rateLimitedKey)).toEqual(['1'])
  })

  test('only its public source is read, without an account', async () => {
    const p = platform([answer(DETAIL, ok(detail()))])
    for (const extra of [
      { providerId: 'other' },
      { connectionId: 'one', accessScope: 'connection:one' },
      { externalId: `${BV}_p2` },
    ])
      expect(
        await failure(p.fetch(request(VIDEO, extra), signal())),
      ).toMatchObject({
        code: status.INVALID_ARGUMENT,
      })
  })
})

describe('requests', () => {
  test('go out one at a time', async () => {
    let active = 0
    let most = 0
    const p = platform([
      async (url) => {
        active++
        most = Math.max(most, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active--
        return url.pathname === `/${DETAIL}`
          ? Response.json(ok(detail()))
          : undefined
      },
    ])
    await Promise.all([
      p.fetch(request(VIDEO), signal()),
      p.fetch(request(VIDEO), signal()),
      p.fetch(request(VIDEO), signal()),
    ])
    expect(most).toBe(1)
  })
})

describe('the video of a part', () => {
  const NAMED = `${VIDEO}/?p=2&cid=900002`
  const playurl = (url = CDN_URL) =>
    answer(
      'x/player/wbi/playurl',
      ok({
        quality: 64,
        format: 'mp4720',
        durl: [{ order: 1, length: 120_000, size: 11, url, backup_url: [] }],
      }),
    )

  test('is opened from the player address, its size known before a byte', async () => {
    const seen: Seen[] = []
    const p = platform(
      [
        playurl(),
        (url) =>
          url.hostname.endsWith('bilivideo.com')
            ? new Response('fixture mp4', { status: 206 })
            : undefined,
      ],
      seen,
    )
    expect(p.media!.public).toBe(true)
    expect(p.media!.handles(NAMED)).toBe(true)
    expect(p.media!.handles(COVER)).toBe(false)
    const opened = await p.media!.open({ url: NAMED }, signal())
    expect(opened).toMatchObject({ size: 11, mime: 'video/mp4' })
    const asked = seen.at(-1)!.url
    expect(asked.pathname).toBe('/x/player/wbi/playurl')
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      bvid: BV,
      cid: '900002',
      qn: '80',
      fnval: '1',
      platform: 'html5',
    })
    // Nothing from the CDN until the body is read; then a closed range,
    // from Bilibili's pages.
    const chunks: Uint8Array[] = []
    for await (const chunk of opened.body) chunks.push(chunk)
    expect(Buffer.concat(chunks).toString()).toBe('fixture mp4')
    const cdn = seen.at(-1)!
    expect(cdn.url.href).toBe(CDN_URL)
    expect(cdn.headers.get('range')).toBe('bytes=0-10')
    expect(cdn.headers.get('referer')).toBe('https://www.bilibili.com/')
  })

  test('only from its CDNs', async () => {
    const p = platform([playurl('https://elsewhere.test/a.mp4')])
    expect(
      await failure(p.media!.open({ url: NAMED }, signal())),
    ).toMatchObject({
      code: status.UNAVAILABLE,
    })
  })
})

describe('short links', () => {
  test('lead where b23.tv says, through its other domain too', async () => {
    const seen: Seen[] = []
    const redirect = (location: string) =>
      new Response(null, { status: 302, headers: { location } })
    const p = platform(
      [
        (url) =>
          url.hostname === 'bili2233.cn'
            ? redirect('https://b23.tv/AbCdEf1')
            : url.hostname === 'b23.tv' && url.pathname === '/AbCdEf1'
              ? redirect(`${VIDEO}?p=2&share_source=copy`)
              : url.hostname === 'b23.tv'
                ? new Response('', { status: 404 })
                : undefined,
      ],
      seen,
    )
    expect(p.shortLinks!.normal('https://b23bb.tv/AbCdEf1')).toBe(
      'https://b23.tv/AbCdEf1',
    )
    expect(
      await p.shortLinks!.expand('https://bili2233.cn/AbCdEf1', signal()),
    ).toBe(`${VIDEO}?p=2&share_source=copy`)
    expect(
      await p.shortLinks!.expand('https://b23.tv/Nowhere', signal()),
    ).toBeUndefined()
    // No identity is needed for them.
    expect(seen.map((s) => s.url.hostname)).toEqual([
      'bili2233.cn',
      'b23.tv',
      'b23.tv',
    ])
  })
})

describe('saving', () => {
  test('is off unless asked for: links are only previewed', () => {
    expect(platform([]).previewOnly).toBe(SAVING_OFF)
    expect(platform([]).linkAction).toBe('preview')
    expect(SAVING_OFF).toBe('暂不支持保存哔哩哔哩内容。')
    expect(
      createBilibiliPlatform({ saving: true, fetcher: fixture([]) })
        .previewOnly,
    ).toBeUndefined()
  })
})
