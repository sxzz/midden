import { Buffer } from 'node:buffer'
import { isTombstone } from '@fxembed/atmosphere/helpers/tombstone'
import { graphQLOrchestrator } from '@fxembed/atmosphere/providers/twitter/graphql/orchestrator'
import { UserTweetsQuery } from '@fxembed/atmosphere/providers/twitter/graphql/queries'
import {
  getProfileStatusesTimelineInstructions,
  validateUserTweetsTimeline,
} from '@fxembed/atmosphere/providers/twitter/graphql/validators'
import { buildAPITwitterStatus } from '@fxembed/atmosphere/providers/twitter/processor'
import { processTimelineInstructions } from '@fxembed/atmosphere/providers/twitter/search'
import { pastCutoff, recordPinnedPosts } from '../listing.ts'
import {
  FetchResponse,
  RelatedTarget,
  Visibility,
  type SourceResponse,
} from '../protocol.ts'
import { status } from '../rpc.ts'
import { isSessionProxyError } from '../session-proxy.ts'
import { recovered, upstream } from '../upstream.ts'
import {
  buildableUnavailable,
  markUnavailable,
  unavailableMedia,
} from './availability.ts'
import {
  addRelation,
  attachEntities,
  attachMentions,
  attachProfileReference,
  postUpdatedAt,
} from './entities.ts'
import { postURL } from './links.ts'
import {
  profileRef,
  ProviderError,
  readJSON,
  responseError,
  sourceState,
  sourceStateKey,
  upstreamError,
} from './provider.ts'
import { accountTransport } from './session.ts'
import { bannerThumbnail } from './thumbnails.ts'
import {
  applyVerifications,
  publicVerification,
  statedVerifications,
} from './verification.ts'
import type { SessionCredential } from './credential.ts'
import type { TwitterBuildHost } from '@fxembed/atmosphere/providers/twitter/build-host'

/**
 * What a timeline showed of one listed post. The core hands it back to the
 * capture of that post, which then needs no request of its own.
 */
export type Prefetch =
  | { source: 'fxtwitter'; observed_at: string; source_url: string; post: any }
  | { source: 'x-session'; observed_at: string; source_url: string; node: any }
export function encodePrefetch(value: Prefetch): Buffer | undefined {
  const body = Buffer.from(JSON.stringify(value))
  return body.length <= 64 << 10 ? body : undefined
}
export function decodePrefetch(body: Uint8Array): Prefetch | undefined {
  if (!body.length) return
  try {
    const value = JSON.parse(Buffer.from(body).toString())
    return value && typeof value === 'object' ? value : undefined
  } catch {
    return
  }
}
// The listing carries only a stub of an article and says who reposted a post
// into the timeline, which the post's own response never does.
function publicPrefetch(post: any, sourceUrl: string): Buffer | undefined {
  if (post.article) return
  return encodePrefetch({
    source: 'fxtwitter',
    observed_at: new Date().toISOString(),
    source_url: sourceUrl,
    post: { ...post, reposted_by: null },
  })
}

export function normalizeProfile(
  user: any,
  requested: string,
  provider: string,
): FetchResponse {
  if (
    user?.type !== 'profile' ||
    typeof user.id !== 'string' ||
    !/^\d+$/.test(user.id) ||
    typeof user.screen_name !== 'string' ||
    typeof user.name !== 'string' ||
    requested !== user.id
  )
    throw new ProviderError(status.UNAVAILABLE, '平台返回的账号资料无效')
  const result = FetchResponse.fromPartial({
    externalId: requested,
    providerId: provider,
    adapterVersion: '0.4.0',
    textKind: 'profile',
    textSource: provider,
    visibility:
      provider === 'fxtwitter' || user.protected === false
        ? Visibility.VISIBILITY_PUBLIC
        : Visibility.VISIBILITY_PRIVATE,
    text: [`@${user.screen_name}`, user.description || '']
      .filter(Boolean)
      .join('\n'),
    summary: `${user.name || user.screen_name}：${user.description || `@${user.screen_name}`}`,
    canonicalTarget: {
      url: `https://x.com/i/user/${user.id}`,
      externalId: user.id,
      platform: 'x',
      kind: 'profile',
      refreshOnSubmit: true,
      collection: true,
    },
    publicSubjects: user.protected === false ? [profileRef(user.id)] : [],
  })
  // Reuse the public field projection; account-view fields remain exclusively in private raw responses.
  attachEntities(result, { author: user })
  result.graph!.root = 'author'
  result.graph!.entities = result.graph!.entities.filter(
    (e) => e.key === 'author',
  )
  result.graph!.relations = []
  result.relatedTargets = []
  const entity = result.graph!.entities[0]
  entity.contextOnly = false
  const data = JSON.parse(Buffer.from(entity.dataJson).toString())
  if (provider === 'fxtwitter') {
    data.metadata = { ...user }
    const verification = publicVerification(user.verification)
    if (verification) data.metadata.verification = verification
    else delete data.metadata.verification
  }
  for (const key of ['raw_description', 'birthday', 'about_account']) {
    // Public API fields are retained completely; the original account response is private.
    if (provider === 'fxtwitter' && user[key] !== undefined)
      data.metadata[key] = user[key]
  }
  entity.dataJson = Buffer.from(JSON.stringify(data))
  if (typeof user.banner_url === 'string' && user.banner_url) {
    const banner = bannerThumbnail(user.banner_url)
    entity.resourceIndices.push(result.resources.length)
    result.resources.push({
      url: user.banner_url,
      kind: 'image',
      purpose: 'banner',
      immutableKey: `x:banner:${user.banner_url}`,
      altText: '',
      sensitive: false,
      ...(banner ? { thumbnailUrl: banner } : {}),
    })
  }
  attachMentions(
    result,
    'author',
    user.description,
    user.raw_description?.facets,
  )
  return result
}

/** When and how a post sits on the timeline, if the source says more. */
export interface Listing {
  listedAt?: string
  pinned?: boolean
}

/**
 * The public API lists a repost as the original post, with its publication
 * time; when it was reposted is not given. Nor does it mark the pinned post,
 * which comes first on a page (on every page past the timeline's end), so
 * the first entry of each page may be pinned.
 */
function publicListing(post: any, publishedAt: string, index: number): Listing {
  return {
    listedAt: post.reposted_by ? '' : publishedAt,
    pinned: index === 0,
  }
}

export function attachTimeline(
  result: FetchResponse,
  timeline: any,
  prefetch?: (post: any) => Buffer | undefined,
  listing?: (post: any) => Listing | undefined,
  keep?: (post: any) => boolean,
): void {
  if (timeline?.code !== 200 || !Array.isArray(timeline.results))
    throw new ProviderError(status.UNAVAILABLE, '平台返回的时间线无效')
  const ids = new Map<string, RelatedTarget>()
  let statuses = 0
  for (const [index, post] of (timeline.results as any[]).entries()) {
    if (
      post?.type === 'status' &&
      typeof post.id === 'string' &&
      /^\d+$/.test(post.id)
    ) {
      statuses++
      if (keep && !keep(post)) continue
      const publishedAt = Number.isFinite(Date.parse(post.created_at))
        ? new Date(post.created_at).toISOString()
        : typeof post.created_timestamp === 'number'
          ? new Date(post.created_timestamp * 1000).toISOString()
          : ''
      const listed = listing
        ? listing(post)
        : publicListing(post, publishedAt, index)
      // A post listed twice keeps the first place; pinned there, it stays so.
      const pinned = !!listed?.pinned || !!ids.get(post.id)?.pinned
      ids.set(
        post.id,
        RelatedTarget.fromPartial({
          url: postURL(post.id),
          updatedAt: postUpdatedAt(post),
          publishedAt,
          listedAt: listed?.listedAt ?? '',
          pinned,
          mediaTypes: [
            ...new Set<string>(
              (
                post.media?.all ?? [
                  ...(post.media?.photos ?? []),
                  ...(post.media?.videos ?? []),
                ]
              )
                // Media X no longer serves is no media to filter by.
                .filter((media: any) => !media.unavailable)
                .map((media: any) =>
                  media.type === 'photo'
                    ? 'image'
                    : media.type === 'video' || media.type === 'gif'
                      ? 'video'
                      : '',
                )
                .filter(Boolean),
            ),
          ],
          postType: post.reposted_by ? 'repost' : post.quote ? 'quote' : 'post',
          prefetch: prefetch?.(post),
        }),
      )
      if (result.graph && post.reposted_by?.id) {
        const profile = attachProfileReference(result, post.reposted_by)
        let entity = result.graph.entities.find(
          (item) => item.type === 'x.post' && item.externalId === post.id,
        )
        if (!entity) {
          entity = {
            key: `timeline_${post.id}`,
            type: 'x.post',
            externalId: post.id,
            contextOnly: true,
            dataJson: Buffer.from(
              JSON.stringify({
                text: typeof post.text === 'string' ? post.text : '',
              }),
            ),
            resourceIndices: [],
          }
          result.graph.entities.push(entity)
        }
        if (profile) addRelation(result, profile, entity.key, 'reposted')
      }
    }
  }
  if (ids.size > 200)
    throw new ProviderError(status.RESOURCE_EXHAUSTED, '时间线超出单次翻页上限')
  // A page whose posts were all left out still goes on to the next one.
  result.nextPageCursor =
    statuses && typeof timeline.cursor?.bottom === 'string'
      ? timeline.cursor.bottom
      : ''
  const targets = new Map(
    result.relatedTargets.map((target) => [target.url, target]),
  )
  for (const target of ids.values()) targets.set(target.url, target)
  result.relatedTargets = [...targets.values()]
}

async function publicJSON(
  url: string,
  signal: AbortSignal,
  responses: SourceResponse[],
  fetcher: typeof fetch = fetch,
): Promise<any> {
  const response = await upstream(fetcher, url, {
    signal,
    headers: { Accept: 'application/json', 'User-Agent': 'Monitor/0.4' },
  })
  if (!response.ok) {
    const error = await upstreamError(response, 'profile')
    error.details.httpStatus = response.status
    throw error
  }
  const data = await readJSON(response, (body) =>
    responses.push({
      body,
      contentType: response.headers.get('content-type') ?? 'application/json',
      sourceUrl: url,
      visibility: Visibility.VISIBILITY_PUBLIC,
    }),
  )
  if (data?.code !== 200)
    throw responseError(
      typeof data?.code === 'number' ? data.code : 502,
      null,
      'profile',
      data?.reason,
    )
  return data
}
// A capture targets about 100 posts, five or six pages. The bound only stops
// a source that keeps handing out cursors from spending the account's quota.
export const maxTimelinePages = 15

// Keep whole upstream pages: the requested size is a target, never a truncation boundary.
export async function collectTimeline(
  result: FetchResponse,
  fetchPage: (cursor: string) => Promise<{
    timeline: any
    prefetch?: (post: any) => Buffer | undefined
    listing?: (post: any) => Listing | undefined
    /** Which listed posts to keep; the others still page on. */
    keep?: (post: any) => boolean
  }>,
  cursor = '',
  pageSize = 0,
  since = '',
): Promise<void> {
  const target = Math.min(pageSize || 100, 100)
  const targets = new Map(result.relatedTargets.map((t) => [t.url, t]))
  const visited = new Set<string>()
  const listed = new Set<string>()
  result.nextPageCursor = cursor
  let posts = 0
  while (posts < target) {
    if (visited.has(cursor)) {
      result.nextPageCursor = ''
      break
    }
    if (visited.size >= maxTimelinePages) {
      result.incomplete = true
      result.warnings.push('已达单次翻页上限。')
      break
    }
    visited.add(cursor)
    const page = FetchResponse.fromPartial({ graph: result.graph })
    // Advance the checkpoint only after successfully parsing the entire page.
    const { timeline, prefetch, listing, keep } = await fetchPage(cursor)
    attachTimeline(page, timeline, prefetch, listing, keep)
    for (const item of page.relatedTargets) targets.set(item.url, item)
    result.graph = page.graph
    result.relatedTargets = [...targets.values()]
    posts = result.relatedTargets.filter((item) =>
      item.url.includes('/status/'),
    ).length
    let fresh = false
    for (const post of timeline.results)
      if (typeof post?.id === 'string' && !listed.has(post.id)) {
        listed.add(post.id)
        fresh = true
      }
    const next = page.nextPageCursor
    // Past its end, UserTweets keeps returning a fresh cursor with only the
    // pinned post. A page listing no new post is the end of the timeline;
    // one whose new posts were all left out is not.
    result.nextPageCursor = visited.has(next) || !fresh ? '' : next
    if (!result.nextPageCursor) break
    // Past the date cutoff the rest is older still; the cursor stays, so a
    // later read can go on from here.
    if (since && pastCutoff(page.relatedTargets, since)) break
    cursor = result.nextPageCursor
  }
}

/**
 * The posts were not read to the end: the capture is incomplete and says
 * why in a few words; the logs get the rest (`recovered`). The core reads
 * the error (`interruption`) and, when it passes (a rate limit, a timeout),
 * reads the page again later instead of keeping this part.
 */
function interrupted(result: FetchResponse, error: unknown): void {
  // A rate limit met before any post was read: waiting loses nothing, so the
  // call fails and its job waits for the limit's end, then reads the posts
  // whole (`capture/rate-limits.ts`), rather than keeping the profile
  // without them.
  if (
    error instanceof ProviderError &&
    error.rateLimited &&
    result.relatedTargets.every((t) => !t.url.includes('/status/'))
  )
    throw error
  result.incomplete = true
  result.interrupted = true
  if (error instanceof Error) result.interruption = error
  const why =
    error instanceof ProviderError || isSessionProxyError(error)
      ? error.message.replace(/。$/, '')
      : error instanceof Error &&
          (error.name === 'TimeoutError' || error.name === 'AbortError')
        ? '请求超时'
        : ''
  result.warnings.push(why ? `动态获取中断：${why}。` : '动态获取中断。')
  recovered(error)
}

/**
 * A public timeline is read with replies (UserTweetsAndReplies), so the
 * account's replies are captured with its posts. That timeline also lists
 * the posts replied to, by others, which are left out: they are not the
 * account's. When it answers HTTP 500, as both timelines have done for
 * many requests since 2026-12-10 (FxEmbed/FxEmbed#2850), a read that
 * started at the top reads the plain timeline (UserTweets) from the top
 * instead: no replies, but the posts. Each timeline's cursors mean nothing
 * to the other, so they carry its prefix and a read resumed from one stays
 * on its timeline; a cursor from before has none and was the plain one's.
 */
const cursorPrefix = { replies: 'replies:', plain: 'plain:' }
const timelineDown = (error: unknown) =>
  error instanceof ProviderError && error.details.httpStatus === 500
/** The timeline with replies lists this post as the account's own. */
const ownListing = (post: any, userId: string) =>
  !!post.reposted_by || post.author?.id === userId

/**
 * The posts read are all the account has: as many as its profile counts
 * (`statuses`, X's count of its posts, replies and reposts, all of which
 * the timeline keeps), give or take a few. X's count runs a little off
 * the posts it lists (deleted or withheld ones, community posts), so a
 * small account whose posts are all newer than a date cutoff is read
 * whole. A read resumed from a cursor counts only its own posts, so it
 * passes only if they alone make up the count.
 */
function readsWholeTimeline(result: FetchResponse): boolean {
  const root = result.graph?.entities.find((e) => e.key === result.graph!.root)
  if (!root) return false
  const count = JSON.parse(Buffer.from(root.dataJson).toString()).metadata
    ?.statuses
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
    return false
  const posts = result.relatedTargets.filter((t) =>
    t.url.includes('/status/'),
  ).length
  return posts >= count - Math.max(3, Math.ceil(count * 0.05))
}

export async function fetchPublicTimeline(
  result: FetchResponse,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  cursor = '',
  pageSize = 0,
  since = '',
): Promise<void> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const userId = result.canonicalTarget!.externalId
  const count = Math.min(pageSize || 100, 100)
  let lastReplies = false
  const read = async (next: string, replies: boolean) => {
    const url = `https://api.fxtwitter.com/2/profile/id:${userId}/statuses?count=${count}${replies ? '&with_replies=1' : ''}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`
    const timeline = await publicJSON(
      url,
      signal,
      result.sourceResponses,
      fetcher,
    )
    return { url, timeline }
  }
  try {
    await collectTimeline(
      result,
      async (next) => {
        let replies = !next || next.startsWith(cursorPrefix.replies)
        for (const prefix of Object.values(cursorPrefix))
          if (next.startsWith(prefix)) next = next.slice(prefix.length)
        let page
        try {
          page = await read(next, replies)
        } catch (error) {
          if (!replies || cursor || !timelineDown(error)) throw error
          // Expected while it lasts, so it is not logged as an error.
          replies = false
          page = await read('', replies)
        }
        lastReplies = replies
        const { url, timeline } = page
        if (typeof timeline.cursor?.bottom === 'string')
          timeline.cursor.bottom =
            cursorPrefix[replies ? 'replies' : 'plain'] + timeline.cursor.bottom
        return {
          timeline,
          prefetch: (post: any) => publicPrefetch(post, url),
          ...(replies && { keep: (post: any) => ownListing(post, userId) }),
        }
      },
      cursor,
      pageSize,
      since,
    )
    // The timeline with replies ends well before the plain one for some
    // accounts, so its end is the timeline's only for a read of the latest
    // posts, or one that read every post the profile counts. A read for
    // older ones, or back to a date it did not reach, says it stopped;
    // reading again would not get further.
    if (
      lastReplies &&
      !result.nextPageCursor &&
      (cursor || (since && !pastCutoff(result.relatedTargets, since))) &&
      !readsWholeTimeline(result)
    )
      interrupted(
        result,
        new ProviderError(
          status.FAILED_PRECONDITION,
          'FxTwitter 带回复的时间线只能读到这里，更早的动态没有读到',
        ),
      )
  } catch (error) {
    interrupted(result, error)
  }
}

export async function fetchPublicProfile(
  id: string,
  expand: boolean,
  signal: AbortSignal,
  endpoint = 'https://api.fxtwitter.com/2/profile',
  fetcher: typeof fetch = fetch,
): Promise<FetchResponse> {
  const responses: SourceResponse[] = []
  const get = (url: string) => publicJSON(url, signal, responses, fetcher)
  let data: any
  try {
    // Always by id: by handle FxTwitter fails for some existing accounts.
    data = await get(
      `${endpoint}/${encodeURIComponent(`id:${id}`)}?about_account=1`,
    )
  } catch (error) {
    // Asked by its id, an account not found no longer exists (deactivated
    // or deleted).
    if (
      error instanceof ProviderError &&
      error.notFound &&
      !sourceState(error)
    ) {
      error.message = '账号已不存在'
      error.metadata.set(sourceStateKey, 'deleted')
    }
    throw error
  }
  const result = normalizeProfile(data.user, id, 'fxtwitter')
  if (expand) {
    try {
      attachTimeline(
        result,
        await get(`${endpoint}/id:${data.user.id}/statuses?count=100`),
      )
    } catch (error) {
      interrupted(result, error)
    }
  }
  result.sourceResponses = responses
  return result
}

// The raw node of a post, which an account's single-post response would carry
// too; a repost lists the reposted post's node. A public author's post is read
// from the public API like any public post, so it gets no prefetch here.
function sessionPrefetch(node: any, sourceUrl: string): Buffer | undefined {
  const author = (node?.tweet ?? node)?.core?.user_results?.result
  if ((author?.privacy?.protected ?? author?.legacy?.protected) !== true) return
  return encodePrefetch({
    source: 'x-session',
    observed_at: new Date().toISOString(),
    source_url: sourceUrl,
    node,
  })
}
interface TimelineNode {
  node: any
  /** Listed by a `TimelinePinEntry` instruction. */
  pinned: boolean
  promoted: boolean
}
function timelineNodes(instructions: any[]): TimelineNode[] {
  const nodes: TimelineNode[] = []
  const visit = (content: any, pinned: boolean) => {
    const item = content?.itemContent ?? content?.content ?? content
    if (item?.__typename === 'TimelineTweet' && item.tweet_results?.result)
      nodes.push({
        node: item.tweet_results.result,
        pinned,
        promoted: !!item.promotedMetadata,
      })
  }
  for (const instruction of instructions) {
    const pinned =
      (instruction?.type ?? instruction?.__typename) === 'TimelinePinEntry'
    for (const entry of instruction?.entries ??
      (instruction?.entry ? [instruction.entry] : [])) {
      visit(entry?.content, pinned)
      for (const item of entry?.content?.items ?? []) visit(item?.item, pinned)
    }
  }
  return nodes
}
function isoTime(value: unknown): string {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}
/**
 * Why a timeline page was not read. The orchestrator drops both the error
 * the account's transport threw (expired session, rate limit, a GraphQL
 * error) and an answer that is no timeline, so they are caught on the way:
 * the transport's error is the cause; otherwise the answer's `__typename`
 * (`UserUnavailable` for an account the capture account may not see) goes
 * to the logs.
 */
function timelineError(failure: unknown, answer: any): ProviderError {
  if (failure instanceof ProviderError) return failure
  if (failure instanceof Error) {
    const error = new ProviderError(
      status.UNAVAILABLE,
      failure.name === 'TimeoutError' || failure.name === 'AbortError'
        ? '请求超时'
        : '平台请求失败',
    )
    error.details.cause = failure.name
    return error
  }
  const error = new ProviderError(status.UNAVAILABLE, '平台返回的时间线无效')
  const typename = answer?.data?.user?.result?.__typename
  if (typeof typename === 'string') error.details.typename = typename
  return error
}
/** X answered that the capture account may not see this account. */
const userUnavailable = (error: unknown) =>
  error instanceof ProviderError && error.details.typename === 'UserUnavailable'
/**
 * What a capture of a protected account says when X does not show its posts
 * to the capture account. X does not tell whether the account does not
 * follow it, has a request pending or is blocked, so neither does this.
 */
export const protectedPostsNote =
  '私密账号，采集账号无权查看动态（未关注或请求未通过）'

// UserTweets lists posts in the same shape as the single-post response, so the
// raw nodes can stand in for it. ProfileTimeline uses another shape.
async function sessionTimelinePage(
  userId: string,
  count: number,
  cursor: string | null,
  host: TwitterBuildHost,
) {
  let failure: unknown
  let answer: unknown
  const proxy = host.twitterProxy!
  const response = await graphQLOrchestrator(
    {
      ...host,
      twitterProxy: {
        fetch: (input, init) =>
          proxy.fetch(input, init).catch((error: unknown) => {
            failure = error
            throw error
          }),
      },
    },
    [
      {
        key: 'tweets',
        required: true,
        methods: [
          {
            name: 'UserTweets',
            query: UserTweetsQuery,
            weight: 1,
            validator: (data) => {
              answer = data
              return validateUserTweetsTimeline(data)
            },
          },
        ],
        variables: { userId, count, cursor },
      },
    ],
  )
  if (!response.tweets?.success) throw timelineError(failure, answer)
  const instructions =
    getProfileStatusesTimelineInstructions(response.tweets.data) ?? []
  const results: any[] = []
  const nodes = new Map<string, any>()
  const listings = new Map<string, Listing>()
  // Read off the instruction, even when the post itself cannot be built.
  const pins: string[] = []
  for (const { node, pinned, promoted } of timelineNodes(instructions)) {
    const tweet = node.tweet ?? node
    if (pinned && /^\d+$/.test(tweet.rest_id ?? '')) pins.push(tweet.rest_id)
    // Read before Atmosphere builds (and mutates) the node.
    const unavailable = unavailableMedia(tweet)
    const verifications = statedVerifications(tweet)
    buildableUnavailable(tweet)
    const status: any = await buildAPITwitterStatus(
      host,
      tweet,
      undefined,
      null,
      false,
      false,
    ).catch((error: unknown) => {
      // Left out of the listing; its own capture would fail the same way.
      recovered(error)
      return null
    })
    if (!status || isTombstone(status) || status.status) continue
    markUnavailable(status, unavailable)
    applyVerifications(status, verifications)
    const original = tweet.legacy?.retweeted_status_result?.result ?? node
    if ((original.tweet ?? original).rest_id === status.id)
      nodes.set(status.id, original)
    // The listed tweet of a repost is the repost itself, so its time is when
    // it was reposted. A promoted one is out of order.
    if (!listings.has(status.id))
      listings.set(status.id, {
        listedAt: promoted ? '' : isoTime(tweet.legacy?.created_at),
        pinned,
      })
    results.push(status)
  }
  const bottom = processTimelineInstructions(instructions).cursors.find(
    (c) => c.cursorType === 'Bottom',
  )?.value
  return {
    timeline: { code: 200, results, cursor: { bottom } },
    nodes,
    listings,
    pins,
  }
}

/** The profile just fetched says the account is protected. */
function isProtected(result: FetchResponse): boolean {
  const root = result.graph?.entities.find((e) => e.key === result.graph!.root)
  return (
    !!root &&
    JSON.parse(Buffer.from(root.dataJson).toString()).metadata?.protected ===
      true
  )
}

export async function fetchSessionTimeline(
  result: FetchResponse,
  credential: SessionCredential,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  cursor = '',
  pageSize = 0,
  since = '',
): Promise<void> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const responses: SourceResponse[] = []
  const host: TwitterBuildHost = {
    t: (key) => key,
    twitterProxy: accountTransport(credential, signal, {
      target: 'profile',
      fetcher,
      responses,
    }),
    shouldTranscodeGif: () => false,
  }
  // The first page carries the pinned post as an instruction of its own,
  // whatever its size; without one nothing is pinned. Later pages cannot
  // tell, nor can a timeline that was not read.
  let pins: string[] | undefined
  try {
    await collectTimeline(
      result,
      async (next) => {
        const recorded = responses.length
        const page = await sessionTimelinePage(
          result.canonicalTarget!.externalId,
          Math.min(pageSize || 100, 100),
          next || null,
          host,
        )
        const { timeline, nodes, listings } = page
        if (!next) pins = page.pins
        const sourceUrl = responses.slice(recorded).at(-1)?.sourceUrl ?? ''
        return {
          timeline,
          prefetch: (post: any) =>
            sessionPrefetch(nodes.get(post.id), sourceUrl),
          listing: (post: any) => listings.get(post.id),
        }
      },
      cursor,
      pageSize,
      since,
    )
  } catch (error) {
    // A protected account the capture account may not see: nothing is
    // missing that it could read, so the capture is complete and says why
    // there are no posts. Read again once it may see them.
    if (
      userUnavailable(error) &&
      isProtected(result) &&
      result.relatedTargets.every((t) => !t.url.includes('/status/'))
    ) {
      result.warnings.push(protectedPostsNote)
      recovered(error)
    } else interrupted(result, error)
  }
  if (pins) recordPinnedPosts(result, pins)
  result.sourceResponses.push(...responses)
}
