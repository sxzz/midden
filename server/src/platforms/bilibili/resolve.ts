import { ResolveResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'

// Bilibili's links. A video (one BV, an "archive") may have several parts
// (分P), each its own video: each part is kept on its own, its identity
// the BV and the part, and a link without `p` is the first part, which is
// all most videos have. Accounts are `space.bilibili.com/<mid>`.

export const ORIGIN = 'https://www.bilibili.com'
export const SPACE = 'https://space.bilibili.com'

const SITE = [
  'bilibili.com',
  'www.bilibili.com',
  'm.bilibili.com',
  'space.bilibili.com',
  'player.bilibili.com',
  // A mirror domain people share links of: the same paths.
  'bilibilibb.com',
  'www.bilibilibb.com',
  'm.bilibilibb.com',
]
/** Short-link services: `b23.tv/<code>`; `b23bb.tv` is the mirror's. */
const SHORT = new Set(['b23.tv', 'bili2233.cn', 'b23bb.tv'])
export const hosts = [...SITE, ...SHORT]

// `BV` in either case, the rest base58, whose case matters.
const BV = /^[Bb][Vv]1[1-9A-HJ-NP-Za-km-z]{9}$/
const AV = /^av(\d{1,16})$/i
const MID = /^\d{1,19}$/
/** More parts than any video has; a larger `p` is no part. */
const MAX_PART = 10_000

// The public av ↔ BV mapping (bilibili-API-collect, `docs/misc/bvid_desc`).
const XOR = 23_442_827_791_579n
const MASK = 2_251_799_813_685_247n
const MAX_AID = 1n << 51n
const ALPHABET = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf'

const swap = (chars: string[]) => {
  ;[chars[3], chars[9]] = [chars[9]!, chars[3]!]
  ;[chars[4], chars[7]] = [chars[7]!, chars[4]!]
  return chars
}

/** A video's BV id from its av number. */
export function avToBv(aid: bigint): string {
  const chars = 'BV1000000000'.split('')
  let value = (MAX_AID | aid) ^ XOR
  for (let i = 11; value > 0n; i--) {
    chars[i] = ALPHABET[Number(value % 58n)]!
    value /= 58n
  }
  return swap(chars).join('')
}

/** A video's av number from its BV id. */
export function bvToAv(bvid: string): bigint {
  const chars = swap(bvid.split('')).slice(3)
  let value = 0n
  for (const c of chars) value = value * 58n + BigInt(ALPHABET.indexOf(c))
  return (value & MASK) ^ XOR
}

/** A BV id as Bilibili writes it: `BV` in capitals, the rest as given. */
const normalBv = (id: string) => `BV${id.slice(2)}`

/** The BV id a path segment names (a BV id or `av<number>`), if any. */
function videoId(segment: string | null | undefined): string | undefined {
  if (!segment) return
  if (BV.test(segment)) return normalBv(segment)
  const av = AV.exec(segment)?.[1]
  if (av && BigInt(av) > 0n && BigInt(av) < MAX_AID) return avToBv(BigInt(av))
}

/** The part a link names: its `p`, the first when it names none. */
function partOf(url: URL): number {
  const raw = url.searchParams.get('p')
  if (raw === null || raw === '') return 1
  const part = /^\d{1,5}$/.test(raw) ? Number(raw) : 0
  if (part < 1 || part > MAX_PART) throw new Error('part')
  return part
}

/** A part's identity: the BV id for the first, `<BV>_p<n>` for others. */
export const partId = (bvid: string, part: number) =>
  part === 1 ? bvid : `${bvid}_p${part}`

/** The BV id and part of an identity (`partId`). */
export function parsePartId(id: string): { bvid: string; part: number } {
  const match = /^(BV1[1-9A-HJ-NP-Za-km-z]{9})(?:_p(\d{1,5}))?$/.exec(id)
  const part = match?.[2] ? Number(match[2]) : 1
  if (!match || part < 1 || part > MAX_PART || match[2] === '1')
    throw new ProviderError(status.INVALID_ARGUMENT, '目标标识无效')
  return { bvid: match[1]!, part }
}

/** A part's page: the video's, with `?p=<n>` past the first. */
export const videoURL = (bvid: string, part = 1) =>
  `${ORIGIN}/video/${bvid}${part > 1 ? `?p=${part}` : ''}`

export const spaceURL = (mid: string) => `${SPACE}/${mid}`

export function videoTarget(bvid: string, part = 1): ResolveResponse {
  return ResolveResponse.fromPartial({
    url: videoURL(bvid, part),
    platform: 'bilibili',
    kind: 'post',
    externalId: partId(bvid, part),
  })
}

export function profileTarget(mid: string): ResolveResponse {
  return ResolveResponse.fromPartial({
    url: spaceURL(mid),
    platform: 'bilibili',
    kind: 'profile',
    externalId: mid,
    refreshOnSubmit: true,
  })
}

const BANGUMI = /^\/bangumi\/|^\/cheese\//

function parse(raw: string): URL {
  const url = new URL(raw.trim())
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !hosts.includes(url.hostname.toLowerCase())
  )
    throw new Error('host')
  return url
}

/**
 * A short link's normal form when only asking says where it leads (any
 * code but a video id, which names the video itself): the mirror's on
 * b23.tv, whose code it is.
 */
export function shortLink(raw: string): string | undefined {
  let url: URL
  try {
    url = parse(raw)
  } catch {
    return undefined
  }
  const host = url.hostname.toLowerCase()
  if (!SHORT.has(host)) return undefined
  const code = /^\/([\w-]{1,32})\/?$/.exec(url.pathname)?.[1]
  if (!code || videoId(code)) return undefined
  return `https://${host === 'b23bb.tv' ? 'b23.tv' : host}/${code}`
}

export function resolveTarget(raw: string): ResolveResponse {
  let url: URL
  try {
    url = parse(raw)
  } catch {
    throw unsupported()
  }
  const host = url.hostname.toLowerCase()
  const path = url.pathname
  if (BANGUMI.test(path))
    throw new ProviderError(
      status.INVALID_ARGUMENT,
      '暂不支持番剧、影视与课程内容',
    )
  try {
    if (SHORT.has(host)) {
      const bvid = videoId(/^\/([\w-]+)\/?$/.exec(path)?.[1])
      if (bvid) return videoTarget(bvid, partOf(url))
    } else if (host === 'space.bilibili.com') {
      const mid = /^\/(\d+)(?:\/.*)?$/.exec(path)?.[1]
      if (mid && MID.test(mid)) return profileTarget(mid)
    } else if (host === 'player.bilibili.com') {
      if (/^\/player\.html$/.test(path)) {
        const bvid =
          videoId(url.searchParams.get('bvid')) ??
          videoId(
            url.searchParams.get('aid') && `av${url.searchParams.get('aid')}`,
          )
        if (bvid) return videoTarget(bvid, partOf(url))
      }
    } else {
      const video = /^\/(?:s\/)?video\/(\w+)\/?$/.exec(path)?.[1]
      const bvid = videoId(video)
      if (bvid) return videoTarget(bvid, partOf(url))
      const mid = /^\/space\/(\d+)\/?$/.exec(path)?.[1]
      if (mid && MID.test(mid) && host.startsWith('m.'))
        return profileTarget(mid)
    }
  } catch {
    // A part that is no part.
  }
  throw unsupported()
}

const unsupported = () =>
  new ProviderError(status.INVALID_ARGUMENT, '不支持的哔哩哔哩链接')
