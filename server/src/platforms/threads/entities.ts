import { Buffer } from 'node:buffer'
import { textAndFacetsFromThreadsPost } from '@fxembed/atmosphere/providers/threads/processor'
import { avatarThumbnail, mediaThumbnail } from '../instagram/thumbnails.ts'
import { photoTagsSchema, taggedUsers } from '../photo-tags.ts'
import {
  Entity,
  FetchResponse,
  RelatedTarget,
  ResolveResponse,
  Resource,
  type Visibility,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { gone, ProviderError } from './errors.ts'
import { handlePattern, postURL, profileURL } from './resolve.ts'
import type { PostPage } from './web.ts'
import type { PhotoTags } from '@midden/shared'

/*
 * Threads posts are Instagram media records with a `text_post_app_info`,
 * the same on the web queries and the app's endpoints; accounts are
 * Instagram-shaped user records. They are mapped here from those records,
 * not from Atmosphere's processed statuses, which leave out quotes,
 * reposts, topics, link previews and the thread a post is in. Only its
 * text (fragments joined) is taken from Atmosphere.
 */

export type Node = Record<string, any>

export const version = '0.1.0'
const nonnegative = { type: 'integer', minimum: 0 }
const schemas: Record<string, object> = {
  'threads.post': {
    type: 'object',
    required: ['text'],
    properties: {
      text: { type: 'string' },
      shortcode: { type: 'string' },
      photo_tags: photoTagsSchema,
      published_at: { type: 'string', format: 'date-time' },
      // The topic tag Threads shows above a post (one at most).
      topic: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, id: { type: 'string' } },
        additionalProperties: false,
      },
      // A link's card, as Telegram's: the address and what the card says.
      link_preview: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string' },
          site_name: { type: 'string' },
          title: { type: 'string' },
        },
        additionalProperties: false,
      },
      likes: nonnegative,
      replies: nonnegative,
      reposts: nonnegative,
      quotes: nonnegative,
    },
    additionalProperties: false,
  },
  'threads.profile': {
    type: 'object',
    required: ['username', 'name', 'metadata'],
    properties: {
      username: { type: 'string' },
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
  // Counts are observations, not content: the core keeps them with each
  // capture and leaves them out of versions.
  metricPaths:
    name === 'threads.post'
      ? ['/likes', '/replies', '/reposts', '/quotes']
      : ['/metadata/followers', '/metadata/following'],
  volatilePaths: [],
  keptPaths: [],
}))

/** A thread holds this many of its author's posts on either side, at most. */
export const MAX_THREAD = 50

export function timestamp(raw: unknown): string {
  const seconds = typeof raw === 'string' ? Number(raw) : raw
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0)
    return ''
  return new Date(seconds * 1000).toISOString()
}

function count(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0
    ? raw
    : undefined
}

const text = (value: unknown) =>
  typeof value === 'string' && value ? value : undefined

/** A post's numeric id: its `pk` (the media id before `_<author>`). */
export function postId(post: Node | undefined): string {
  const value = String(post?.pk ?? post?.id ?? '').split('_', 1)[0]!
  return /^\d+$/.test(value) ? value : ''
}

export function userId(user: Node | undefined): string {
  const value = String(user?.pk ?? user?.id ?? '')
  return /^\d+$/.test(value) ? value : ''
}

const sameAuthor = (a: Node | undefined, b: Node | undefined) =>
  !!userId(a?.user) && userId(a?.user) === userId(b?.user)

function handleOf(user: Node | undefined): string | undefined {
  const name = typeof user?.username === 'string' ? user.username : ''
  return handlePattern.test(name) ? name : undefined
}

/** A post's own page, under its author's handle where known. */
export function postLink(post: Node): string {
  return postURL(String(post.code ?? post.shortcode), handleOf(post.user))
}

const shortcodeOf = (post: Node) => {
  const code = post.code ?? post.shortcode
  return typeof code === 'string' && /^[\w-]{1,20}$/.test(code) ? code : ''
}

// ---------------------------------------------------------------- accounts

/**
 * Whether the account shows the Instagram account it is linked to: on
 * Threads, `show_text_post_app_badge` puts the Instagram link on the
 * profile (to the account of the same username); a Threads-only account,
 * or one that hides it, has it false.
 */
function instagramLinked(user: Node): boolean | undefined {
  const value = user.show_text_post_app_badge
  return typeof value === 'boolean' ? value : undefined
}

function profileData(user: Node): Node {
  const metadata: Node = {}
  const bio = textAndFacetsFromThreadsPost({
    caption: { text: user.biography },
    text_post_app_info: user.text_app_biography
      ? { text_fragments: user.text_app_biography.text_fragments }
      : undefined,
  }).text.trim()
  if (bio) metadata.description = bio
  const priv = user.text_post_app_is_private
  if (typeof priv === 'boolean') metadata.protected = priv
  if (typeof user.is_verified === 'boolean')
    metadata.verified = user.is_verified
  const followers = count(user.follower_count)
  if (followers !== undefined) metadata.followers = followers
  const following = count(user.following_count)
  if (following !== undefined) metadata.following = following
  const link = Array.isArray(user.bio_links)
    ? user.bio_links.map((l: Node) => text(l?.url)).find(Boolean)
    : text(user.external_url)
  if (link) metadata.url = link
  const linked = instagramLinked(user)
  if (linked !== undefined) metadata.instagram_linked = linked
  return {
    username: user.username,
    name: text(user.full_name) ?? user.username,
    metadata,
  }
}

function avatarOf(user: Node): string | undefined {
  const versions = Array.isArray(user.hd_profile_pic_versions)
    ? user.hd_profile_pic_versions.filter((v: Node) => text(v?.url))
    : []
  const widest = versions.toSorted(
    (a: Node, b: Node) => (Number(b.width) || 0) - (Number(a.width) || 0),
  )[0]
  return (
    text(widest?.url) ??
    text(user.hd_profile_pic_url_info?.url) ??
    text(user.profile_pic_url)
  )
}

// The avatar's file, not its signed address, which changes on every read.
const avatarKey = (url: string) => {
  try {
    return `threads:avatar:${new URL(url).pathname}`
  } catch {
    return `threads:avatar:${url}`
  }
}

/**
 * An account in the graph, once per account: its key. `full` writes what
 * the record says of it; otherwise a reference (the author of a quoted
 * post, a mention) names it only.
 */
export function attachProfile(
  result: FetchResponse,
  user: Node | undefined,
  key?: string,
  contextOnly = true,
  full = true,
): string | undefined {
  const id = userId(user)
  if (!id || !handleOf(user)) return
  const graph = result.graph!
  const found = graph.entities.find(
    (e) => e.type === 'threads.profile' && e.externalId === id,
  )
  if (found) return found.key
  const data = full
    ? profileData(user!)
    : {
        username: user!.username,
        name: text(user!.full_name) ?? user!.username,
        metadata: {},
      }
  const entity = Entity.fromPartial({
    key: key ?? `profile_${graph.entities.length}`,
    type: 'threads.profile',
    externalId: id,
    contextOnly,
  })
  const avatar = full ? avatarOf(user!) : undefined
  if (avatar) {
    data.avatar_url = avatar
    entity.resourceIndices.push(result.resources.length)
    result.resources.push(
      Resource.fromPartial({
        url: avatar,
        kind: 'image',
        purpose: 'avatar',
        immutableKey: avatarKey(avatar),
        thumbnailUrl: avatarThumbnail(user!, avatar),
      }),
    )
  }
  entity.dataJson = Buffer.from(JSON.stringify(data))
  graph.entities.push(entity)
  return entity.key
}

export function profileResult(
  user: Node,
  requested: string,
  visibility: Visibility,
): FetchResponse {
  const id = userId(user)
  if (!id || !handleOf(user))
    throw new ProviderError(status.UNAVAILABLE, 'Threads 账号资料无效')
  if (/^\d+$/.test(requested) && requested !== id)
    throw new ProviderError(status.UNAVAILABLE, 'Threads 返回了另一个账号')
  const result = FetchResponse.fromPartial({
    externalId: requested,
    adapterVersion: version,
    visibility,
    textKind: 'profile',
    authorName: text(user.full_name) ?? user.username,
    graph: { root: 'author' },
  })
  attachProfile(result, user, 'author', false)
  const data = JSON.parse(
    Buffer.from(result.graph!.entities[0]!.dataJson).toString(),
  )
  result.text = data.metadata.description ?? ''
  result.summary = `${result.authorName}：${result.text || `@${user.username}`}`
  result.canonicalTarget = ResolveResponse.fromPartial({
    url: profileURL(user.username),
    platform: 'threads',
    kind: 'profile',
    externalId: id,
    refreshOnSubmit: true,
    collection: true,
  })
  attachMentions(
    result,
    'author',
    user.text_app_biography
      ? {
          text_post_app_info: {
            text_fragments: user.text_app_biography.text_fragments,
          },
        }
      : undefined,
    false,
  )
  return result
}

// ------------------------------------------------------------------- posts

const slides = (post: Node): Node[] =>
  Array.isArray(post.carousel_media) && post.carousel_media.length
    ? post.carousel_media
    : [post]

function bestImage(node: Node) {
  const candidates = (node.image_versions2?.candidates ?? []).filter(
    (c: Node) => text(c?.url),
  )
  return candidates.toSorted(
    (a: Node, b: Node) =>
      (Number(b.width) * Number(b.height) || 0) -
      (Number(a.width) * Number(a.height) || 0),
  )[0] as Node | undefined
}

/** The post's own media, in order, and what they tag. */
function attachMedia(
  result: FetchResponse,
  post: Node,
  entity: Entity,
  requested: string,
): PhotoTags[] {
  const tags: PhotoTags[] = []
  const spoiler = post.text_post_app_info?.is_spoiler_media === true
  let expected = 0
  for (const [index, slide] of slides(post).entries()) {
    if (!slide || typeof slide !== 'object') continue
    const video = Array.isArray(slide.video_versions)
      ? slide.video_versions.find((v: Node) => text(v?.url))
      : undefined
    const image = bestImage(slide)
    // A text post has no media: neither a video nor an image.
    if (!video && !image) {
      if (slides(post).length > 1) expected++
      continue
    }
    expected++
    const kind = video ? 'video' : 'image'
    const url = video ? video.url : image!.url
    const width =
      Number(video?.width) ||
      Number(slide.original_width) ||
      Number(image?.width) ||
      0
    const height =
      Number(video?.height) ||
      Number(slide.original_height) ||
      Number(image?.height) ||
      0
    const users = slide.usertags?.in
    if (kind === 'image' && Array.isArray(users)) {
      const tagged = taggedUsers(
        users.map((entry: Node) => entry?.user),
        'instagram',
      )
      if (tagged.length)
        tags.push({ position: result.resources.length, users: tagged })
    }
    const id = postId(slide) || `${requested}:${index}`
    entity.resourceIndices.push(result.resources.length)
    result.resources.push(
      Resource.fromPartial({
        url,
        kind,
        width,
        height,
        thumbnailUrl: mediaThumbnail(slide, kind, { url, width, height }),
        immutableKey: `threads:media:${id}:${kind}`,
        altText: text(slide.accessibility_caption) ?? '',
        sensitive: spoiler,
      }),
    )
  }
  if (entity.resourceIndices.length < expected) {
    result.incomplete = true
    result.warnings.push('部分 Threads 图片或视频未提供可下载地址。')
  }
  return tags
}

/** Threads wraps outbound links in `l.threads.com/?u=<address>`. */
function unwrap(url: string): string {
  try {
    const parsed = new URL(url)
    const inner = parsed.searchParams.get('u')
    if (
      /^l\.threads\.(?:com|net)$/.test(parsed.hostname) &&
      inner &&
      URL.canParse(inner)
    )
      return inner
  } catch {
    // As given.
  }
  return url
}

function postData(post: Node): Node {
  const info = post.text_post_app_info ?? {}
  const data: Node = { text: textAndFacetsFromThreadsPost(post).text }
  const code = shortcodeOf(post)
  if (code) data.shortcode = code
  const published = timestamp(post.taken_at ?? post.taken_at_timestamp)
  if (published) data.published_at = published
  const tag = info.tag_header
  if (text(tag?.display_name))
    data.topic = {
      name: tag.display_name,
      ...(text(tag.id) ? { id: tag.id } : {}),
    }
  const card = info.link_preview_attachment
  if (text(card?.url)) {
    data.link_preview = {
      url: unwrap(card.url),
      ...(text(card.display_url) ? { site_name: card.display_url } : {}),
      ...(text(card.title) ? { title: card.title } : {}),
    }
  }
  const counts: [string, unknown][] = [
    ['replies', info.direct_reply_count],
    ['reposts', info.repost_count ?? info.reshare_count],
    ['quotes', info.quote_count],
  ]
  // Hidden like counts read as 0, which they are not.
  if (post.like_and_view_counts_disabled !== true)
    counts.push(['likes', post.like_count])
  for (const [key, value] of counts) {
    const n = count(value)
    if (n !== undefined) data[key] = n
  }
  return data
}

export function addRelation(
  result: FetchResponse,
  source: string,
  target: string,
  type: string,
): void {
  const relations = result.graph!.relations
  if (
    relations.every(
      (r) => r.source !== source || r.target !== target || r.type !== type,
    )
  )
    relations.push({ source, target, type })
}

function addTarget(result: FetchResponse, target: Partial<RelatedTarget>) {
  if (result.relatedTargets.every((t) => t.url !== target.url))
    result.relatedTargets.push(RelatedTarget.fromPartial(target))
}

/**
 * Point `source` at another post by reference (`relation`), with its
 * author, and capture that post on its own: its content belongs to its
 * own collection.
 */
export function referencePost(
  result: FetchResponse,
  source: string,
  post: Node,
  relation: string,
  extra: Partial<RelatedTarget> = {},
): string | undefined {
  const id = postId(post)
  const code = shortcodeOf(post)
  if (!id || !code || id === result.externalId) return
  const graph = result.graph!
  let entity = graph.entities.find(
    (e) => e.type === 'threads.post' && e.externalId === id,
  )
  if (!entity) {
    const data: Node = { text: '', shortcode: code }
    const published = timestamp(post.taken_at)
    if (published) data.published_at = published
    entity = Entity.fromPartial({
      key: `post_${graph.entities.length}`,
      type: 'threads.post',
      externalId: id,
      contextOnly: true,
      dataJson: Buffer.from(JSON.stringify(data)),
    })
    graph.entities.push(entity)
    const author = attachProfile(result, post.user, undefined, true, false)
    if (author) addRelation(result, entity.key, author, 'authored_by')
  }
  addRelation(result, source, entity.key, relation)
  addTarget(result, { url: postLink(post), refreshAfterSeconds: 60, ...extra })
  return entity.key
}

/**
 * Accounts the text mentions, by the ids its fragments carry. Captured
 * on their own only for an explicit capture, as on Instagram.
 */
export function attachMentions(
  result: FetchResponse,
  source: string,
  post: Node | undefined,
  capture: boolean,
): void {
  const fragments = post?.text_post_app_info?.text_fragments?.fragments
  if (!Array.isArray(fragments)) return
  let n = 0
  for (const fragment of fragments) {
    const user = fragment?.mention_fragment?.mentioned_user
    if (fragment?.fragment_type !== 'mention' || !user || n >= 20) continue
    const key = attachProfile(result, user, undefined, true, false)
    if (!key || key === result.graph!.root) continue
    n++
    addRelation(result, source, key, 'mentions')
    if (capture)
      addTarget(result, {
        url: profileURL(user.username),
        refreshAfterSeconds: 3600,
      })
  }
}

/**
 * The author's own thread around a post: the posts directly above it that
 * the author wrote, each replying to the one before, and the author's
 * continuation below it.
 */
export function ownThread(page: PostPage): { before: Node[]; after: Node[] } {
  const before: Node[] = []
  for (let i = page.above.length - 1; i >= 0; i--) {
    if (!sameAuthor(page.above[i], page.post)) break
    before.unshift(page.above[i]!)
  }
  const after: Node[] = []
  for (const post of page.continuation) {
    if (!sameAuthor(post, page.post)) break
    after.push(post)
  }
  return {
    before: before.slice(-MAX_THREAD),
    after: after.slice(0, MAX_THREAD),
  }
}

export interface PostOptions {
  /** An explicit capture: mentioned accounts are captured too. */
  explicit: boolean
  provider: string
}

export function postResult(
  page: PostPage,
  requested: string,
  visibility: Visibility,
  options: PostOptions,
): FetchResponse {
  const { post } = page
  if (postId(post) !== requested)
    throw new ProviderError(status.UNAVAILABLE, 'Threads 返回了另一条动态')
  const info = post.text_post_app_info ?? {}
  if (info.is_post_unavailable === true) throw gone('原帖已删除')
  const user = post.user ?? {}
  const data = postData(post)
  const result = FetchResponse.fromPartial({
    externalId: requested,
    adapterVersion: version,
    visibility,
    text: data.text,
    textKind: 'post_text',
    publishedAt: data.published_at ?? '',
    authorName: text(user.full_name) ?? text(user.username) ?? '',
    providerId: options.provider,
    textSource: options.provider,
    graph: { root: 'post' },
  })
  const entity = Entity.fromPartial({
    key: 'post',
    type: 'threads.post',
    externalId: requested,
  })
  result.graph!.entities.push(entity)
  const tags = attachMedia(result, post, entity, requested)
  if (tags.length) data.photo_tags = tags
  entity.dataJson = Buffer.from(JSON.stringify(data))
  const author = attachProfile(result, user, 'author')
  if (author) {
    addRelation(result, 'post', author, 'authored_by')
    addTarget(result, {
      url: profileURL(user.username),
      refreshAfterSeconds: 60,
    })
  }
  const share = info.share_info ?? {}
  if (share.quoted_post)
    referencePost(result, 'post', share.quoted_post, 'quoted')
  if (share.reposted_post)
    referencePost(result, 'post', share.reposted_post, 'reposted')
  // The author's thread is part of the post: captured with it whatever
  // the options say of quotes (`postType: 'thread'`).
  const thread = ownThread(page)
  for (const item of [...thread.before, ...thread.after])
    referencePost(result, 'post', item, 'thread', { postType: 'thread' })
  attachMentions(result, 'post', post, options.explicit)
  result.summary = [result.authorName, data.text].filter(Boolean).join('：')
  return result
}

// --------------------------------------------------------------- timelines

export interface Listed {
  /** The post the row lists: the original, for a repost. */
  post: Node
  /** Its author's posts that follow it in the row. */
  continuation: Node[]
  /** When the row's post appeared on the timeline. */
  listedAt: string
  pinned: boolean
  repost: boolean
}

/** What one timeline row lists: its first post by the account. */
export function listedRow(row: Node[], owner: string): Listed | undefined {
  const index = row.findIndex((post) => userId(post?.user) === owner)
  const first = row[index]
  if (!first) return
  const info = first.text_post_app_info ?? {}
  const original = info.share_info?.reposted_post
  const listedAt = timestamp(first.taken_at)
  const pinned = info.pinned_post_info?.is_pinned_to_profile === true
  if (original && postId(original))
    return { post: original, continuation: [], listedAt, pinned, repost: true }
  const continuation: Node[] = []
  for (const post of row.slice(index + 1)) {
    if (userId(post?.user) !== owner) break
    continuation.push(post)
  }
  return { post: first, continuation, listedAt, pinned, repost: false }
}

export function mediaTypes(post: Node): string[] {
  return [
    ...new Set(
      slides(post).flatMap((slide) =>
        slide?.video_versions?.length
          ? ['video']
          : bestImage(slide ?? {})
            ? ['image']
            : [],
      ),
    ),
  ]
}

export function postType(listed: Listed): string {
  if (listed.repost) return 'repost'
  return listed.post.text_post_app_info?.share_info?.quoted_post
    ? 'quote'
    : 'post'
}
