import { avToBv } from './resolve.ts'

// Made-up answers of Bilibili's web API, shaped as it answers: ids from
// made-up av numbers, names and titles invented.

export const AV = 2_222_222_222_222_222n
export const BV = avToBv(AV)
export const MID = '4200001'
export const COVER = 'http://i0.hdslb.com/bfs/archive/fixture-cover.jpg'
export const FRAME = 'http://i0.hdslb.com/bfs/storyff/fixture-frame.jpg'
export const FACE = 'https://i1.hdslb.com/bfs/face/fixture-face.jpg'
export const BANNER = 'http://i0.hdslb.com/bfs/space/fixture-banner.png'
export const IMG_KEY = '7cd084941338484aae1ad9425b84077c'
export const SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45'
export const CDN_URL =
  'https://upos-sz-mirror.bilivideo.com/upgcxcode/00/00/1/fixture-720.mp4?deadline=1'

export const card = (mid = MID) => ({
  card: {
    mid,
    name: '潮汐观测站',
    face: FACE,
    sign: '记录每一次涨落',
    fans: 1234,
    attention: 56,
    Official: { type: 0, title: '科普视频创作者' },
    level_info: { current_level: 6 },
    vip: { status: 1 },
  },
  space: { s_img: BANNER, l_img: BANNER },
  following: false,
  archive_count: 78,
  article_count: 0,
  follower: 1234,
  like_num: 9012,
})

export const page = (n: number, extra: object = {}) => ({
  cid: 900_000 + n,
  page: n,
  from: 'vupload',
  part: n === 1 ? '退潮' : `涨潮 ${n}`,
  duration: 60 * n,
  dimension: { width: 1920, height: 1080, rotate: 0 },
  ...(n > 1 ? { first_frame: FRAME } : {}),
  ...extra,
})

export const view = (extra: object = {}) => ({
  bvid: BV,
  aid: Number(AV),
  videos: 1,
  tid: 201,
  tname: '科学科普',
  copyright: 1,
  pic: COVER,
  title: '一次完整的潮汐',
  pubdate: 1_780_000_000,
  ctime: 1_779_990_000,
  desc: '在海边待了一整天。',
  desc_v2: [
    { raw_text: '在海边待了一整天。', type: 1, biz_id: 0 },
    { raw_text: '海风', type: 2, biz_id: 4_200_002 },
  ],
  duration: 60,
  rights: { is_stein_gate: 0 },
  owner: { mid: Number(MID), name: '潮汐观测站', face: FACE },
  stat: {
    aid: Number(AV),
    view: 10_000,
    danmaku: 120,
    reply: 45,
    favorite: 300,
    coin: 210,
    share: 18,
    now_rank: 0,
    his_rank: 0,
    like: 980,
  },
  dimension: { width: 1920, height: 1080, rotate: 0 },
  pages: [page(1)],
  ugc_season: { id: 5_000_001, title: '海边日记', stat: { view: 1 } },
  staff: [],
  honor_reply: {},
  ...extra,
})

export const detail = (viewExtra: object = {}, extra: object = {}) => ({
  View: view(viewExtra),
  Card: card(),
  Tags: [
    { tag_id: 11, tag_name: '海洋' },
    { tag_id: 12, tag_name: '自然' },
  ],
  Related: [{ bvid: avToBv(3_141_592_653n), title: '别的视频' }],
  ...extra,
})

export const ok = (data: unknown) => ({ code: 0, message: '0', ttl: 1, data })

export interface Seen {
  url: URL
  headers: Headers
}

export type Route = (
  url: URL,
) => Response | undefined | Promise<Response | undefined>

/**
 * Bilibili over `routes`, tried in order for each request: the anonymous
 * identity and the WBI keys answered unless a route answers them first.
 */
export function fixture(routes: Route[], seen: Seen[] = []): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    seen.push({ url, headers: new Headers(init?.headers) })
    for (const route of routes) {
      const response = await route(url)
      if (response) return response
    }
    if (url.pathname === '/x/frontend/finger/spi')
      return Response.json(
        ok({ b_3: `FIXTURE-${seen.length}infoc`, b_4: 'FIXTURE-B4==' }),
      )
    if (url.pathname === '/x/web-interface/nav')
      return Response.json({
        code: -101,
        message: '账号未登录',
        data: {
          isLogin: false,
          wbi_img: {
            img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`,
            sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png`,
          },
        },
      })
    return new Response('not found', { status: 404 })
  }
}

/** A route answering `path` of the API with `body` (JSON) or a status. */
export const answer =
  (path: string, ...bodies: (object | number)[]): Route =>
  (url) => {
    if (url.hostname !== 'api.bilibili.com' || url.pathname !== `/${path}`)
      return
    const body = bodies.length > 1 ? bodies.shift()! : bodies[0]!
    return typeof body === 'number'
      ? new Response('', { status: body })
      : Response.json(body)
  }
