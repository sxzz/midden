import { cacheKey, mediaKey } from '#capture/media-key.ts'
import { mediaSize, reuseKey } from '#capture/media-reuse.ts'
import { allowedOrigins } from '#http/origins.ts'
import { linkedCollection, type MiddenLink } from '#library/link-lookup.ts'
import { getCollection } from '#library/read.ts'
import { listShares } from '#library/shares.ts'
import {
  applyMetrics,
  hydrate,
  type AssetView,
  type CollectionView,
} from '#library/views.ts'
import { appURL, miniAppLink, startParam } from './links.ts'
import {
  MAX_UPLOAD,
  type Media,
  type RemoteMedia,
  type Sendable,
} from './media.ts'
import { deliveryParts, sendableAssets, withOversized } from './parts.ts'
import {
  collectionMessage,
  hostLabel,
  messageAssets,
  miniAppButton,
  rendered,
  type CollectionMessage,
  type Keyboard,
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
import type { LinkPreview } from '#capture/preview.ts'
import type { Principal } from '#users/principal.ts'
import type { Api } from 'grammy'
import type { InlineKeyboardButton } from 'grammy/types'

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
  // Escaped: Bot API buttons and entities take URLs, not IRIs.
  const at = (share: { slug: string }) => `/s/${encodeURIComponent(share.slug)}`
  if (own) return appURL(p.webAppUrl, at(own)).href
  const [other] = shares
  return other
    ? appURL(p.webAppUrl, `${at(other)}/collection/${id}`).href
    : undefined
}

/**
 * A collection as a message: the capture result's text and its link to the
 * original, then its public link, or the Mini App where there is none.
 */
export function previewMessage(
  p: PreviewContext,
  view: CollectionView,
): Rendered & Pick<CollectionMessage, 'keyboard' | 'inText'> {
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
  return {
    ...rendered(message.sections!, keyboard),
    keyboard,
    ...(message.inText && { inText: message.inText }),
  }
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
    const media = g.media.richMedia(assets, { inText: message.inText })
    if (media && rendered(sections).text.length <= RICH_TEXT)
      try {
        const sent = await g.api.sendRichMessage(
          g.chatId,
          richMessage(sections, media.blocks, media.inText),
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

// --- Links previewed, not saved ---------------------------------------------

/**
 * What a remote medium's address suggests it is, enough for how Telegram
 * shows it (`representation`): a video is an MP4 (X's GIFs are too), an
 * image a JPEG unless its name says otherwise.
 */
function remoteMime(kind: string, url: string): string | undefined {
  if (kind === 'video') return 'video/mp4'
  if (kind !== 'image') return undefined
  const path = URL.parse(url)?.pathname.toLowerCase() ?? ''
  if (path.endsWith('.png')) return 'image/png'
  if (path.endsWith('.webp')) return 'image/webp'
  if (path.endsWith('.gif')) return 'image/gif'
  return 'image/jpeg'
}

/** A platform's own video, opened by it (`RemoteMedia.open`). */
const platformVideo = (asset: AssetView): asset is AssetView & Sendable =>
  asset.kind === 'video' &&
  asset.state === 'ready' &&
  !!(asset as Sendable).remote?.open

/**
 * The platform videos of a link previewed that go after its message, in
 * place of their covers: those Telegram has no file of and may take.
 */
export function lateVideos(media: Media, view: CollectionView): AssetView[] {
  return view.assets.filter(
    (asset) =>
      platformVideo(asset) &&
      !!asset.thumbnail_url &&
      asset.size <= MAX_UPLOAD &&
      !media.known(asset),
  )
}

/**
 * The view with a cover in place of each of `waiting` (its still, as a
 * photo from the platform), and before each video too large for Telegram,
 * which is left out with a note (`withOversized`): something to see of
 * every video.
 */
export function withCovers(
  view: CollectionView,
  waiting: readonly AssetView[] = [],
): CollectionView {
  const assets = view.assets.flatMap((asset) => {
    if (!platformVideo(asset) || !asset.thumbnail_url) return [asset]
    const cover = {
      ...asset,
      kind: 'image',
      mime: 'image/jpeg',
      size: 0,
      remote: { url: asset.thumbnail_url, reuseKey: '' },
    }
    if (waiting.includes(asset)) return [cover]
    return asset.size > MAX_UPLOAD ? [cover, asset] : [asset]
  })
  return { ...view, assets }
}

/**
 * A link previewed (`capture/preview.ts`) as a collection, for the
 * messages a saved one has: its media on the platform's servers, each to
 * be streamed to Telegram (`RemoteMedia`), those only the platform hands
 * out opened by it where anyone may read them (Bilibili's videos). Those
 * read through an account (a Telegram channel's) are left out, and
 * so is what the platform says cannot be had. Undefined once what was
 * fetched is no longer kept.
 */
export function previewView(
  p: PreviewContext,
  row: LinkPreview,
): CollectionView | undefined {
  if (!row.payload) return undefined
  const { platforms } = p.ctx
  const platform = platforms.byId(row.adapterId)
  const { target } = platforms.resolve(row.url)
  const assets = (row.resources ?? []).map(
    (resource, position): AssetView & { remote?: RemoteMedia } => {
      // A platform's own medium is sent only where anyone may read it
      // (Bilibili's videos), not through an account (a Telegram channel's).
      const media = platform.media?.handles(resource.url)
        ? platform.media
        : undefined
      const own = !!media && !media.public
      const key = mediaKey(target.platform, resource)
      const { width, height } = mediaSize(resource)
      return {
        id: '',
        position,
        ...(resource.purpose ? { purpose: resource.purpose } : {}),
        state: resource.unavailable ? 'unavailable' : own ? 'skipped' : 'ready',
        ...(resource.altText ? { alt_text: resource.altText } : {}),
        sensitive: resource.sensitive,
        size: 0,
        kind: resource.kind,
        ...(own ? {} : { mime: remoteMime(resource.kind, resource.url) }),
        ...(width && height ? { width, height } : {}),
        ...(resource.thumbnailUrl
          ? { thumbnail_url: resource.thumbnailUrl }
          : {}),
        ...(own || resource.unavailable
          ? {}
          : {
              remote: {
                url: resource.url,
                reuseKey: reuseKey({
                  cacheKey: cacheKey(target.platform, resource, key),
                  mediaKey: key,
                }),
                ...(media
                  ? {
                      open: (signal: AbortSignal) =>
                        media.open({ url: resource.url }, signal),
                    }
                  : {}),
              },
            }),
      }
    },
  )
  const at = (row.fetchedAt ?? row.createdAt).toISOString()
  const view: CollectionView = {
    id: '',
    url: row.url,
    external_id: target.externalId,
    provider_id: row.providerId,
    revision_id: '',
    ...hydrate(row.payload, assets),
    observed_at: at,
    created_at: at,
  }
  applyMetrics(view.graph, row.payload.metrics)
  return view
}

/** The button that saves a link previewed, for whoever presses it. */
export const SAVE_PREVIEW = '/preview_save'
/** What a button that only says something does: nothing. */
const INERT = '/preview_saving'
export const savePreviewData = (id: string) => `${SAVE_PREVIEW} ${id}`

/**
 * A previewed link's own button: 「原帖」, or 「在 <平台> 查看」 for an
 * account; and whether its platform saves it (`Platform.previewOnly`).
 */
function sourceButton(
  p: PreviewContext,
  url: string,
): { button: InlineKeyboardButton; saves: boolean } {
  let collection = false
  let saves = true
  try {
    const { platform, target } = p.ctx.platforms.resolve(url)
    collection = target.collection
    saves = !platform.previewOnly
  } catch {
    // A link the platforms no longer resolve is still the original.
  }
  const text = collection ? hostLabel(p.ctx.platforms.nameOf(url)) : '原帖'
  return { button: { text, url }, saves }
}

/**
 * A link previewed's keyboard, one row: the original, and 「收藏」 to save
 * it, unless its platform is only previewed; 「收藏中…」 while that runs;
 * once saved, the way to it in midden (its public page, else the Mini App).
 */
export function previewKeyboard(
  p: PreviewContext,
  preview: { id: string; url: string },
  save?: 'saving' | { saved: string },
): Keyboard {
  const { button: source, saves } = sourceButton(p, preview.url)
  if (!save)
    return [
      [
        source,
        ...(saves
          ? [{ text: '收藏', callback_data: savePreviewData(preview.id) }]
          : []),
      ],
    ]
  if (save === 'saving')
    return [[source, { text: '收藏中…', callback_data: INERT }]]
  const share = publicLink(p, save.saved)
  return [
    [
      source,
      share
        ? { text: '打开公开页面', url: share }
        : p.miniApp
          ? {
              text: '已收藏 · 在小程序中打开',
              url: miniAppLink(p.miniApp, startParam.collection(save.saved)),
            }
          : { text: '已收藏', callback_data: INERT },
    ],
  ]
}

/**
 * A link previewed as a message: the text a capture's result has, its
 * media too large for Telegram to be seen on the platform, what was not
 * fetched said so; no way into midden, as nothing is saved, but the
 * button that saves it (`previewKeyboard`).
 */
export function livePreviewMessage(
  p: PreviewContext,
  view: CollectionView,
  state: 'complete' | 'partial',
  previewId: string,
): CollectionMessage {
  const platform = p.ctx.platforms.nameOf(view.url)
  const message = collectionMessage(view, state, { platform, live: true })
  return {
    ...message,
    keyboard: previewKeyboard(p, { id: previewId, url: view.url }),
  }
}
