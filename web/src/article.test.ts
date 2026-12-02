import { expect, it } from 'vitest'
import {
  articleMedia,
  articleNodes,
  articleOf,
  articlePreview,
  articleRuns,
  markdownCode,
  mediaBesideArticle,
  withoutArticleLink,
} from './article'
import { asset, collection, entity } from './testing/api'
import type { Entity } from './api'
import type { Article } from '@midden/shared'

const article: Article = {
  id: '500',
  title: '山中笔记',
  cover: 1,
  blocks: [
    { type: 'heading', level: 1, text: '出发' },
    {
      type: 'paragraph',
      text: '清晨出发，见 @hill_walker 和 #徒步。',
      spans: [{ start: 0, end: 2, style: 'bold' }],
    },
    { type: 'list_item', ordered: true, text: '水' },
    { type: 'list_item', ordered: true, text: '地图' },
    { type: 'list_item', ordered: false, text: '相机' },
    { type: 'image', media: [2, 9], caption: '山顶' },
    { type: 'post', id: '42' },
    { type: 'markdown', markdown: '```ts\nconst a = 1\n```' },
    { type: 'divider' },
    { type: 'paragraph', text: '' },
    { type: 'quote', text: '山不在高。' },
  ],
}
const assets = ['a', 'b', 'c', 'd'].map((id, position) =>
  asset({ id, position }),
)
const withArticle = (data?: Entity['data']) =>
  collection({
    assets,
    graph: {
      root: 'post',
      entities: [
        entity({
          key: 'post',
          type: 'x.post',
          data: data ?? { article: article as unknown as Entity['data'] },
        }),
      ],
      relations: [],
    },
  })

it('reads the article of a post, and only a well-formed one', () => {
  expect(articleOf(withArticle())).toBe(article)
  expect(articleOf(withArticle({}))).toBeUndefined()
  expect(articleOf(withArticle({ article: { title: 'x' } }))).toBeUndefined()
})

it('groups adjacent list items of a kind and drops empty paragraphs', () => {
  const nodes = articleNodes(article, assets, { platform: 'x' })
  expect(nodes.map((node) => node.kind)).toEqual([
    'text',
    'text',
    'list',
    'list',
    'image',
    'post',
    'code',
    'divider',
    'text',
  ])
  const ordered = nodes[2]
  expect(ordered).toMatchObject({ kind: 'list', ordered: true })
  expect(ordered?.kind === 'list' && ordered.items.length).toBe(2)
  expect(nodes[3]).toMatchObject({ kind: 'list', ordered: false })
  // Image positions name the content media; a missing one is left out.
  expect(nodes[4]).toEqual({
    kind: 'image',
    media: [assets[2]],
    caption: '山顶',
  })
  expect(nodes[6]).toEqual({ kind: 'code', code: 'const a = 1', lang: 'ts' })
})

it('styles runs and finds mentions and hashtags between them', () => {
  const runs = articleRuns(
    '清晨出发，见 @hill_walker 和 #徒步。',
    [{ start: 0, end: 2, style: 'bold' }],
    { platform: 'x' },
  )
  expect(runs[0]).toMatchObject({ text: '清晨', bold: true })
  expect(runs[1]).toMatchObject({ text: '出发，见 ' })
  expect(runs[1]!.bold).toBeUndefined()
  expect(runs.find((run) => run.kind === 'mention')).toMatchObject({
    text: '@hill_walker',
    href: 'https://x.com/hill_walker',
  })
  expect(runs.find((run) => run.kind === 'hashtag')?.text).toBe('#徒步')
})

it('keeps the article’s own links and cuts styles inside them', () => {
  const runs = articleRuns(
    'see the guide here',
    [
      { start: 4, end: 13, link: 'https://example.com/guide' },
      { start: 8, end: 18, style: 'italic' },
      { start: 0, end: 3, style: 'strikethrough' },
    ],
    { platform: 'x' },
  )
  expect(runs).toMatchObject([
    { text: 'see', strike: true },
    { text: ' ' },
    { text: 'the ', href: 'https://example.com/guide', external: true },
    { text: 'guide', href: 'https://example.com/guide', italic: true },
    { text: ' here', italic: true },
  ])
})

it('ignores spans outside the text', () => {
  expect(
    articleRuns('短', [{ start: 0, end: 5, style: 'bold' }]).every(
      (run) => !run.bold,
    ),
  ).toBe(true)
})

it('reads a fenced code block, and other markdown as it is', () => {
  expect(markdownCode('```\nls -la\n```')).toEqual({ code: 'ls -la' })
  expect(markdownCode('**bold**\n')).toEqual({ code: '**bold**' })
})

it('leaves the media the article shows out of the post’s grid', () => {
  expect([...articleMedia(article)].toSorted()).toEqual([1, 2, 9])
  expect(mediaBesideArticle(withArticle()).map((a) => a.id)).toEqual(['a', 'd'])
  expect(mediaBesideArticle(withArticle({})).length).toBe(4)
})

it('previews the text, from a little before a match further in', () => {
  const long: Article = {
    id: '1',
    title: 't',
    blocks: [
      { type: 'paragraph', text: '开头'.repeat(40) },
      { type: 'paragraph', text: '这里有雪山。' },
    ],
  }
  const plain = articlePreview(long)
  expect(plain[0]!.text.startsWith('开头开头')).toBe(true)
  expect(plain.some((part) => part.href)).toBe(false)
  const found = articlePreview(long, ['雪山'])
  expect(found[0]!.text).toBe('…')
  expect(found.find((part) => part.mark)?.text).toBe('雪山')
})

it('takes the article link out of the post’s text', () => {
  expect(withoutArticleLink('https://x.com/i/article/123456')).toBe('')
  expect(withoutArticleLink('新文章 https://x.com/i/article/123456')).toBe(
    '新文章',
  )
  expect(withoutArticleLink('https://x.com/a/status/1')).toBe(
    'https://x.com/a/status/1',
  )
})
