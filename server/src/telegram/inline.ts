import { eq } from 'drizzle-orm'
import { assets } from '#db/schema.ts'
import { isAppError } from '#errors.ts'
import { collectionOfLink, isLink } from '#library/link-lookup.ts'
import { listCollections } from '#library/list.ts'
import { getCollection } from '#library/read.ts'
import {
  REMOTE_IMAGES,
  type AssetView,
  type CollectionView,
} from '#library/views.ts'
import { listThumbnail } from '#platforms/x/thumbnails.ts'
import { OWNER_LIMITS, QueryError } from '#query/ast.ts'
import { compileQuery } from '#query/compile.ts'
import {
  OVERSIZED,
  OVERSIZED_LIVE,
  sendableAssets,
  VIDEO_FAILED,
  VIDEO_FAILED_LIVE,
  VIDEO_PENDING,
} from './parts.ts'
import {
  authorEntity,
  avatarOf,
  isProfile,
  messageAssets,
  profileHead,
  root,
} from './presentation.ts'
import {
  middenOrigins,
  previewMessage,
  type PreviewContext,
} from './previews.ts'
import { richMessage } from './rich.ts'
import { RICH_TEXT } from './send.ts'
import { clipEntities, prefix, validEntities } from './text.ts'
import type { Principal } from '#users/principal.ts'
import type { Media, RichMedia, Sendable } from './media.ts'
import type { InlineQueryResult, InputRichMessageContent } from 'grammy/types'

// Inline mode (`@<bot> <words>` in any chat): a bound person's library, as
// the web app's search finds it, sent as the posts and accounts themselves.

/** A handful: the inline list is a short one, with no further pages. */
export const INLINE_RESULTS = 5
/**
 * Seconds Telegram keeps an answer, for its asker alone: short, as the
 * library changes under a search.
 */
export const INLINE_CACHE = 30
/**
 * How long an inline answer waits for an article's post to be found, in
 * ms (`postLink`); past it, the link is looked up as it is.
 */
export const INLINE_ARTICLE = 3000
/**
 * Ends the id of a result sent without media it could carry: chosen, it
 * gets them (`chosenResult`). The id is what Telegram hands back, so even
 * an answer it kept says what went out, and a plain one, never marked,
 * is left as it is.
 */
const ADD_MEDIA = ':media'
/** What the input field shows after the bot's name. */
export const INLINE_PLACEHOLDER = '链接或搜索词'
/** Offered to someone the bot does not know: their chat with the bot. */
export const BIND_BUTTON = { text: '先绑定Telegram', start_parameter: 'bind' }

export const TITLE = 64
const DESCRIPTION = 100
/** A plain message's limit, for when Telegram refuses the rich one. */
const PLAIN = 4096

/**
 * The collections an inline query asks for: the one a midden link or a
 * platform's link names, as the web app's search box finds it
 * (`collectionOfLink`), else what the words find as its search would (the
 * same query language, the asker's own notes and tags, `sort:` included),
 * in the web's default order without words (`defaultOrder`).
 */
export function inlineCollections(
  p: PreviewContext & { bot?: string },
  principal: Principal,
  text: string,
): string[] {
  const query = text.trim()
  const { ctx } = p
  if (isLink(query)) {
    const id = collectionOfLink(
      {
        db: ctx.db,
        platforms: ctx.platforms,
        origins: middenOrigins(p),
        ...(p.bot ? { bot: p.bot } : {}),
      },
      principal,
      query,
    )
    return id ? [id] : []
  }
  let compiled: ReturnType<typeof compileQuery>
  try {
    compiled = query
      ? compileQuery(query, {
          db: ctx.db,
          types: ctx.platforms.types(),
          principal,
          kind: 'all',
          filter: {},
          scoped: true,
          limits: OWNER_LIMITS,
        })
      : undefined
  } catch (error) {
    // Half-typed words are no error to show here: nothing found yet.
    if (error instanceof QueryError || isAppError(error)) return []
    throw error
  }
  if (compiled?.contradiction) return []
  // A `sort:` the list cannot take is left out quietly (`sortIgnored`).
  const filter = { ...compiled?.filter }
  if (!filter.sort && !filter.q?.trim()) filter.sort = defaultOrder(ctx, filter)
  return listCollections(
    ctx,
    filter,
    undefined,
    undefined,
    INLINE_RESULTS,
    compiled?.extra,
  ).items.map((view) => view.id)
}

/**
 * The web app's order of a list without words (`listSort`): accounts
 * alone by when they were saved, anything with posts by when it was
 * published, as the posts tab, the default, is.
 */
function defaultOrder(
  ctx: PreviewContext['ctx'],
  filter: { entityType?: string },
): string {
  const accounts = ctx.platforms.types().accounts
  const types = filter.entityType?.split(',') ?? []
  return types.length && types.every((t) => accounts.includes(t))
    ? 'saved'
    : 'published'
}

export function cut(value: string, max: number): string {
  const chars = [...value]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value
}

/** A post's date in its list entry, in the server's time zone (`TZ`). */
const DAY = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
})

/** What a post without text has: 「3张图片、1个视频」. */
function mediaSummary(view: CollectionView): string {
  const media = view.assets.filter((a) => !a.purpose)
  const images = media.filter((a) => a.kind === 'image').length
  const videos = media.filter((a) => a.kind === 'video').length
  return [images && `${images}张图片`, videos && `${videos}个视频`]
    .filter(Boolean)
    .join('、')
}

/**
 * How a collection reads in Telegram's list of inline results, where an
 * account and a post must tell apart at a glance: an account is
 * 「名称 @用户名 · X账号」 over its bio; a post 「作者：第一行」 over its
 * date and the rest of its text (or what media it has).
 */
export function inlineListing(
  view: CollectionView,
  platform: string | undefined,
): { title: string; description?: string } {
  if (isProfile(view)) {
    const { name, username, bio } = profileHead(view)
    const who = [name, username && `@${username}`].filter(Boolean).join(' ')
    const kind = `${platform ?? ''}账号`
    return {
      title: cut(who ? `${who} · ${kind}` : kind, TITLE),
      ...(bio
        ? { description: cut(bio.replaceAll(/\s+/g, ' '), DESCRIPTION) }
        : {}),
    }
  }
  const author = view.author_name?.trim() ?? ''
  const [first = '', ...rest] = view.text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const line = first || mediaSummary(view)
  const title = author && line ? `${author}：${line}` : author || line || '动态'
  const date = view.published_at ? DAY.format(new Date(view.published_at)) : ''
  const more = first ? rest.join(' ') : ''
  const description = [date, more].filter(Boolean).join(' · ')
  return {
    title: cut(title, TITLE),
    ...(description ? { description: cut(description, DESCRIPTION) } : {}),
  }
}

/**
 * An address Telegram's servers can fetch: absolute and https. This
 * server's own media links (`/media/…`) are relative, signed to expire, and
 * may sit on a network Telegram cannot reach, so they are never one.
 */
function fetchable(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * An image of the media Telegram can fetch, as small as there is one, as
 * the list loads slowly with originals of several MB: X's own small JPEG
 * (its thumbnails here are WebP), else the public media domain's thumbnail
 * (R2) or the platform's still; only then a full image, there or on the
 * platform, or an account image's address on a platform whose addresses
 * keep working (`REMOTE_IMAGES`), which a saved one keeps in the database.
 */
function imageURL(
  p: PreviewContext,
  asset: AssetView,
  platform: string,
): string | undefined {
  const image = asset.kind === 'image'
  const small = (value: string | undefined) =>
    value ? fetchable(listThumbnail(value)) : undefined
  const own = () =>
    asset.purpose === 'avatar' && image && REMOTE_IMAGES.has(platform)
      ? p.ctx.db
          .select({ url: assets.sourceUrl })
          .from(assets)
          .where(eq(assets.id, asset.id))
          .get()?.url
      : undefined
  const still = asset.platform?.poster
  return (
    small(still ?? (image ? asset.platform?.url : undefined)) ??
    fetchable(asset.thumbnail_url) ??
    fetchable(still) ??
    small(asset.remote_url) ??
    small(own()) ??
    (image ? fetchable(asset.platform?.url) : undefined) ??
    (image ? fetchable(asset.url) : undefined) ??
    fetchable(asset.remote_url) ??
    fetchable(own())
  )
}

/**
 * The picture by a result: an account's avatar; a post's first image (a
 * video's still), else its author's avatar. None where Telegram could not
 * fetch one.
 */
export function inlineThumbnail(
  p: PreviewContext,
  view: CollectionView,
): string | undefined {
  const platform = root(view)?.type.split('.', 1)[0] ?? ''
  if (isProfile(view)) {
    const avatar = avatarOf(root(view))
    return avatar && imageURL(p, avatar, platform)
  }
  for (const asset of view.assets) {
    if (asset.purpose || asset.state === 'unavailable') continue
    if (asset.kind !== 'image' && asset.kind !== 'video') continue
    const url = imageURL(p, asset, platform)
    if (url) return url
  }
  const avatar = avatarOf(authorEntity(view))
  return avatar && imageURL(p, avatar, platform)
}

/** A collection as an inline result: its message, and its media. */
export interface InlineEntry {
  /** The result's id: the collection's, or a link preview's (`p:<id>`). */
  id: string
  view: CollectionView
  message: ReturnType<typeof previewMessage>
  /** What Telegram can take of the media its message opens with. */
  media: AssetView[]
  /** Those within its text (an article's images, `RichMedia.inText`). */
  inText: AssetView[]
  /** How many of its media are too large for Telegram, left out. */
  oversized: number
  /** A link previewed, whose media are on its platform alone. */
  live?: boolean
}

/** All of an entry's media, those it opens with first. */
export const entryMedia = (entry: InlineEntry): AssetView[] => [
  ...entry.media,
  ...entry.inText,
]

export function inlineEntries(
  p: PreviewContext,
  ids: readonly string[],
): InlineEntry[] {
  return ids.map((id) => {
    const view = getCollection(p.ctx, id)
    const message = previewMessage(p, view)
    const { assets, oversized } = sendableAssets(messageAssets(view))
    return {
      id,
      view,
      message,
      media: assets,
      inText: message.inText ?? [],
      oversized,
    }
  })
}

/** The media of the results that go as rich messages. */
export function richEntryMedia(entries: readonly InlineEntry[]): AssetView[][] {
  return entries
    .filter((e) => e.message.text.length <= RICH_TEXT)
    .map(entryMedia)
}

const richResult = (
  message: InlineEntry['message'],
  media: Pick<RichMedia, 'blocks' | 'inText'> | undefined,
  notes: readonly string[] = [],
) =>
  richMessage(
    [...message.sections!, ...notes.map((text) => ({ text }))],
    media?.blocks,
    media?.inText,
  ) as InputRichMessageContent['rich_message']

/** The media of an entry Telegram has no file id of yet. */
function lacking(media: Media, entry: InlineEntry): Set<Sendable> {
  return new Set(media.missing(entryMedia(entry))?.map((m) => m.asset))
}

/**
 * The videos of an entry Telegram has no file id of yet, which a chosen
 * result waits for (`ADD_MEDIA`).
 */
export function lackingVideos(media: Media, entry: InlineEntry): Sendable[] {
  return (media.missing(entryMedia(entry)) ?? [])
    .filter((m) => m.kind === 'video')
    .map((m) => m.asset)
}

/**
 * What a result's message ends with: a note for each medium too large for
 * Telegram, then, for videos it lacks, that they are on their way or, once
 * `settled`, why each did not come. Photos lacking go without a word, as
 * they come at once or not at all.
 */
function notes(media: Media, entry: InlineEntry, settled: boolean): string[] {
  const oversized = entry.live ? OVERSIZED_LIVE : OVERSIZED
  const out = Array.from<string>({ length: entry.oversized }).fill(oversized)
  const videos = lackingVideos(media, entry)
  if (!videos.length) return out
  if (!settled) return [...out, VIDEO_PENDING]
  const failed = entry.live ? VIDEO_FAILED_LIVE : VIDEO_FAILED
  return [
    ...out,
    ...videos.map((video) => (media.tooLarge(video) ? oversized : failed)),
  ]
}

/** An inline result's buttons, under its message. */
export const inlineKeyboard = (entry: Pick<InlineEntry, 'message'>) => ({
  inline_keyboard: entry.message.keyboard,
})

/**
 * The results for these collections: each one's message, rich or, once
 * Telegram refused that, plain; either with its buttons under it, without
 * which `chosen_inline_result` names no message. A rich one has the media
 * Telegram already has, all of them or none, as an inline answer can
 * upload nothing; one without them is marked to get them once chosen, and
 * says its videos are on their way. Once `settled` (what could be uploaded
 * was), a rich one has the media Telegram has, and says why each video
 * left out is.
 */
export function inlineResults(
  p: PreviewContext,
  media: Media,
  entries: readonly InlineEntry[],
  rich: boolean,
  settled = false,
): InlineQueryResult[] {
  return entries.map((entry): InlineQueryResult => {
    const { id, view, message, media: assets, inText } = entry
    const thumbnail = inlineThumbnail(p, view)
    const common = {
      type: 'article' as const,
      // Never shown; Telegram's handle on the result.
      id,
      ...inlineListing(view, p.ctx.platforms.nameOf(view.url)),
      ...(thumbnail ? { thumbnail_url: thumbnail } : {}),
      reply_markup: inlineKeyboard({ message }),
    }
    if (rich && message.text.length <= RICH_TEXT) {
      const left = settled ? lacking(media, entry) : undefined
      const has = (asset: AssetView) => !left?.has(asset)
      // Its media are file ids alone (`uploaded`): nothing to upload.
      const shown = media.richMedia(assets.filter(has), {
        uploaded: true,
        inText: inText.filter(has),
      })
      // Media within the text are left out while Telegram lacks some.
      const later =
        !settled &&
        (!shown || shown.inText.length < inText.length) &&
        !!media.missing(entryMedia(entry))?.length
      return {
        ...common,
        ...(later ? { id: `${id}${ADD_MEDIA}` } : {}),
        input_message_content: {
          rich_message: richResult(
            message,
            shown,
            notes(media, entry, settled),
          ),
        },
      }
    }
    const text =
      message.text.length > PLAIN ? prefix(message.text, PLAIN) : message.text
    return {
      ...common,
      input_message_content: {
        message_text: text,
        entities: validEntities(
          text,
          clipEntities(message.entities, 0, text.length),
        ),
        link_preview_options: { is_disabled: true },
      },
    }
  })
}

/**
 * The collection (or link preview, `p:<id>`) a chosen result is, and
 * whether it awaits its media.
 */
export function chosenResult(resultId: string): {
  id: string
  addMedia: boolean
} {
  const addMedia = resultId.endsWith(ADD_MEDIA)
  return {
    id: addMedia ? resultId.slice(0, -ADD_MEDIA.length) : resultId,
    addMedia,
  }
}

/**
 * A rich result as it reads with its media, now that Telegram has them:
 * the same message, its media first by file id, as an inline message is
 * edited with no upload. None while some still lack one.
 */
export function withInlineMedia(
  media: Media,
  entry: InlineEntry,
): InputRichMessageContent['rich_message'] | undefined {
  if (entry.message.text.length > RICH_TEXT) return undefined
  const shown = media.richMedia(entry.media, {
    uploaded: true,
    inText: entry.inText,
  })
  return shown && richResult(entry.message, shown, notes(media, entry, true))
}
