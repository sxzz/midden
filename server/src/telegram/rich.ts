import type {
  InputRichBlock,
  InputRichBlockParagraph,
  InputRichMessage,
  MessageEntity,
  RichText,
} from 'grammy/types'

// Rich messages (Bot API 10.x): the same content as a plain message, with
// secondary parts folded away. Their buttons stay an inline keyboard under
// the message, never `buttons` blocks in it, which Telegram renders poorly.

/**
 * A block of a section's own rich form: Telegram's, or media the message
 * shows within its text (`media` indexes the message's `inText` media),
 * left out when the message carries none of them.
 */
export type SectionBlock =
  InputRichBlock | { type: 'in_text'; media: number[]; caption?: string }

/**
 * A part of a message: a paragraph, or one collapsed under `summary` in a
 * rich message (in a plain one, it is a paragraph like the others).
 */
export interface Section {
  text: string
  entities?: MessageEntity[]
  summary?: string
  /**
   * Its rich form, in place of a paragraph of `text`: a plain message,
   * which cannot show it, has `text` alone, under no summary.
   */
  blocks?: SectionBlock[]
  /**
   * The message's notes (`withNotes`): in a rich message, set apart from
   * the paragraph above by an empty line within it, as paragraphs follow
   * each other with no space between.
   */
  note?: boolean
}

/**
 * The plain text of sections: paragraphs, a collapsed one under its summary
 * as a heading; entities moved along. With `collapse`, a collapsed one is
 * also an expandable quote, as a caption folds what a rich message would.
 */
export function joinSections(
  sections: readonly Section[],
  { collapse = false } = {},
): {
  text: string
  entities: MessageEntity[]
} {
  let text = ''
  const entities: MessageEntity[] = []
  for (const section of sections) {
    if (!section.text) continue
    if (text) text += '\n\n'
    const summary = section.blocks ? undefined : section.summary
    if (summary) text += `${summary}：\n`
    if (summary && collapse)
      entities.push({
        type: 'expandable_blockquote',
        offset: text.length,
        length: section.text.length,
      })
    for (const entity of section.entities ?? [])
      entities.push({ ...entity, offset: entity.offset + text.length })
    text += section.text
  }
  return { text, entities }
}

/** The plain text a block of `text` is, split at blank lines. */
export function sectionsOf(
  text: string,
  entities: readonly MessageEntity[] = [],
): Section[] {
  const sections: Section[] = []
  let start = 0
  for (const piece of text.split('\n\n')) {
    const end = start + piece.length
    if (piece)
      sections.push({
        text: piece,
        entities: entities
          .filter((e) => e.offset >= start && e.offset + e.length <= end)
          .map((e) => ({ ...e, offset: e.offset - start })),
      })
    start = end + 2
  }
  return sections
}

/**
 * Text with its entities as rich text. The bot's entities never overlap;
 * one that does is left out, as is one reaching outside the text.
 */
export function richText(
  text: string,
  entities: readonly MessageEntity[] = [],
): RichText {
  const out: RichText[] = []
  let at = 0
  for (const entity of entities.toSorted((a, b) => a.offset - b.offset)) {
    const end = entity.offset + entity.length
    if (entity.offset < at || end > text.length || entity.length <= 0) continue
    const inner = text.slice(entity.offset, end)
    const node = richNode(entity, inner)
    if (!node) continue
    if (entity.offset > at) out.push(text.slice(at, entity.offset))
    out.push(node)
    at = end
  }
  if (at < text.length) out.push(text.slice(at))
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : out
}

function richNode(entity: MessageEntity, text: string): RichText | undefined {
  switch (entity.type) {
    case 'text_link':
      return { type: 'url', text, url: entity.url }
    case 'code':
      return { type: 'code', text }
    case 'bold':
    case 'italic':
    case 'underline':
    case 'strikethrough':
    case 'spoiler':
      return { type: entity.type, text }
    default:
      // Plain: links, mentions and the like are found by Telegram itself.
      return text
  }
}

/** Media within the text: its blocks, one medium or a collage of them. */
function inTextBlock(
  block: Extract<SectionBlock, { type: 'in_text' }>,
  inText: readonly InputRichBlock[],
): InputRichBlock | undefined {
  const media = block.media.flatMap((at) => (inText[at] ? [inText[at]] : []))
  const caption = block.caption ? { caption: { text: block.caption } } : {}
  if (media.length > 1) return { type: 'collage', blocks: media, ...caption }
  const [one] = media
  return one && (one.type === 'photo' || one.type === 'video')
    ? { ...one, ...caption }
    : one
}

/**
 * A rich message of sections: its media first (a photo or video, or
 * collages), then each section a paragraph or a collapsed `details` block,
 * or its own blocks, with the media shown within them (`inText`).
 */
export function richMessage(
  sections: readonly Section[],
  media: readonly InputRichBlock[] = [],
  inText: readonly InputRichBlock[] = [],
): InputRichMessage & { blocks: InputRichBlock[] } {
  const blocks: InputRichBlock[] = [...media]
  // The paragraph the last section was, which notes join.
  let paragraph: InputRichBlockParagraph | undefined
  for (const section of sections) {
    const last = paragraph
    paragraph = undefined
    if (section.note && last && section.text) {
      const below = `\n\n${section.text}`
      last.text =
        typeof last.text === 'string'
          ? last.text + below
          : [...(Array.isArray(last.text) ? last.text : [last.text]), below]
      continue
    }
    const own = section.blocks?.flatMap((block) => {
      const out = block.type === 'in_text' ? inTextBlock(block, inText) : block
      return out ? [out] : []
    })
    if (!own && !section.text) continue
    if (!own) {
      paragraph = {
        type: 'paragraph',
        text: richText(section.text, section.entities),
      }
    }
    const content = own ?? [paragraph!]
    if (section.summary) {
      blocks.push({
        type: 'details',
        summary: section.summary,
        blocks: content,
      })
      paragraph = undefined
    } else blocks.push(...content)
  }
  // Bare links, mentions and hashtags in a post stay clickable, as in a
  // plain message, where clients find them.
  return { blocks }
}
