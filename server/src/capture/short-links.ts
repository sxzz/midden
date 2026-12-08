import { eq } from 'drizzle-orm'
import { shortLinks } from '#db/schema.ts'
import { traceUpstream } from '#platforms/upstream.ts'
import { classifyFailure } from './errors.ts'
import type { Platform, ShortLinks } from '#platforms/platform.ts'
import type { CaptureContext } from './context.ts'

// A short link that says nothing until asked (Bilibili's `b23.tv/<code>`)
// is asked of its platform once and kept (`short_links`): links are read as
// its target wherever someone gives one (captures, Telegram, inline, the
// web's link lookup), through `postLink`. No account is used, so links
// from anyone are expanded (groups limit how many they preview). A target
// the platform does not capture, nowhere, or a failure leaves the link as
// it is, which the platform then refuses as a link it does not take; none
// of these is kept, so the next time asks again.

/** One expansion's limit. */
const EXPAND_DEADLINE = 10_000

/** Expansions under way, by short link: a second asker waits for the first. */
const asking = new Map<string, Promise<string | undefined>>()

/**
 * The link a short link leads to, known or asked of its platform; undefined
 * for a link that is no platform's short link, or one that leads nowhere
 * the platform captures.
 */
export async function shortLinkTarget(
  ctx: CaptureContext,
  url: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  for (const platform of ctx.platforms.all()) {
    const links = platform.shortLinks
    const normal = links?.normal(url)
    if (!links || !normal) continue
    const known = ctx.db
      .select({ target: shortLinks.target })
      .from(shortLinks)
      .where(eq(shortLinks.url, normal))
      .get()?.target
    if (known) return known
    let expansion = asking.get(normal)
    if (!expansion) {
      expansion = expand(ctx, platform, links, normal).finally(() =>
        asking.delete(normal),
      )
      asking.set(normal, expansion)
    }
    // A caller that cannot wait (inline) goes on without it; the expansion
    // still finishes and is kept for the next time.
    return await (signal
      ? Promise.race([expansion, aborted(signal)])
      : expansion)
  }
}

const aborted = (signal: AbortSignal) =>
  new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined)
    signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })

async function expand(
  ctx: CaptureContext,
  platform: Platform,
  links: ShortLinks,
  url: string,
): Promise<string | undefined> {
  const adapterId = platform.description.adapterId
  const logger = ctx.logger.child({ platform: adapterId })
  try {
    const target = await traceUpstream(
      {
        logger,
        classify: (error) =>
          classifyFailure({ attempt: 1, maxAttempts: 1 }, error),
      },
      () => links.expand(url, AbortSignal.timeout(EXPAND_DEADLINE)),
    )
    if (!target) {
      logger.info('a short link led nowhere')
      return undefined
    }
    // Only a link the platform itself captures stands for the short one.
    let resolved
    try {
      resolved = ctx.platforms.resolve(target)
    } catch {
      // Not a link of any platform's.
    }
    if (resolved?.platform !== platform) {
      logger.info('a short link led to a link the platform does not capture')
      return undefined
    }
    ctx.db
      .insert(shortLinks)
      .values({ url, target, addedAt: new Date() })
      .onConflictDoNothing()
      .run()
    return target
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      'short link not expanded',
    )
    return undefined
  }
}
