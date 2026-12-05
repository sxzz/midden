import { and, eq } from 'drizzle-orm'
import { knownAccount } from '#capture/identity.ts'
import { collections, library } from '#db/schema.ts'
import { isAppError } from '#errors.ts'
import { allowedOrigins } from '#http/origins.ts'
import { getCollection } from '#library/read.ts'
import { listShares, openShare } from '#library/shares.ts'
import { sees, type Principal } from '#users/principal.ts'
import { appURL, startParam } from './links.ts'
import { deliveryParts, sendableAssets, withOversized } from './parts.ts'
import {
  collectionMessage,
  messageAssets,
  miniAppButton,
  rendered,
  type Rendered,
} from './presentation.ts'
import { richMessage } from './rich.ts'
import {
  description,
  isRefused,
  replyParameters,
  RICH_TEXT,
  sendText,
  type TextTarget,
} from './send.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { CollectionView } from '#library/views.ts'
import type { Media } from './media.ts'
import type { Api } from 'grammy'

// A post or account of the library as a Telegram message, outside of a
// capture: an inline result (inline.ts), and the preview of a midden link
// someone posts in a group. What it shows is the capture result's message;
// its way back to midden is the public link when there is one, which
// anyone may open, else the Mini App.

export interface PreviewContext {
  ctx: AccountsContext
  /** The web app's address (`WEB_APP_URL`), which public links are under. */
  webAppUrl?: string
  /** The bot's username while the Mini App can sign in. */
  miniApp?: string
}

/** A link to midden: a collection's page, or a public link (`/s/<slug>`). */
export type MiddenLink =
  { collection: string } | { slug: string; collection?: string }

const UUID = String.raw`[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}`
// The page's own path or one under it (`/history`), after the app's base.
const SHARE_PATH = new RegExp(
  String.raw`/s/([\w-]+)(?:/collection/(${UUID}))?(?:/[\w/-]*)?$`,
  'i',
)
const COLLECTION_PATH = new RegExp(
  String.raw`/collection/(${UUID})(?:/[\w/-]*)?$`,
  'i',
)
const START = new RegExp(`^c_(${UUID})$`, 'i')

/**
 * What a link names in midden: under one of the web app's origins (as
 * Settings -> Domains lists them), or the bot's Mini App link to a
 * collection (`t.me/<bot>?startapp=c_<id>`).
 */
export function middenLink(
  raw: string,
  origins: readonly string[],
  bot?: string,
): MiddenLink | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (
    bot &&
    url.hostname.toLowerCase() === 't.me' &&
    url.pathname.toLowerCase() === `/${bot.toLowerCase()}`
  ) {
    const id = START.exec(url.searchParams.get('startapp') ?? '')?.[1]
    return id ? { collection: id.toLowerCase() } : undefined
  }
  if (!origins.includes(url.origin)) return undefined
  const share = SHARE_PATH.exec(url.pathname)
  if (share)
    return {
      slug: share[1]!,
      ...(share[2] ? { collection: share[2].toLowerCase() } : {}),
    }
  const id = COLLECTION_PATH.exec(url.pathname)?.[1]
  return id ? { collection: id.toLowerCase() } : undefined
}

/** The origins midden's links may have: the web app's and those added. */
export const middenOrigins = (p: PreviewContext): string[] =>
  allowedOrigins(p.ctx.db, p.webAppUrl)

/**
 * The saved collection a link shows, if `principal` may see it: any link
 * that is live and public, or a collection's page for someone who sees the
 * whole library (the web app's own rule).
 */
export function linkedCollection(
  p: PreviewContext,
  link: MiddenLink,
  principal: Principal,
): string | undefined {
  const { db } = p.ctx
  if ('slug' in link) {
    let share: ReturnType<typeof openShare>
    try {
      share = openShare(db, link.slug)
    } catch (error) {
      if (isAppError(error)) return undefined
      throw error
    }
    if (link.collection)
      return share.scope.contains([link.collection]).size
        ? link.collection
        : undefined
    return share.target === 'collection' ? share.target_id : undefined
  }
  if (!sees(principal).wholeLibrary) return undefined
  return savedCollection(p, link.collection)
}

function savedCollection(p: PreviewContext, id: string): string | undefined {
  try {
    getCollection(p.ctx, id)
    return id
  } catch (error) {
    if (isAppError(error)) return undefined
    throw error
  }
}

/** The saved collection a platform's link is, as the library knows it. */
export function collectionOfURL(
  p: PreviewContext,
  raw: string,
): string | undefined {
  const { db, platforms } = p.ctx
  let resolved: ReturnType<typeof platforms.resolve>
  try {
    resolved = platforms.resolve(raw)
  } catch (error) {
    if (isAppError(error)) return undefined
    throw error
  }
  const { platform } = resolved
  let { target } = resolved
  // A profile named by its handle is stored under its account's id.
  if (!target.externalId) {
    const known = knownAccount(
      db,
      platform.description.adapterId,
      target.handle!,
    )
    if (!known || !platform.identity) return undefined
    target = platform.identity.target(known)
  }
  return db
    .select({ id: collections.id })
    .from(collections)
    .innerJoin(library, eq(library.collectionId, collections.id))
    .where(
      and(
        eq(collections.platform, target.platform),
        eq(collections.kind, target.kind),
        eq(collections.objectScope, target.objectScope),
        eq(collections.externalId, target.externalId),
      ),
    )
    .get()?.id
}

/**
 * A live public link that shows the collection: its own, else one of a
 * folder or an account that lists it, at the collection's page there.
 */
export function publicLink(p: PreviewContext, id: string): string | undefined {
  if (!p.webAppUrl) return undefined
  const shares = listShares(p.ctx.db, id)
  const own = shares.find(
    (share) => share.target === 'collection' && share.target_id === id,
  )
  if (own) return appURL(p.webAppUrl, `/s/${own.slug}`).href
  const [other] = shares
  return other
    ? appURL(p.webAppUrl, `/s/${other.slug}/collection/${id}`).href
    : undefined
}

/**
 * A collection as a message: the capture result's text and its link to the
 * original, then its public link, or the Mini App where there is none.
 */
export function previewMessage(
  p: PreviewContext,
  view: CollectionView,
): Rendered & { keyboard: NonNullable<Rendered['keyboard']> } {
  const message = collectionMessage(view, 'complete', {
    platform: p.ctx.platforms.nameOf(view.url),
  })
  const share = publicLink(p, view.id)
  // One row: the original beside the way into midden.
  const keyboard = [
    [
      ...message.keyboard.flat(),
      ...(share
        ? [{ text: '打开公开页面', url: share }]
        : miniAppButton(
            p.miniApp,
            '在小程序中打开',
            startParam.collection(view.id),
          ).flat()),
    ],
  ]
  return { ...rendered(message.sections!, keyboard), keyboard }
}

/** At most this many previews for one message. */
export const PREVIEWS = 3

/** What the poster alone is told of a link nobody can be shown. */
export const UNSEEN = '这个链接的内容不存在、已不再公开，或你没有权限查看。'

export interface GroupPreview {
  api: Api
  media: Media
  chatId: string
  /** The message with the links, which the previews reply to. */
  messageId: number
  /** Who posted it. */
  from: number
  principal: Principal
}

/**
 * Preview midden links posted in a group: each collection the poster may
 * see, as replies everyone sees, laid out as a capture's result is: one
 * rich message (photos and videos, text, buttons under it) where it fits,
 * else in parts (`deliveryParts`: media first, the text and buttons
 * last); the others get one note for the poster alone, which Telegram
 * takes from a bot that is the group's admin, else nobody sees it.
 */
export async function previewInGroup(
  p: PreviewContext,
  g: GroupPreview,
  links: readonly MiddenLink[],
): Promise<void> {
  const { logger } = p.ctx
  const ids = new Set<string>()
  let unseen = false
  for (const link of links) {
    const id = linkedCollection(p, link, g.principal)
    if (id) ids.add(id)
    else unseen = true
  }
  const target: TextTarget = { chatId: g.chatId, replyTo: g.messageId }
  for (const id of [...ids].slice(0, PREVIEWS)) {
    const view = getCollection(p.ctx, id)
    const message = previewMessage(p, view)
    const keyboard = { inline_keyboard: message.keyboard }
    const { assets, oversized } = sendableAssets(messageAssets(view))
    const sections = withOversized(message.sections!, oversized)
    const media = assets.length ? g.media.richMedia(assets) : undefined
    if (media && rendered(sections).text.length <= RICH_TEXT)
      try {
        const sent = await g.api.sendRichMessage(
          g.chatId,
          richMessage(sections, media.blocks),
          { ...replyParameters(target), reply_markup: keyboard },
        )
        media.learn(sent)
        continue
      } catch (error) {
        if (!isRefused(error)) throw error
        logger.warn(
          { description: description(error) },
          'telegram refused a preview with media; sending it in parts',
        )
      }
    for (const part of deliveryParts(sections, assets)) {
      if (part.kind === 'media')
        await (part.assets.length === 1
          ? g.media.sendItem(target, part.assets[0]!)
          : g.media.sendAlbum(target, part.assets))
      else if (part.kind === 'captioned')
        await g.media.sendItem(target, part.asset, { ...part, keyboard })
      else {
        // The text whole, rich or else plain, rather than its plain parts.
        await sendText(g.api, target, rendered(sections, message.keyboard), {
          logger,
        })
        break
      }
    }
  }
  if (unseen)
    await sendText(
      g.api,
      { ...target, ephemeral: { receiverId: g.from } },
      { text: UNSEEN, entities: [] },
      { logger },
    ).catch((error: unknown) => {
      if (!isRefused(error)) throw error
      logger.debug(
        { description: description(error) },
        'telegram refused an ephemeral note on a link; nobody is told',
      )
    })
}
