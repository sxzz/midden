import { isAppError } from '#errors.ts'
import { listCollections } from '#library/list.ts'
import { getCollection } from '#library/read.ts'
import { OWNER_LIMITS, QueryError } from '#query/ast.ts'
import { compileQuery } from '#query/compile.ts'
import { sendableAssets } from './parts.ts'
import { messageAssets } from './presentation.ts'
import {
  collectionOfURL,
  linkedCollection,
  middenLink,
  middenOrigins,
  previewMessage,
  type PreviewContext,
} from './previews.ts'
import { richMessage } from './rich.ts'
import { RICH_TEXT } from './send.ts'
import { clipEntities, prefix, validEntities } from './text.ts'
import type { Principal } from '#users/principal.ts'
import type { Media } from './media.ts'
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
/** What the input field shows after the bot's name. */
export const INLINE_PLACEHOLDER = '链接或搜索词'
/** Offered to someone the bot does not know: their chat with the bot. */
export const BIND_BUTTON = { text: '先绑定Telegram', start_parameter: 'bind' }

/** A query that is one link and nothing else. */
const LINK = /^https?:\/\/\S+$/i
/** A post's first line is its author's name and a colon. */
const HEAD_COLON = /：$/
const TITLE = 64
const DESCRIPTION = 100
/** A plain message's limit, for when Telegram refuses the rich one. */
const PLAIN = 4096

/**
 * The collections an inline query asks for: the one a midden link or a
 * platform's link names, else what the words find as the web app's search
 * box would (the same query language, the asker's own notes and tags),
 * newest first without any.
 */
export function inlineCollections(
  p: PreviewContext & { bot?: string },
  principal: Principal,
  text: string,
): string[] {
  const query = text.trim()
  if (LINK.test(query)) {
    const link = middenLink(query, middenOrigins(p), p.bot)
    const id = link
      ? linkedCollection(p, link, principal)
      : collectionOfURL(p, query)
    return id ? [id] : []
  }
  const { ctx } = p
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
  return listCollections(
    ctx,
    compiled?.filter ?? {},
    undefined,
    undefined,
    INLINE_RESULTS,
    compiled?.extra,
  ).items.map((view) => view.id)
}

function cut(value: string, max: number): string {
  const chars = [...value]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : value
}

/**
 * The results for these collections: each one's message, rich (with the
 * media Telegram already has, as an inline result uploads nothing) or, once
 * Telegram refused that, plain with the buttons under it.
 */
export function inlineResults(
  p: PreviewContext,
  media: Media,
  ids: readonly string[],
  rich: boolean,
): InlineQueryResult[] {
  return ids.map((id): InlineQueryResult => {
    const view = getCollection(p.ctx, id)
    const message = previewMessage(p, view)
    const lines = message.text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const title = cut(lines[0]?.replace(HEAD_COLON, '') || '动态', TITLE)
    const rest = lines.slice(1).join(' ')
    const common = {
      type: 'article' as const,
      // Never shown; Telegram's handle on the result.
      id,
      title,
      ...(rest ? { description: cut(rest, DESCRIPTION) } : {}),
    }
    if (rich && message.text.length <= RICH_TEXT) {
      const shown = media.richMedia(
        sendableAssets(messageAssets(view)).assets,
        { uploaded: true },
      )
      return {
        ...common,
        input_message_content: {
          // Its media are file ids alone (`uploaded`): nothing to upload.
          rich_message: richMessage(
            message.sections!,
            message.keyboard,
            shown?.block,
          ) as InputRichMessageContent['rich_message'],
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
      reply_markup: { inline_keyboard: message.keyboard },
    }
  })
}
