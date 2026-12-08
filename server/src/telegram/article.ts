import { RICH_MEDIA } from './media.ts'
import { sendableAssets } from './parts.ts'
import { joinSections, type Section, type SectionBlock } from './rich.ts'
import type { AssetView, CollectionView } from '#library/views.ts'
import type { Article, ArticleBlock, ArticleSpan } from '@midden/shared'
import type { InputRichBlock, MessageEntity, RichText } from 'grammy/types'

// An X Article (`x.post`'s `article`, docs/architecture.md「X 文章」) in a
// Telegram message, a capture's result and a preview alike: its title,
// cover and opening shown, the whole body folded under 「全文」 with its
// images in place. A plain message, which cannot fold, has the opening
// alone.

/** What ends a body cut short of the original. */
export const FULL_TEXT = '全文请在原帖查看'
/** The opening shown above the fold, in characters. */
const OPENING = 200
/** Of a rich message's 500 blocks, the body's at most. */
const BODY_BLOCKS = 450

/** The article of a collection's root post, if it has one. */
export function articleOf(collection: CollectionView): Article | undefined {
  const graph = collection.graph
  const root = graph?.entities.find((entity) => entity.key === graph.root)
  if (!root?.type.endsWith('.post')) return undefined
  const article = (root.data as Record<string, unknown> | undefined)?.article
  if (!article || typeof article !== 'object') return undefined
  const { title, blocks } = article as Partial<Article>
  return typeof title === 'string' && Array.isArray(blocks)
    ? (article as Article)
    : undefined
}

/** An article's own address, which the post that publishes it links to. */
const ARTICLE_LINK =
  /\s*https?:\/\/(?:www\.)?(?:x|twitter)\.com\/\w{1,15}\/articles?\/\d+\/?\s*/gi

/** A post's own text without the article link the article stands for. */
export const withoutArticleLink = (text: string): string =>
  text.replaceAll(ARTICLE_LINK, ' ').trim()

/** Positions among the post's content media the article itself shows. */
function shownByArticle(article: Article): Set<number> {
  const shown = new Set<number>()
  if (Number.isInteger(article.cover)) shown.add(article.cover!)
  for (const block of article.blocks)
    if (block.type === 'image')
      for (const at of block.media ?? []) shown.add(at)
  return shown
}

/**
 * The media an article's message opens with: its cover, then the post's
 * media the article does not show itself.
 */
export function articleAssets(
  collection: CollectionView,
  article: Article,
): AssetView[] {
  const shown = shownByArticle(article)
  const cover = Number.isInteger(article.cover)
    ? collection.assets[article.cover!]
    : undefined
  return [
    ...(cover ? [cover] : []),
    ...collection.assets.filter((_, at) => !shown.has(at)),
  ]
}

const blockText = (block: ArticleBlock): string =>
  'text' in block && typeof block.text === 'string' ? block.text : ''

/** The start of the article's text, a block a line, cut at `OPENING`. */
function opening(article: Article): string {
  const text = article.blocks
    .map((block) => blockText(block).trim())
    .filter(Boolean)
    .join('\n')
  const chars = [...text]
  return chars.length > OPENING
    ? `${chars.slice(0, OPENING).join('').trimEnd()}…`
    : text
}

const STYLES: Record<string, 'bold' | 'italic' | 'strikethrough'> = {
  bold: 'bold',
  italic: 'italic',
  strikethrough: 'strikethrough',
}

/**
 * A text block's words with its styles and links as rich text. Spans may
 * overlap (a bold word in a link): the text is cut at every edge, each
 * piece wrapped in what covers it.
 */
export function articleRichText(
  text: string,
  spans: readonly ArticleSpan[] = [],
): RichText {
  const valid = spans.filter(
    (span) =>
      Number.isInteger(span.start) &&
      Number.isInteger(span.end) &&
      span.start >= 0 &&
      span.end <= text.length &&
      span.start < span.end &&
      ('link' in span
        ? span.link.startsWith('https://')
        : span.style in STYLES),
  )
  if (!valid.length) return text
  const cuts = [
    ...new Set([0, text.length, ...valid.flatMap((s) => [s.start, s.end])]),
  ].toSorted((a, b) => a - b)
  const out: RichText[] = []
  for (const [i, from] of cuts.slice(0, -1).entries()) {
    const to = cuts[i + 1]!
    let piece: RichText = text.slice(from, to)
    let link: string | undefined
    for (const span of valid) {
      if (span.start > from || span.end < to) continue
      if ('link' in span) link ??= span.link
      else piece = { type: STYLES[span.style]!, text: piece }
    }
    out.push(link ? { type: 'url', text: piece, url: link } : piece)
  }
  return out.length === 1 ? out[0]! : out
}

/** A fenced code block, X's usual markdown, as its code and language. */
const FENCE = /^\s*```([\w+#.-]*)[^\S\n]*\n([\s\S]*?)\n?```\s*$/
const TRAILING_LINES = /\n+$/
const DIGITS = /^\d+$/

function codeBlock(markdown: string): Extract<InputRichBlock, { type: 'pre' }> {
  const fenced = FENCE.exec(markdown)
  if (!fenced)
    return { type: 'pre', text: markdown.replace(TRAILING_LINES, '') }
  return {
    type: 'pre',
    text: fenced[2]!,
    ...(fenced[1] ? { language: fenced[1] } : {}),
  }
}

/** The characters of rich text, as Telegram counts a message's. */
function richLength(text: RichText): number {
  if (typeof text === 'string') return text.length
  if (Array.isArray(text)) return text.reduce((n, t) => n + richLength(t), 0)
  return 'text' in text && text.text !== undefined
    ? richLength(text.text as RichText)
    : 0
}

/** What a block costs of a rich message: characters, blocks and media. */
interface Cost {
  text: number
  blocks: number
  media: number
}

/** A block's words cut to `max` characters, without its styles and links. */
function clipped(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max
    ? `${chars
        .slice(0, Math.max(0, max - 1))
        .join('')
        .trimEnd()}…`
    : text
}

/** An ordered list numbers its items; an unordered one leaves them be. */
const isOrdered = (list: Extract<SectionBlock, { type: 'list' }>): boolean =>
  list.items[0]?.value !== undefined

/** A block of the body, what it costs, and how it goes in. */
interface Step {
  cost: Cost
  apply: () => void
}

/**
 * The article's body as rich blocks, until it would pass `budget`: a
 * text block cut there, and 「全文请在原帖查看」 last. Its images are
 * `in_text` blocks naming `inText`, the media it shows, in order; the
 * media of images left out, or not sendable, are in neither.
 */
function articleBody(
  collection: CollectionView,
  article: Article,
  budget: Cost,
): { blocks: SectionBlock[]; inText: AssetView[] } {
  const sendable = new Set(sendableAssets(collection.assets).assets)
  const placed = new Set<number>()
  const inText: AssetView[] = []
  const blocks: SectionBlock[] = []
  const used: Cost = { text: 0, blocks: 0, media: 0 }
  // Room is kept for the closing line, should the body be cut.
  const fits = (cost: Cost) =>
    used.text + cost.text + FULL_TEXT.length <= budget.text &&
    used.blocks + cost.blocks + 1 <= budget.blocks &&
    used.media + cost.media <= budget.media
  const take = (step: Step) => {
    step.apply()
    used.text += step.cost.text
    used.blocks += step.cost.blocks
    used.media += step.cost.media
  }
  const push = (block: SectionBlock) => () => {
    blocks.push(block)
  }
  const text = (rich: RichText, blockCount = 1): Cost => ({
    text: richLength(rich),
    blocks: blockCount,
    media: 0,
  })

  function step(block: ArticleBlock): Step | undefined {
    switch (block.type) {
      case 'paragraph':
      case 'quote':
      case 'heading': {
        // An empty paragraph is spacing in X's editor, not content.
        if (!blockText(block).trim()) return undefined
        const rich = articleRichText(blockText(block), block.spans)
        if (block.type === 'heading') {
          const size = block.level === 1 ? 2 : 3
          return {
            cost: text(rich),
            apply: push({ type: 'heading', text: rich, size }),
          }
        }
        const paragraph = { type: 'paragraph' as const, text: rich }
        return block.type === 'quote'
          ? {
              cost: text(rich, 2),
              apply: push({ type: 'blockquote', blocks: [paragraph] }),
            }
          : { cost: text(rich), apply: push(paragraph) }
      }
      case 'list_item': {
        const rich = articleRichText(blockText(block), block.spans)
        const ordered = !!block.ordered
        const last = blocks.at(-1)
        const list =
          last?.type === 'list' && isOrdered(last) === ordered
            ? last
            : undefined
        const item = {
          blocks: [{ type: 'paragraph' as const, text: rich }],
          ...(ordered
            ? { type: '1' as const, value: (list?.items.length ?? 0) + 1 }
            : {}),
        }
        // An item adds itself and its paragraph; a new list, itself too.
        return list
          ? {
              cost: text(rich, 2),
              apply: () => {
                list.items.push(item)
              },
            }
          : {
              cost: text(rich, 3),
              apply: push({ type: 'list', items: [item] }),
            }
      }
      case 'image': {
        const media = [
          ...new Set(
            (block.media ?? []).filter((at) => {
              const asset = collection.assets[at]
              return (
                !placed.has(at) &&
                at !== article.cover &&
                !!asset &&
                sendable.has(asset)
              )
            }),
          ),
        ]
        if (!media.length) return undefined
        const caption = block.caption?.trim() ?? ''
        return {
          cost: {
            text: caption.length,
            // A collage of several, and each of them.
            blocks: media.length + (media.length > 1 ? 1 : 0),
            media: media.length,
          },
          apply: () => {
            blocks.push({
              type: 'in_text',
              media: media.map((_, i) => inText.length + i),
              ...(caption ? { caption } : {}),
            })
            for (const at of media) {
              placed.add(at)
              inText.push(collection.assets[at]!)
            }
          },
        }
      }
      case 'post': {
        // An embedded post: its link, which Telegram shows as one.
        if (typeof block.id !== 'string' || !DIGITS.test(block.id))
          return undefined
        const url = `https://x.com/i/status/${block.id}`
        return {
          cost: text(url),
          apply: push({ type: 'paragraph', text: url }),
        }
      }
      case 'markdown': {
        if (typeof block.markdown !== 'string' || !block.markdown.trim())
          return undefined
        const code = codeBlock(block.markdown)
        return { cost: text(code.text), apply: push(code) }
      }
      case 'divider':
        return { cost: text(''), apply: push({ type: 'divider' }) }
      default:
        return undefined
    }
  }

  let cut = false
  for (const block of article.blocks) {
    const next = step(block)
    if (!next) continue
    if (fits(next.cost)) {
      take(next)
      continue
    }
    // A paragraph, quote or heading too long for what is left: as much of
    // it as fits, plain.
    const words = blockText(block)
    const left = budget.text - used.text - FULL_TEXT.length
    if (
      words &&
      block.type !== 'list_item' &&
      left > 1 &&
      fits({ ...next.cost, text: 0 })
    )
      take({
        cost: { text: left, blocks: 1, media: 0 },
        apply: push({ type: 'paragraph', text: clipped(words, left) }),
      })
    cut = true
    break
  }
  if (cut) blocks.push({ type: 'paragraph', text: FULL_TEXT })
  return { blocks, inText }
}

/**
 * The sections of an article's post: the author and what else the post
 * says, the title, the opening, and the body folded under 「全文」 (see
 * `articleBody`), within `budget`; and the media within the body, which a
 * rich message shows there (`RichMedia.inText`). `opens` is how many media
 * the message opens with, which the body's leave room for.
 */
export function articleSections(
  collection: CollectionView,
  article: Article,
  head: { author: string; url?: string },
  budget: { text: number; opens: number },
): { sections: Section[]; body?: Section; inText: AssetView[] } {
  const { author, url } = head
  const own = withoutArticleLink(collection.text)
  const title = article.title.trim()
  const sections: Section[] = []
  const authorLink: MessageEntity[] =
    url && author
      ? [{ type: 'text_link', offset: 0, length: author.length, url }]
      : []
  const lead = author ? `${author}：\n` : ''
  if (own) sections.push({ text: lead + own, entities: authorLink })
  const titleAt = own ? 0 : lead.length
  if (title || !own)
    sections.push({
      text: own ? title : lead + title,
      entities: [
        ...(own ? [] : authorLink),
        ...(title
          ? [{ type: 'bold' as const, offset: titleAt, length: title.length }]
          : []),
      ],
    })
  const start = opening(article)
  if (start) sections.push({ text: start })
  const { blocks, inText } = articleBody(collection, article, {
    text: budget.text - joinSections(sections).text.length,
    blocks: BODY_BLOCKS,
    media: Math.max(0, RICH_MEDIA - budget.opens),
  })
  if (!blocks.length) return { sections, inText: [] }
  return {
    sections,
    body: { summary: '全文', text: FULL_TEXT, blocks },
    inText,
  }
}
