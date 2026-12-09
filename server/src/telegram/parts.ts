import { ALBUM, representation } from './media.ts'
import { joinSections, type Section } from './rich.ts'
import { chunks, clipEntities, validEntities } from './text.ts'
import type { AssetView } from '#library/views.ts'
import type { MessageEntity } from 'grammy/types'

export const MAX_TELEGRAM_FILE = 50_000_000
/** A caption's limit, after entities parsing (Bot API). */
export const CAPTION = 1024
const TEXT = 3500

/**
 * A part of a result: media before the text, which comes last, either as
 * the caption of the last medium (with the keyboard) or as text messages.
 */
export type Part =
  /** One medium alone or an album, without caption or keyboard. */
  | { kind: 'media'; assets: AssetView[] }
  /** The last medium with the whole text as its caption, and the keyboard. */
  | {
      kind: 'captioned'
      asset: AssetView
      text: string
      entities: MessageEntity[]
    }
  /** A plain message's worth of the text; the last has the keyboard. */
  | { kind: 'text'; text: string; entities: MessageEntity[] }

function textParts(text: string, entities: MessageEntity[]): Part[] {
  if (!text) return []
  const out: Part[] = []
  let offset = 0
  for (const chunk of chunks(text, TEXT)) {
    out.push({
      kind: 'text',
      text: chunk,
      entities: clipEntities(entities, offset, chunk.length),
    })
    offset += chunk.length
  }
  return out
}

export const OVERSIZED = '文件超过 Telegram 大小限制，请在网页查看。'
/** The same for a link previewed, whose media are on its platform alone. */
export const OVERSIZED_LIVE = '文件超过 Telegram 大小限制，请在原帖查看。'
/** Said while a message's videos are still on their way to Telegram. */
export const VIDEO_PENDING = '正在获取视频…'
/** Said of a video that never got to Telegram. */
export const VIDEO_FAILED = '视频未能发送，请在网页查看。'
/** The same for a link previewed. */
export const VIDEO_FAILED_LIVE = '视频未能发送，请在原帖查看。'

/** The media Telegram can take, and whether some were too large for it. */
export function sendableAssets(assets: readonly AssetView[]): {
  assets: AssetView[]
  oversized: number
} {
  const ready = assets.filter((asset) => asset.state === 'ready')
  const fit = ready.filter((asset) => asset.size <= MAX_TELEGRAM_FILE)
  return { assets: fit, oversized: ready.length - fit.length }
}

/** A note for each of `count` media too large to send. */
export const oversizedNotes = (count: number, note = OVERSIZED): string[] =>
  Array.from<string>({ length: count }).fill(note)

/**
 * A message's sections with its notes (media too large, videos on their
 * way or not sent) after them, as one block: a line each, set apart from
 * what is above by an empty line (`Section.note`). Every message with
 * notes has them so.
 */
export function withNotes(
  sections: readonly Section[],
  notes: readonly string[],
): Section[] {
  return notes.length
    ? [...sections, { text: notes.join('\n'), note: true }]
    : [...sections]
}

/** A result's sections with a note for each medium too large to send. */
export function withOversized(
  sections: readonly Section[],
  oversized: number,
  note = OVERSIZED,
): Section[] {
  return withNotes(sections, oversizedNotes(oversized, note))
}

function inAlbums(assets: readonly AssetView[]): AssetView[][] {
  const out: AssetView[][] = []
  for (let i = 0; i < assets.length; i += ALBUM)
    out.push(assets.slice(i, i + ALBUM))
  return out
}

/**
 * Media as messages: albums of up to ten, photos and videos in theirs and
 * files (GIFs and WebM among them) in theirs, as Telegram mixes neither,
 * each kind in its order; an album of one is the medium alone.
 */
export function mediaGroups(assets: readonly AssetView[]): AssetView[][] {
  const files = (asset: AssetView) => representation(asset) === 'document'
  return [
    ...inAlbums(assets.filter((asset) => !files(asset))),
    ...inAlbums(assets.filter(files)),
  ]
}

/**
 * How a result goes out when it is no one rich message (files among its
 * media, too many or too large, too long a text, or refused), in as few
 * messages as it can: its media first,
 * the text last. A last medium that is alone (one in all, or what is left
 * after albums of ten) takes the text as its caption and the keyboard, when
 * the caption fits; otherwise the text follows in messages of its own.
 */
export function deliveryParts(
  sections: readonly Section[],
  assets: readonly AssetView[],
): Part[] {
  const groups = mediaGroups(assets)
  const media = groups.map((group): Part => ({ kind: 'media', assets: group }))
  const last = groups.at(-1)
  if (last?.length === 1) {
    const caption = joinSections(sections, { collapse: true })
    if (caption.text.length <= CAPTION)
      return [
        ...media.slice(0, -1),
        {
          kind: 'captioned',
          asset: last[0]!,
          text: caption.text,
          entities: validEntities(caption.text, caption.entities),
        },
      ]
  }
  const { text, entities } = joinSections(sections)
  return [...media, ...textParts(text, entities)]
}
