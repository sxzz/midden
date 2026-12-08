import { Buffer } from 'node:buffer'
import { setTimeout as sleep } from 'node:timers/promises'
import { eq } from 'drizzle-orm'
import { connections, xArticlePosts } from '#db/schema.ts'
import { SnoozeError } from '#jobs/queue.ts'
import { traceUpstream } from '#platforms/upstream.ts'
import { adminId } from '#users/users.ts'
import { classifyFailure } from './errors.ts'
import { holdConnection } from './fetch.ts'
import { rateGate } from './rate-limits.ts'
import { selectedConnection } from './records.ts'
import { shortLinkTarget } from './short-links.ts'
import type { Articles, Platform } from '#platforms/platform.ts'
import type { CaptureContext } from './context.ts'

// An article's own link (X's `x.com/i/article/<id>`) names no post: the
// post that publishes it is asked of the platform once, through the
// account the admin selected for it (`adminAccount`), and kept (`x_article_posts`). Links
// are read as that post's wherever someone gives one (captures, Telegram,
// inline, the web's link lookup); without an account, or when the
// platform names no post, the link stays as it is, which the platform
// answers by asking for the post's link.

/** One lookup's limit, the wait for a busy account included. */
const LOOKUP_DEADLINE = 10_000
/** How often a busy account is looked at again. */
const BUSY_POLL = 250

/** Lookups under way, by article: a second asker waits for the first. */
const asking = new Map<string, Promise<string | undefined>>()

/** The post an article was found to be published by, if known. */
export function knownArticlePost(
  ctx: Pick<CaptureContext, 'db'>,
  articleId: string,
): string | undefined {
  return ctx.db
    .select({ postId: xArticlePosts.postId })
    .from(xArticlePosts)
    .where(eq(xArticlePosts.articleId, articleId))
    .get()?.postId
}

export interface PostLinkOptions {
  /**
   * False: only what is known, nothing asked of the platform through an
   * account. Short links, which need none, are expanded anyway.
   */
  ask?: boolean
  signal?: AbortSignal
}

/**
 * The link as the post it stands for: a short link, its target
 * (`short-links.ts`); an article's own link, the post's once known (asked
 * unless `ask` is false); any other link as it is.
 */
export async function postLink(
  ctx: CaptureContext,
  url: string,
  options: PostLinkOptions = {},
): Promise<string> {
  url = (await shortLinkTarget(ctx, url, options.signal)) ?? url
  for (const platform of ctx.platforms.all()) {
    const articles = platform.articles
    const id = articles?.idOf(url)
    if (!articles || !id) continue
    const post =
      knownArticlePost(ctx, id) ??
      (options.ask === false
        ? undefined
        : await lookUp(ctx, platform, articles, id, options.signal))
    return post ? articles.postURL(post) : url
  }
  return url
}

/** `postLink` for each, in order. */
export const postLinks = (
  ctx: CaptureContext,
  urls: readonly string[],
  options: PostLinkOptions = {},
): Promise<string[]> =>
  Promise.all(urls.map((url) => postLink(ctx, url, options)))

function lookUp(
  ctx: CaptureContext,
  platform: Platform,
  articles: Articles,
  id: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const key = `${platform.description.adapterId}:${id}`
  let lookup = asking.get(key)
  if (!lookup) {
    lookup = ask(ctx, platform, articles, id, signal).finally(() =>
      asking.delete(key),
    )
    asking.set(key, lookup)
  }
  return lookup
}

/**
 * The account the admin selected for the platform, else the first they
 * may use: there is no public way to ask, so not the public source even
 * where they chose it for captures.
 */
function adminAccount(
  ctx: CaptureContext,
  adapterId: string,
  providerId: string,
): { id: string; ref: string } | undefined {
  const id = selectedConnection(ctx.db, adapterId, adminId(ctx.db), false)
  const row = id
    ? ctx.db.select().from(connections).where(eq(connections.id, id)).get()
    : undefined
  return row?.state === 'ready' &&
    row.providerId === providerId &&
    row.credentialRef
    ? { id: row.id, ref: row.credentialRef }
    : undefined
}

/** Take the account once it is free, one request at a time, as captures do. */
async function hold(id: string, signal: AbortSignal): Promise<() => void> {
  for (;;) {
    try {
      return holdConnection(id)
    } catch (error) {
      if (!(error instanceof SnoozeError)) throw error
      await sleep(BUSY_POLL, undefined, { signal })
    }
  }
}

async function ask(
  ctx: CaptureContext,
  platform: Platform,
  articles: Articles,
  id: string,
  outer: AbortSignal | undefined,
): Promise<string | undefined> {
  const adapterId = platform.description.adapterId
  const logger = ctx.logger.child({ platform: adapterId, article: id })
  const connection = adminAccount(ctx, adapterId, articles.providerId)
  if (!connection) {
    logger.info('no account to find an article’s post with')
    return undefined
  }
  const signal = AbortSignal.any([
    ...(outer ? [outer] : []),
    AbortSignal.timeout(LOOKUP_DEADLINE),
  ])
  let release = () => {}
  try {
    release = await hold(connection.id, signal)
    const credential = {
      data: Buffer.from(ctx.openCredential(connection.ref)),
    }
    // A limited account is answered at once, with no request.
    const post = await traceUpstream(
      {
        logger,
        classify: (error) =>
          classifyFailure({ attempt: 1, maxAttempts: 1 }, error),
        gate: rateGate(ctx, connection.id),
      },
      () => articles.post(id, credential, signal),
    )
    if (!post) {
      logger.info('the platform named no post for an article')
      return undefined
    }
    ctx.db
      .insert(xArticlePosts)
      .values({ articleId: id, postId: post, addedAt: new Date() })
      .onConflictDoNothing()
      .run()
    return post
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'article’s post not found',
    )
    return undefined
  } finally {
    release()
  }
}
