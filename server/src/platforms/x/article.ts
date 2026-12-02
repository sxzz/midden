import { Resource } from '../protocol.ts'
import { mediaThumbnail } from './thumbnails.ts'
import { videoVariants } from './variants.ts'
import type {
  Article,
  ArticleBlock,
  ArticleSpan,
  ArticleText,
} from '@midden/shared'

// X Articles come as a Draft.js content state (`content.blocks` and an
// `entityMap` that atomic blocks and ranges point into), in the public API
// as in Atmosphere's GraphQL parsing, which FxTwitter runs on. Only a
// single post's response carries the body: timelines and the profile's
// article listing give the title alone, with zero publication times.

/** The warning of an article whose body the response left out. */
export const ARTICLE_BODY_MISSING = '未能获取文章正文。'
const UNSUPPORTED = '文章含不支持的内容。'
const MEDIA_MISSING = '部分文章图片缺少下载地址。'

export interface ArticleCapture {
  article: Article
  /** Content media to append to the post's, the cover first. */
  resources: Resource[]
  /** Posts the body embeds, in order, once each. */
  embedded: string[]
  /** Accounts the body mentions, by handle. */
  mentions: string[]
  warnings: string[]
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string') return ''
  const time = Date.parse(value)
  // Atmosphere writes a missing time as the epoch.
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : ''
}

function dimension(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : 0
}

function https(value: unknown): URL | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url
  } catch {}
}

/**
 * A media entity (`cover_media`, `media_entities[]`) as a resource. An
 * image's address without parameters is X's 1200 px rendition: ask for the
 * original, as a post's photos do.
 */
function mediaResource(media: any, sensitive: boolean): Resource | undefined {
  const info = media?.media_info
  const id = typeof media?.media_id === 'string' ? media.media_id : ''
  if (!info || !/^\d+$/.test(id)) return
  if (typeof info.original_img_url === 'string') {
    const url = https(info.original_img_url)
    if (!url) return
    if (url.hostname === 'pbs.twimg.com' && !url.search)
      url.search = '?name=orig'
    const size = {
      width: dimension(info.original_img_width),
      height: dimension(info.original_img_height),
    }
    const thumbnailUrl = mediaThumbnail(url.href, size)
    return Resource.fromPartial({
      url: url.href,
      kind: 'image',
      ...(size.width && size.height ? size : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      immutableKey: `x:media:image:${id}`,
      sensitive,
    })
  }
  // A video or GIF, as X's GraphQL describes it: no sample seen yet.
  const formats = (
    Array.isArray(info.video_info?.variants) ? info.video_info.variants : []
  ).map((v: any) => ({
    url: v?.url,
    bitrate: v?.bitrate,
    container:
      v?.content_type === 'video/mp4' ? 'mp4' : String(v?.content_type),
  }))
  const variants = videoVariants(formats)
  const best = variants.toSorted(
    (a, b) =>
      (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) ||
      (b.bitrate ?? 0) - (a.bitrate ?? 0),
  )[0]
  if (!best) return
  const size = {
    width: dimension(info.original_info?.width),
    height: dimension(info.original_info?.height),
  }
  const poster = https(info.media_url_https)
  const thumbnailUrl = poster
    ? mediaThumbnail(poster.href, size, true)
    : undefined
  return Resource.fromPartial({
    url: best.url,
    kind: 'video',
    ...(size.width && size.height ? size : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    variants,
    immutableKey: `x:media:video:${id}`,
    altText: typeof info.ext_alt_text === 'string' ? info.ext_alt_text : '',
    sensitive,
  })
}

/** UTF-16 offset of each code point offset of `text`, and one past it. */
function utf16Offsets(text: string): number[] {
  const offsets = [0]
  let at = 0
  for (const char of text) offsets.push((at += char.length))
  return offsets
}

const STYLES: Record<string, string> = {
  Bold: 'bold',
  Italic: 'italic',
  Strikethrough: 'strikethrough',
}

/**
 * A block's text with its styles and links. X counts the ranges in code
 * points; the spans count UTF-16 units, as a JavaScript string does.
 */
function textBlock(block: any, entities: Map<string, any>): ArticleText {
  const text = typeof block.text === 'string' ? block.text : ''
  const offsets = utf16Offsets(text)
  const spans: ArticleSpan[] = []
  const range = (r: any) => {
    const offset = r?.offset
    const length = r?.length
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length <= 0 ||
      offset + length >= offsets.length
    )
      return
    return { start: offsets[offset]!, end: offsets[offset + length]! }
  }
  for (const r of Array.isArray(block.inlineStyleRanges)
    ? block.inlineStyleRanges
    : []) {
    const at = range(r)
    if (at && typeof r.style === 'string' && r.style)
      spans.push({ ...at, style: STYLES[r.style] ?? r.style })
  }
  for (const r of Array.isArray(block.entityRanges) ? block.entityRanges : []) {
    const entity = entities.get(String(r?.key))
    const link = entity?.type === 'LINK' && https(entity.data?.url)
    const at = range(r)
    if (at && link) spans.push({ ...at, link: link.href })
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end)
  return spans.length ? { text, spans } : { text }
}

/**
 * The article a post carries, with the media and references its body
 * names. `firstMedia` is where its media start among the post's content
 * media.
 */
export function normalizeArticle(
  raw: any,
  firstMedia: number,
  sensitive: boolean,
): ArticleCapture | undefined {
  const id = typeof raw?.id === 'string' ? raw.id : ''
  if (!/^\d+$/.test(id)) return
  const warnings = new Set<string>()
  const resources: Resource[] = []
  // Positions by media id: the cover can reappear in the body.
  const positions = new Map<string, number>()
  const place = (media: any): number | undefined => {
    const key = String(media?.media_id ?? '')
    const known = positions.get(key)
    if (known !== undefined) return known
    const resource = mediaResource(media, sensitive)
    if (!resource) return
    const position = firstMedia + resources.length
    resources.push(resource)
    positions.set(key, position)
    return position
  }
  const article: Article = {
    id,
    title: typeof raw.title === 'string' ? raw.title.trim() : '',
    blocks: [],
  }
  if (raw.cover_media && Object.keys(raw.cover_media).length) {
    const cover = place(raw.cover_media)
    if (cover === undefined) warnings.add(MEDIA_MISSING)
    else article.cover = cover
  }
  const published = timestamp(raw.created_at)
  const modified = timestamp(raw.modified_at)
  if (published) article.published_at = published
  if (modified && published && modified > published)
    article.edited_at = modified

  // The body may show the cover again, which only `cover_media` describes.
  const media = new Map<string, any>()
  for (const item of [
    raw.cover_media,
    ...(Array.isArray(raw.media_entities) ? raw.media_entities : []),
  ])
    if (typeof item?.media_id === 'string') media.set(item.media_id, item)
  const entities = new Map<string, any>()
  for (const entry of Array.isArray(raw.content?.entityMap)
    ? raw.content.entityMap
    : [])
    if (entry?.value) entities.set(String(entry.key), entry.value)
  const embedded = new Set<string>()
  const mentions = new Set<string>()
  const blocks: any[] = Array.isArray(raw.content?.blocks)
    ? raw.content.blocks
    : []
  for (const block of blocks) {
    for (const mention of Array.isArray(block?.data?.mentions)
      ? block.data.mentions
      : [])
      if (typeof mention?.text === 'string' && /^\w{1,15}$/.test(mention.text))
        mentions.add(mention.text)
    const type = block?.type
    let out: ArticleBlock | undefined
    if (type === 'atomic') {
      const entity = entities.get(String(block.entityRanges?.[0]?.key))
      const data = entity?.data ?? {}
      if (entity?.type === 'MEDIA') {
        const items = Array.isArray(data.mediaItems) ? data.mediaItems : []
        const placed = items.map((item: any) =>
          place(media.get(String(item?.mediaId))),
        )
        if (!items.length || placed.includes(undefined))
          warnings.add(MEDIA_MISSING)
        const caption =
          typeof data.caption === 'string' ? data.caption.trim() : ''
        out = {
          type: 'image',
          media: placed.filter((p: number | undefined) => p !== undefined),
          ...(caption ? { caption } : {}),
        }
      } else if (entity?.type === 'TWEET' && /^\d+$/.test(data.tweetId)) {
        embedded.add(data.tweetId)
        out = { type: 'post', id: data.tweetId }
      } else if (
        entity?.type === 'MARKDOWN' &&
        typeof data.markdown === 'string'
      ) {
        out = { type: 'markdown', markdown: data.markdown }
      } else if (entity?.type === 'DIVIDER') {
        out = { type: 'divider' }
      } else warnings.add(UNSUPPORTED)
    } else {
      const text = textBlock(block ?? {}, entities)
      switch (type) {
        case 'header-one':
        case 'header-two':
          out = {
            type: 'heading',
            level: type === 'header-one' ? 1 : 2,
            ...text,
          }
          break
        case 'blockquote':
          out = { type: 'quote', ...text }
          break
        case 'unordered-list-item':
        case 'ordered-list-item':
          out = {
            type: 'list_item',
            ordered: type === 'ordered-list-item',
            ...text,
          }
          break
        default:
          // Unknown kinds still show their text.
          if (type !== 'unstyled') warnings.add(UNSUPPORTED)
          out = { type: 'paragraph', ...text }
      }
    }
    if (out) article.blocks.push(out)
  }
  if (!blocks.length) warnings.add(ARTICLE_BODY_MISSING)
  return {
    article,
    resources,
    embedded: [...embedded],
    mentions: [...mentions],
    warnings: [...warnings],
  }
}
