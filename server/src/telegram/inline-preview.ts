import { setTimeout as sleep } from 'node:timers/promises'
import { safeError } from '#capture/errors.ts'
import {
  loadPreview,
  recentPreview,
  requestPreview,
  type LinkPreview,
} from '#capture/preview.ts'
import { isAppError } from '#errors.ts'
import { chosenResult, cut, TITLE, type InlineEntry } from './inline.ts'
import { sendableAssets } from './parts.ts'
import { messageAssets } from './presentation.ts'
import {
  livePreviewMessage,
  previewKeyboard,
  previewView,
  type PreviewContext,
} from './previews.ts'
import type { Executor } from '#db/client.ts'
import type { Sender } from './commands.ts'
import type { InlineQueryResult } from 'grammy/types'

// Inline mode for a platform's link the library does not have: previewed
// as /p previews it (`link_previews`), nothing saved, with the same
// keyboard (原帖, 收藏). An inline answer must come within seconds, so it
// waits for the preview only a moment; past that, a placeholder goes, and
// the message is filled in once sent (`chosen_inline_result`).

/** How long an inline answer waits for a preview, in ms. */
export const INLINE_PREVIEW_WAIT = 2500
/** How long a placeholder sent waits for its preview, in ms. */
export const CHOSEN_PREVIEW_WAIT = 45_000
/** How often a preview is looked at while it is fetched, in ms. */
const POLL = 100
/** Previews one person may have fetched in `WINDOW`; the admin is not counted. */
export const INLINE_PREVIEWS = 20
const WINDOW = 10 * 60_000
/** Said in place of results when a person asked for too many. */
export const INLINE_BUSY = '预览太频繁，请稍后再试。'

/** A preview whose content is no longer kept (`PREVIEW_PAYLOAD_KEEP`). */
export const PREVIEW_GONE = '这个预览已过期，请重新发送链接。'

/** Result ids: a preview's `p:<id>`; a placeholder ends in `FILL`. */
const PREFIX = 'p:'
const FILL = ':fill'

/** The preview a chosen result is, if it is one. */
export function chosenPreview(
  resultId: string,
): { previewId: string; fill: boolean; addMedia: boolean } | undefined {
  if (!resultId.startsWith(PREFIX)) return undefined
  const fill = resultId.endsWith(FILL)
  const { id, addMedia } = chosenResult(
    fill ? resultId.slice(0, -FILL.length) : resultId,
  )
  return { previewId: id.slice(PREFIX.length), fill, addMedia }
}

/**
 * Each person's previews fetched in inline mode, in this process: every
 * keystroke is a query, and a link typed out in full is a fetch.
 */
export class InlinePreviewLimits {
  readonly #fetched = new Map<string, number[]>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  #recent(who: string): number[] {
    const since = this.#now() - WINDOW
    const recent = (this.#fetched.get(who) ?? []).filter((at) => at > since)
    if (recent.length) this.#fetched.set(who, recent)
    else this.#fetched.delete(who)
    return recent
  }

  room(who: string): boolean {
    return this.#recent(who).length < INLINE_PREVIEWS
  }

  count(who: string): void {
    this.#fetched.set(who, [...this.#recent(who), this.#now()])
  }
}

/**
 * A fetched preview as an inline result's entry, of `view` where its media
 * were measured (`Media.measure`); none once its content is pruned.
 */
export function previewEntry(
  p: PreviewContext,
  row: LinkPreview,
  view = previewView(p, row),
): InlineEntry | undefined {
  if (!view) return undefined
  const message = livePreviewMessage(
    p,
    view,
    row.payload?.incomplete ? 'partial' : 'complete',
    row.id,
  )
  const { assets, oversized } = sendableAssets(messageAssets(view))
  return {
    id: `${PREFIX}${row.id}`,
    view,
    message,
    media: assets,
    inText: message.inText ?? [],
    oversized,
    live: true,
  }
}

/**
 * What goes while the preview is fetched: the link with the preview's
 * keyboard, which also makes Telegram name the message once sent.
 */
export function placeholderResult(
  p: PreviewContext,
  row: LinkPreview,
): InlineQueryResult {
  return {
    type: 'article',
    id: `${PREFIX}${row.id}${FILL}`,
    title: cut(`预览：${row.input}`, TITLE),
    description: '选中后补全',
    input_message_content: {
      message_text: row.input,
      link_preview_options: { is_disabled: true },
    },
    reply_markup: { inline_keyboard: previewKeyboard(p, row) },
  }
}

/** The preview once it is no longer fetched, or as it is after `ms`. */
export async function settledPreview(
  db: Executor,
  id: string,
  ms: number,
  signal?: AbortSignal,
): Promise<LinkPreview | undefined> {
  const end = Date.now() + ms
  for (;;) {
    const row = loadPreview(db, id)
    if (row?.state !== 'queued' || Date.now() >= end) return row
    await sleep(POLL, undefined, { signal })
  }
}

export type InlinePreview =
  | { entry: InlineEntry }
  | { placeholder: InlineQueryResult }
  | { refused: string }

/**
 * A link the platforms take, as an inline answer: its preview if it comes
 * within `INLINE_PREVIEW_WAIT`, else a placeholder, or why there is none.
 * Undefined for a link no platform takes.
 */
export async function inlinePreview(
  p: PreviewContext,
  input: { url: string; sender: Sender; limits: InlinePreviewLimits },
): Promise<InlinePreview | undefined> {
  const { ctx } = p
  const { sender, limits } = input
  try {
    ctx.platforms.resolve(input.url)
  } catch {
    return undefined
  }
  const admin = sender.role === 'admin'
  // Only a fetch counts: one of the last day is reused.
  const fetches = !admin && !recentPreview(ctx, input.url)
  if (fetches && !limits.room(sender.userId)) return { refused: INLINE_BUSY }
  let row: LinkPreview
  try {
    row = requestPreview(ctx, {
      url: input.url,
      userId: sender.userId,
      admin,
    })
  } catch (error) {
    return { refused: isAppError(error) ? error.message : safeError(error) }
  }
  if (fetches) limits.count(sender.userId)
  const settled = await settledPreview(ctx.db, row.id, INLINE_PREVIEW_WAIT)
  if (!settled || settled.state === 'queued')
    return { placeholder: placeholderResult(p, row) }
  if (settled.state === 'failed') return { refused: settled.error ?? '' }
  const entry = previewEntry(p, settled)
  return entry ? { entry } : { refused: PREVIEW_GONE }
}
