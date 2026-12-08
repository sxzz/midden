import { Buffer } from 'node:buffer'
import {
  Entity,
  FetchResponse,
  RelatedTarget,
  Resource,
  Visibility,
  type SourceResponse,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { gone, ProviderError } from './errors.ts'
import {
  ORIGIN,
  partId,
  profileTarget,
  spaceURL,
  videoTarget,
} from './resolve.ts'

/*
 * A part of a video (`view/detail`'s `View`, one of its `pages`) and its
 * uploader (`Card`, the same as `web-interface/card` answers), mapped item
 * by item: Bilibili's objects carry rankings and other daily changes that
 * would make new versions of nothing.
 */

export type Node = Record<string, any>

export const version = '0.1.0'
const nonnegative = { type: 'integer', minimum: 0 }
const named = (id: object) => ({
  type: 'object',
  required: ['name'],
  properties: { id, name: { type: 'string' } },
  additionalProperties: false,
})
const account = {
  type: 'object',
  required: ['mid', 'name'],
  properties: {
    mid: { type: 'string' },
    name: { type: 'string' },
    title: { type: 'string' },
  },
  additionalProperties: false,
}
const schemas: Record<string, object> = {
  'bilibili.post': {
    type: 'object',
    required: ['bvid', 'aid', 'part', 'cid', 'title', 'pages'],
    properties: {
      bvid: { type: 'string' },
      aid: { type: 'string' },
      // This part's number (1 for a video of one part) and id.
      part: { type: 'integer', minimum: 1 },
      cid: { type: 'string' },
      title: { type: 'string' },
      // The part's own title, for a video of several.
      part_title: { type: 'string' },
      description: { type: 'string' },
      published_at: { type: 'string', format: 'date-time' },
      // The part's length in seconds.
      duration: nonnegative,
      category: named({ type: 'integer' }),
      copyright: { enum: ['original', 'reprint'] },
      tags: { type: 'array', items: named({ type: 'string' }) },
      // Every part of the video, this one among them.
      pages: {
        type: 'array',
        items: {
          type: 'object',
          required: ['part', 'cid', 'title', 'duration'],
          properties: {
            part: { type: 'integer', minimum: 1 },
            cid: { type: 'string' },
            title: { type: 'string' },
            duration: nonnegative,
          },
          additionalProperties: false,
        },
      },
      // The collection (合集) the video is in.
      season: named({ type: 'string' }),
      // Joint uploaders, and accounts the description mentions.
      staff: { type: 'array', items: account },
      mentions: { type: 'array', items: account },
      interactive: { type: 'boolean' },
      views: nonnegative,
      danmaku: nonnegative,
      likes: nonnegative,
      coins: nonnegative,
      favorites: nonnegative,
      shares: nonnegative,
      replies: nonnegative,
    },
    additionalProperties: false,
  },
  'bilibili.profile': {
    type: 'object',
    required: ['name', 'metadata'],
    properties: {
      name: { type: 'string' },
      avatar_url: { type: 'string' },
      metadata: { type: 'object' },
    },
    additionalProperties: false,
  },
}
export const entityTypes = Object.entries(schemas).map(([name, schema]) => ({
  name,
  jsonSchema: Buffer.from(
    JSON.stringify({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...schema,
    }),
  ),
  // Counts are observations, not content: kept with each capture, out of
  // versions.
  metricPaths:
    name === 'bilibili.post'
      ? [
          '/views',
          '/danmaku',
          '/likes',
          '/coins',
          '/favorites',
          '/shares',
          '/replies',
        ]
      : [
          '/metadata/followers',
          '/metadata/following',
          '/metadata/videos',
          '/metadata/likes',
        ],
  volatilePaths: [],
  keptPaths: [],
}))

/** The still Telegram and lists show of a video or cover (hdslb resizes). */
export const COVER_SIZE = '@672w_378h_1c.jpg'
const AVATAR_SIZE = '@200w_200h_1c.webp'

function count(raw: unknown): number | undefined {
  const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

const text = (value: unknown) =>
  typeof value === 'string' && value ? value : undefined

const id = (value: unknown) => {
  const raw = typeof value === 'number' ? String(value) : value
  return typeof raw === 'string' && /^\d{1,20}$/.test(raw) && raw !== '0'
    ? raw
    : undefined
}

export function timestamp(raw: unknown): string | undefined {
  const seconds = count(raw)
  return seconds ? new Date(seconds * 1000).toISOString() : undefined
}

/** An image of hdslb's over https, which its answers give as http too. */
export function image(raw: unknown): string | undefined {
  const value = text(raw)
  if (!value) return
  const url = URL.canParse(value)
    ? new URL(value)
    : URL.canParse(`https:${value}`)
      ? new URL(`https:${value}`)
      : undefined
  if (!url || !/(?:^|\.)hdslb\.com$/.test(url.hostname)) return
  url.protocol = 'https:'
  return url.href
}

/** The address the video of a part is known by; `media.ts` opens it. */
export const partVideoURL = (bvid: string, part: number, cid: string) =>
  `${ORIGIN}/video/${bvid}/?p=${part}&cid=${cid}`

const imageKey = (url: string) => `bilibili:image:${new URL(url).pathname}`

function pageOf(page: Node) {
  const cid = id(page?.cid)
  const part = count(page?.page)
  if (!cid || !part) return
  return {
    part,
    cid,
    title: typeof page.part === 'string' ? page.part : '',
    duration: count(page.duration) ?? 0,
  }
}

function accounts(list: unknown, title = false) {
  if (!Array.isArray(list)) return []
  return list.flatMap((item: Node) => {
    const mid = id(item?.mid ?? item?.biz_id)
    const name = text(item?.name) ?? text(item?.raw_text)?.replace(/^@/, '')
    if (!mid || !name) return []
    return [
      {
        mid,
        name,
        ...(title && text(item.title) ? { title: item.title } : {}),
      },
    ]
  })
}

/** The profile's data from a `Card` (`card` and what goes with it). */
function profileData(card: Node): Node {
  const user = card.card ?? {}
  const official = user.Official ?? {}
  const metadata: Node = {
    description: typeof user.sign === 'string' ? user.sign : '',
    followers: count(card.follower ?? user.fans),
    following: count(user.attention),
    videos: count(card.archive_count),
    likes: count(card.like_num),
  }
  if (text(official.title))
    metadata.official = {
      type: count(official.type) ?? 0,
      title: official.title,
    }
  for (const key of Object.keys(metadata))
    if (metadata[key] === undefined) delete metadata[key]
  return { name: text(user.name) ?? '', metadata }
}

/**
 * The uploader as `key` in the graph, its avatar a resource: from the
 * `Card` where one came, else from the video's `owner`.
 */
function attachProfile(
  result: FetchResponse,
  owner: Node,
  card: Node | undefined,
  key: string,
  contextOnly: boolean,
): string | undefined {
  const mid = id(owner?.mid ?? card?.card?.mid)
  if (!mid) return
  const data = card?.card
    ? profileData(card)
    : { name: text(owner.name) ?? '', metadata: {} }
  if (!data.name) return
  const entity = Entity.fromPartial({
    key,
    type: 'bilibili.profile',
    externalId: mid,
    contextOnly,
  })
  const avatar = image(card?.card?.face ?? owner.face)
  if (avatar) {
    data.avatar_url = avatar
    entity.resourceIndices.push(result.resources.length)
    result.resources.push(
      Resource.fromPartial({
        url: avatar,
        kind: 'image',
        purpose: 'avatar',
        immutableKey: imageKey(avatar),
        thumbnailUrl: `${avatar}${AVATAR_SIZE}`,
      }),
    )
  }
  entity.dataJson = Buffer.from(JSON.stringify(data))
  result.graph!.entities.push(entity)
  return key
}

/** What `fetch` hands an author it prefetched: the `Card` it came with. */
export const prefetchOf = (card: Node | undefined) =>
  card?.card ? Buffer.from(JSON.stringify(card)) : Buffer.alloc(0)

function source(url: string, body: Buffer): SourceResponse {
  return {
    body,
    contentType: 'application/json',
    sourceUrl: url,
    visibility: Visibility.VISIBILITY_PUBLIC,
  }
}

/** One part of a video, from `view/detail`'s answer. */
export function postResult(
  detail: Node,
  bvid: string,
  part: number,
  answer: { url: string; body: Buffer },
): FetchResponse {
  const view = detail?.View
  if (!view || typeof view !== 'object')
    throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据无效')
  if (view.bvid !== bvid)
    throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回了另一个视频')
  if (text(view.redirect_url))
    throw new ProviderError(
      status.FAILED_PRECONDITION,
      '暂不支持番剧、影视与课程内容',
    )
  const pages = (Array.isArray(view.pages) ? view.pages : []).flatMap(
    (page: Node) => pageOf(page) ?? [],
  )
  const raw = (view.pages as Node[] | undefined)?.find(
    (page) => count(page?.page) === part,
  )
  const page = raw && pageOf(raw)
  if (!page) {
    if (!pages.length)
      throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回的数据无效')
    throw gone(`视频没有第 ${part} P`)
  }
  const stat = view.stat ?? {}
  const title = text(view.title) ?? ''
  const description = typeof view.desc === 'string' ? view.desc : ''
  const several = pages.length > 1
  const data: Node = {
    bvid,
    aid: id(view.aid) ?? '',
    part,
    cid: page.cid,
    title,
    ...(several && page.title ? { part_title: page.title } : {}),
    ...(description && description !== '-' ? { description } : {}),
    published_at: timestamp(view.pubdate),
    duration: page.duration,
    ...(text(view.tname) && count(view.tid)
      ? { category: { id: count(view.tid), name: view.tname } }
      : {}),
    ...(view.copyright === 1 ? { copyright: 'original' } : {}),
    ...(view.copyright === 2 ? { copyright: 'reprint' } : {}),
    tags: (Array.isArray(detail.Tags) ? detail.Tags : []).flatMap(
      (tag: Node) =>
        text(tag?.tag_name)
          ? [
              {
                name: tag.tag_name,
                ...(id(tag.tag_id) ? { id: id(tag.tag_id) } : {}),
              },
            ]
          : [],
    ),
    pages,
    ...(id(view.ugc_season?.id) && text(view.ugc_season?.title)
      ? { season: { id: id(view.ugc_season.id), name: view.ugc_season.title } }
      : {}),
    staff: accounts(view.staff, true),
    mentions: accounts(
      (Array.isArray(view.desc_v2) ? view.desc_v2 : []).filter(
        (item: Node) => item?.type === 2,
      ),
    ),
    ...(view.rights?.is_stein_gate === 1 ? { interactive: true } : {}),
    views: count(stat.view),
    danmaku: count(stat.danmaku),
    likes: count(stat.like),
    coins: count(stat.coin),
    favorites: count(stat.favorite),
    shares: count(stat.share),
    replies: count(stat.reply),
  }
  for (const key of Object.keys(data))
    if (data[key] === undefined) delete data[key]
  if (!data.staff.length) delete data.staff
  if (!data.mentions.length) delete data.mentions
  if (!data.tags.length) delete data.tags

  const owner = view.owner ?? {}
  const externalId = partId(bvid, part)
  const result = FetchResponse.fromPartial({
    externalId,
    adapterVersion: version,
    visibility: Visibility.VISIBILITY_PUBLIC,
    text: [
      several && page.title ? `${title}\nP${part} ${page.title}` : title,
      data.description,
    ]
      .filter(Boolean)
      .join('\n\n'),
    textKind: 'post_text',
    publishedAt: data.published_at ?? '',
    authorName: text(owner.name) ?? '',
    graph: { root: 'post' },
    canonicalTarget: videoTarget(bvid, part),
    sourceResponses: [source(answer.url, answer.body)],
  })
  const entity = Entity.fromPartial({
    key: 'post',
    type: 'bilibili.post',
    externalId,
  })
  result.graph!.entities.push(entity)

  // The part's video: named by an address of ours, opened by `media.ts`.
  const cover = image(view.pic)
  const still = part === 1 ? cover : (image(raw.first_frame) ?? cover)
  const dimension = raw.dimension ?? {}
  const turned = dimension.rotate === 1
  const width = count(turned ? dimension.height : dimension.width)
  const height = count(turned ? dimension.width : dimension.height)
  entity.resourceIndices.push(result.resources.length)
  result.resources.push(
    Resource.fromPartial({
      url: partVideoURL(bvid, part, page.cid),
      kind: 'video',
      immutableKey: `bilibili:video:${page.cid}`,
      ...(width && height ? { width, height } : {}),
      ...(still ? { thumbnailUrl: `${still}${COVER_SIZE}` } : {}),
      ...(several && page.title ? { altText: page.title } : {}),
    }),
  )
  entity.dataJson = Buffer.from(JSON.stringify(data))

  const card = detail.Card
  const author = attachProfile(result, owner, card, 'author', true)
  if (author) {
    result.graph!.relations.push({
      source: 'post',
      target: author,
      type: 'authored_by',
    })
    result.relatedTargets.push(
      RelatedTarget.fromPartial({
        url: spaceURL(id(owner.mid ?? card?.card?.mid)!),
        refreshAfterSeconds: 60,
        prefetch: prefetchOf(card),
      }),
    )
  }
  result.summary = [result.authorName, title].filter(Boolean).join('：')
  return result
}

/** An account, from `web-interface/card`'s answer or the prefetched `Card`. */
export function profileResult(
  card: Node,
  mid: string,
  answer?: { url: string; body: Buffer },
): FetchResponse {
  if (id(card?.card?.mid) !== mid)
    throw new ProviderError(status.UNAVAILABLE, 'Bilibili 返回了另一个账号')
  const result = FetchResponse.fromPartial({
    externalId: mid,
    adapterVersion: version,
    visibility: Visibility.VISIBILITY_PUBLIC,
    textKind: 'profile',
    authorName: text(card.card.name) ?? '',
    graph: { root: 'author' },
    canonicalTarget: profileTarget(mid),
    sourceResponses: answer ? [source(answer.url, answer.body)] : [],
  })
  if (!attachProfile(result, {}, card, 'author', false))
    throw new ProviderError(status.UNAVAILABLE, 'Bilibili 账号资料无效')
  const entity = result.graph!.entities[0]!
  const banner = image(card.space?.l_img)
  if (banner) {
    entity.resourceIndices.push(result.resources.length)
    result.resources.push(
      Resource.fromPartial({
        url: banner,
        kind: 'image',
        purpose: 'banner',
        immutableKey: imageKey(banner),
        thumbnailUrl: `${banner}${COVER_SIZE}`,
      }),
    )
  }
  result.text = typeof card.card.sign === 'string' ? card.card.sign : ''
  result.summary = [result.authorName, result.text].filter(Boolean).join('：')
  return result
}
