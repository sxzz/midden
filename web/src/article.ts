import { appPath } from './app-path'
import { isPostEntity } from './relations'
import {
  markMask,
  partsFrom,
  richText,
  type RichContext,
  type RichPart,
} from './rich-text'
import type { Asset, Collection } from './api'
import type { Article, ArticleBlock, ArticleSpan } from '@midden/shared'

// An X Article as the post that publishes it keeps it (`x.post`'s
// `article`, docs/architecture.md「X 文章」): its blocks grouped for the
// page, its text runs with their styles and links, and the words a list
// row previews.

/** The article of a collection's root post, if it has one. */
export function articleOf(collection: Collection): Article | undefined {
  const graph = collection.graph
  const root = graph?.entities.find((entity) => entity.key === graph.root)
  if (!isPostEntity(root)) return
  const article = root.data.article as unknown as Article | undefined
  return article &&
    typeof article === 'object' &&
    typeof article.title === 'string' &&
    Array.isArray(article.blocks)
    ? article
    : undefined
}

/** A run of an article's text: rich text with the article's own styles. */
export interface ArticleRun extends RichPart {
  bold?: boolean
  italic?: boolean
  strike?: boolean
}

export type ArticleNode =
  | {
      kind: 'text'
      type: 'paragraph' | 'quote' | 'heading'
      level?: 1 | 2
      runs: ArticleRun[]
    }
  /** Adjacent list items of the same kind, as one list. */
  | { kind: 'list'; ordered: boolean; items: ArticleRun[][] }
  | { kind: 'image'; media: Asset[]; caption?: string }
  | { kind: 'post'; id: string }
  | { kind: 'code'; code: string; lang?: string }
  | { kind: 'divider' }

const STYLES: Record<
  string,
  keyof Pick<ArticleRun, 'bold' | 'italic' | 'strike'>
> = {
  bold: 'bold',
  italic: 'italic',
  strikethrough: 'strike',
}

const isLink = (
  span: ArticleSpan,
): span is Extract<ArticleSpan, { link: string }> =>
  'link' in span && typeof span.link === 'string'

/** The spans that fit the text, in order, without overlaps among links. */
function validSpans(text: string, spans: ArticleSpan[] = []) {
  return spans.filter(
    (span) =>
      Number.isInteger(span.start) &&
      Number.isInteger(span.end) &&
      span.start >= 0 &&
      span.end <= text.length &&
      span.start < span.end,
  )
}

/**
 * A text block's runs: its links (the article's own, then the addresses,
 * mentions and hashtags found as in a post's text), the terms a search
 * found, and bold, italic and strikethrough. An address shown shorter
 * than written (X's display form) keeps the styles where it starts.
 */
export function articleRuns(
  text: string,
  spans: ArticleSpan[] | undefined,
  context: RichContext = {},
  terms: string[] = [],
): ArticleRun[] {
  const valid = validSpans(text, spans)
  const links = valid
    .filter(isLink)
    .toSorted((a, b) => a.start - b.start)
    .filter(
      (link, index, all) => index === 0 || link.start >= all[index - 1]!.end,
    )
  // The article's links are kept as written; what lies between them is
  // read for addresses, mentions and hashtags.
  const parts: RichPart[] = []
  const between = (start: number, end: number) => {
    if (start >= end) return
    for (const part of richText(text.slice(start, end), context, terms))
      parts.push({ ...part, start: part.start + start, end: part.end + start })
  }
  let offset = 0
  for (const link of links) {
    between(offset, link.start)
    const marked = richText(text.slice(link.start, link.end), {}, terms)
    for (const part of marked)
      parts.push({
        ...part,
        start: part.start + link.start,
        end: part.end + link.start,
        href: link.link,
        kind: 'url',
        ...(appPath(link.link) === undefined && { external: true }),
      })
    offset = link.end
  }
  between(offset, text.length)
  const styles = valid.filter(
    (span): span is Extract<ArticleSpan, { style: string }> =>
      !isLink(span) && span.style in STYLES,
  )
  if (!styles.length) return parts
  const cuts = new Set(styles.flatMap((span) => [span.start, span.end]))
  const runs: ArticleRun[] = []
  for (const part of parts) {
    // A link shown otherwise than written cannot be cut where its source is.
    const whole = text.slice(part.start, part.end) !== part.text
    const points = whole
      ? []
      : [...cuts].filter((at) => at > part.start && at < part.end)
    let from = part.start
    for (const to of [...points.toSorted((a, b) => a - b), part.end]) {
      const run: ArticleRun = whole
        ? { ...part }
        : { ...part, text: text.slice(from, to), start: from, end: to }
      for (const span of styles)
        if (span.start <= from && from < span.end)
          run[STYLES[span.style]!] = true
      runs.push(run)
      from = to
    }
  }
  return runs
}

/** A fenced code block, X's usual markdown, as its code and language. */
const TRAILING_LINES = /\n+$/
const FENCE = /^\s*```([\w+#.-]*)[^\S\n]*\n([\s\S]*?)\n?```\s*$/

export function markdownCode(markdown: string): {
  code: string
  lang?: string
} {
  const fenced = FENCE.exec(markdown)
  if (!fenced) return { code: markdown.replace(TRAILING_LINES, '') }
  return { code: fenced[2]!, ...(fenced[1] ? { lang: fenced[1] } : {}) }
}

/**
 * The article's blocks as the page shows them: adjacent list items of the
 * same kind in one list, images by the post's content media (`assets`),
 * which the blocks name by position. An image block whose media is all
 * missing is left out.
 */
export function articleNodes(
  article: Article,
  assets: Asset[],
  context: RichContext = {},
  terms: string[] = [],
): ArticleNode[] {
  const nodes: ArticleNode[] = []
  for (const block of article.blocks as ArticleBlock[]) {
    switch (block.type) {
      case 'paragraph':
      case 'quote':
      case 'heading': {
        const text = typeof block.text === 'string' ? block.text : ''
        if (!text.trim() && block.type !== 'paragraph') break
        nodes.push({
          kind: 'text',
          type: block.type,
          ...(block.type === 'heading' && { level: block.level === 1 ? 1 : 2 }),
          runs: articleRuns(text, block.spans, context, terms),
        })
        break
      }
      case 'list_item': {
        const runs = articleRuns(block.text ?? '', block.spans, context, terms)
        const last = nodes.at(-1)
        if (last?.kind === 'list' && last.ordered === !!block.ordered)
          last.items.push(runs)
        else
          nodes.push({ kind: 'list', ordered: !!block.ordered, items: [runs] })
        break
      }
      case 'image': {
        const media = (block.media ?? []).flatMap((at) =>
          assets[at] ? [assets[at]] : [],
        )
        if (media.length)
          nodes.push({
            kind: 'image',
            media,
            ...(block.caption ? { caption: block.caption } : {}),
          })
        break
      }
      case 'post':
        if (typeof block.id === 'string' && block.id)
          nodes.push({ kind: 'post', id: block.id })
        break
      case 'markdown':
        if (typeof block.markdown === 'string' && block.markdown.trim())
          nodes.push({ kind: 'code', ...markdownCode(block.markdown) })
        break
      case 'divider':
        nodes.push({ kind: 'divider' })
        break
    }
  }
  // An empty paragraph is spacing in X's editor, not content.
  return nodes.filter(
    (node) => node.kind !== 'text' || node.runs.some((run) => run.text.trim()),
  )
}

/** Positions among the content media that the article shows itself. */
export function articleMedia(article: Article): Set<number> {
  const positions = new Set<number>()
  if (Number.isInteger(article.cover)) positions.add(article.cover!)
  for (const block of article.blocks)
    if (block.type === 'image')
      for (const at of block.media ?? []) positions.add(at)
  return positions
}

/** The post's content media the article does not show, for its media grid. */
export function mediaBesideArticle(collection: Collection): Asset[] {
  const assets = collection.assets ?? []
  const article = articleOf(collection)
  if (!article) return assets
  const shown = articleMedia(article)
  return assets.filter((_, index) => !shown.has(index))
}

/** The article's cover, if it was kept. */
export function articleCover(collection: Collection): Asset | undefined {
  const article = articleOf(collection)
  return article && Number.isInteger(article.cover)
    ? collection.assets?.[article.cover!]
    : undefined
}

/** The article's own text, a block a line, for a list row's preview. */
export function articleText(article: Article): string {
  return article.blocks
    .flatMap((block) =>
      'text' in block && typeof block.text === 'string' && block.text.trim()
        ? [block.text.trim()]
        : [],
    )
    .join('\n')
}

/** Where a preview starts before a search's first match, in characters. */
const LEAD = 20
/** A match this far in would be past the two lines a card shows. */
const SHOWN = 40

/**
 * Text with only the terms of a search marked, no links: for what is
 * itself inside a link, as a list row's article card is.
 */
export function markedParts(text: string, terms: string[] = []): RichPart[] {
  const mask = markMask(text, terms)
  const parts: RichPart[] = []
  for (let i = 0; i < text.length;) {
    let j = i + 1
    while (j < text.length && mask[j] === mask[i]) j++
    parts.push({
      text: text.slice(i, j),
      start: i,
      end: j,
      ...(mask[i] && { mark: true }),
    })
    i = j
  }
  return parts
}

/**
 * A list row's preview of the article's text, unlinked: its start, or a
 * little before a search's first match when that lies further in.
 */
export function articlePreview(
  article: Article,
  terms: string[] = [],
): RichPart[] {
  // The card shows two lines: its blocks run on in them.
  const parts = markedParts(articleText(article).replaceAll('\n', ' '), terms)
  const first = parts.find((part) => part.mark)
  return first && first.start > SHOWN
    ? partsFrom(parts, first.start - LEAD)
    : parts
}

/** An article's own address, which a post that publishes it links to. */
const ARTICLE_LINK =
  /\s*https?:\/\/(?:www\.)?(?:x|twitter)\.com\/\w{1,15}\/articles?\/\d+\/?\s*/gi

/** A post's own text without the article link the article stands for. */
export function withoutArticleLink(text: string): string {
  return text.replaceAll(ARTICLE_LINK, ' ').trim()
}
