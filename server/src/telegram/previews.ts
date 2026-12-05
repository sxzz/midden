import { allowedOrigins } from '#http/origins.ts'
import { linkedCollection, type MiddenLink } from '#library/link-lookup.ts'
import { getCollection } from '#library/read.ts'
import { listShares } from '#library/shares.ts'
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
import type { Principal } from '#users/principal.ts'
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

/** The origins midden's links may have: the web app's and those added. */
export const middenOrigins = (p: PreviewContext): string[] =>
  allowedOrigins(p.ctx.db, p.webAppUrl)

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
    const id = linkedCollection(p.ctx.db, link, g.principal)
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
