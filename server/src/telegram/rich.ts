import type {
  InlineKeyboardButton,
  InputRichBlock,
  InputRichMessage,
  MessageEntity,
  RichMessageButton,
  RichText,
} from 'grammy/types'

// Rich messages (Bot API 10.x): the same content as a plain message, with its
// buttons inside it rather than in a keyboard under it.

/**
 * A part of a message: a paragraph, or one collapsed under `summary` in a
 * rich message (in a plain one, it is a paragraph like the others).
 */
export interface Section {
  text: string
  entities?: MessageEntity[]
  summary?: string
}

/**
 * The plain text of sections: paragraphs, a collapsed one under its summary
 * as a heading; entities moved along.
 */
export function joinSections(sections: readonly Section[]): {
  text: string
  entities: MessageEntity[]
} {
  let text = ''
  const entities: MessageEntity[] = []
  for (const section of sections) {
    if (!section.text) continue
    if (text) text += '\n\n'
    if (section.summary) text += `${section.summary}：\n`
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

/** A keyboard button as a button in a rich message; undefined if none. */
function richButton(
  button: InlineKeyboardButton,
): RichMessageButton | undefined {
  if ('url' in button && button.url)
    return { text: button.text, url: button.url }
  if ('callback_data' in button && button.callback_data)
    return { text: button.text, callback_data: button.callback_data }
  return undefined
}

/**
 * A rich message of sections and a keyboard: its media first, then each
 * section a paragraph (or a collapsed `details` block), each keyboard row a
 * row of buttons.
 */
export function richMessage(
  sections: readonly Section[],
  keyboard: readonly InlineKeyboardButton[][] = [],
  media?: InputRichBlock,
): InputRichMessage & { blocks: InputRichBlock[] } {
  const blocks: InputRichBlock[] = media ? [media] : []
  for (const section of sections) {
    if (!section.text) continue
    const paragraph = {
      type: 'paragraph' as const,
      text: richText(section.text, section.entities),
    }
    blocks.push(
      section.summary
        ? { type: 'details', summary: section.summary, blocks: [paragraph] }
        : paragraph,
    )
  }
  for (const row of keyboard) {
    const buttons = row
      .map(richButton)
      .filter((b): b is RichMessageButton => !!b)
    if (buttons.length) blocks.push({ type: 'buttons', buttons })
  }
  // Bare links, mentions and hashtags in a post stay clickable, as in a
  // plain message, where clients find them.
  return { blocks }
}
