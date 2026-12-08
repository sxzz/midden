// X Articles in Telegram messages, with a made-up article.
import { pino } from 'pino'
import { afterEach, describe, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import { articleRichText, FULL_TEXT } from './article.ts'
import { Media } from './media.ts'
import { collectionMessage, messageAssets } from './presentation.ts'
import { joinSections, richMessage } from './rich.ts'
import { RICH_TEXT } from './send.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { AssetView, CollectionView } from '#library/views.ts'
import type { Article, ArticleBlock } from '@midden/shared'
import type { Api } from 'grammy'
import type { InputRichBlock, Message } from 'grammy/types'

const asset = (
  position: number,
  extra: Partial<AssetView> = {},
): AssetView => ({
  id: `a${position}`,
  position,
  state: 'ready',
  kind: 'image',
  sensitive: false,
  size: 1000,
  mime: 'image/jpeg',
  sha256: `hash${position}`,
  ...extra,
})

const ARTICLE_LINK = 'https://x.com/i/article/900000000000000100'

function articlePost(
  article: Partial<Article>,
  patch: Partial<CollectionView> = {},
): CollectionView {
  return {
    id: '01a20000-0000-7000-8000-000000000001',
    url: 'https://x.com/someone/status/1',
    external_id: '1',
    provider_id: 'fxtwitter',
    revision_id: 'r',
    text: ARTICLE_LINK,
    text_kind: 'plain',
    adapter_version: '1',
    author_name: 'Author',
    warnings: [],
    assets: [],
    observed_at: '',
    created_at: '',
    graph: {
      root: 'post',
      entities: [
        {
          key: 'post',
          type: 'x.post',
          external_id: '1',
          data: {
            article: {
              id: '900000000000000100',
              title: 'A made-up article',
              blocks: [],
              ...article,
            },
          },
        },
        {
          key: 'author',
          type: 'x.profile',
          external_id: '7',
          data: { username: 'someone' },
        },
      ],
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    },
    ...patch,
  }
}

/** Stand-ins for the media blocks `Media.richMedia` gives, by position. */
const photo = (position: number): InputRichBlock => ({
  type: 'photo',
  photo: { type: 'photo', media: `file-${position}` },
})

const BODY: ArticleBlock[] = [
  {
    type: 'paragraph',
    text: 'The opening words, in bold and with a link.',
    spans: [
      { start: 22, end: 26, style: 'bold' },
      { start: 38, end: 42, link: 'https://example.com/' },
    ],
  },
  // Spacing in X's editor.
  { type: 'paragraph', text: '  ' },
  { type: 'heading', level: 1, text: 'A first part' },
  { type: 'heading', level: 2, text: 'A smaller part' },
  { type: 'quote', text: 'Quoted words.' },
  { type: 'list_item', ordered: false, text: 'One point' },
  { type: 'list_item', ordered: false, text: 'Another point' },
  { type: 'list_item', ordered: true, text: 'First step' },
  { type: 'list_item', ordered: true, text: 'Second step' },
  { type: 'image', media: [1], caption: 'A harbor' },
  { type: 'image', media: [2, 3] },
  { type: 'post', id: '1234' },
  { type: 'markdown', markdown: '```ts\nconst a = 1\n```' },
  { type: 'divider' },
  { type: 'paragraph', text: 'The end.' },
]

describe('an X Article in a message', () => {
  test('its title, cover and opening shown; the whole body folded under 「全文」, its images in place', () => {
    const view = articlePost(
      { cover: 0, blocks: BODY },
      { assets: [asset(0), asset(1), asset(2), asset(3)] },
    )
    const message = collectionMessage(view, 'complete')
    // The cover opens the message; the body's images are within it.
    expect(messageAssets(view).map((a) => a.position)).toEqual([0])
    expect(message.inText?.map((a) => a.position)).toEqual([1, 2, 3])
    // A plain message cannot fold: the opening, and where the rest is.
    expect(message.text).toBe(
      [
        'Author：\nA made-up article',
        'The opening words, in bold and with a link.\nA first part\nA smaller part\nQuoted words.\nOne point\nAnother point\nFirst step\nSecond step\nThe end.',
        FULL_TEXT,
      ].join('\n\n'),
    )
    const rich = richMessage(
      message.sections!,
      [photo(0)],
      [photo(1), photo(2), photo(3)],
    )
    expect(rich.blocks.slice(0, 3)).toEqual([
      photo(0),
      {
        type: 'paragraph',
        text: [
          { type: 'url', text: 'Author', url: 'https://x.com/someone' },
          '：\n',
          { type: 'bold', text: 'A made-up article' },
        ],
      },
      {
        type: 'paragraph',
        text: 'The opening words, in bold and with a link.\nA first part\nA smaller part\nQuoted words.\nOne point\nAnother point\nFirst step\nSecond step\nThe end.',
      },
    ])
    expect(rich.blocks[3]).toEqual({
      type: 'details',
      summary: '全文',
      blocks: [
        {
          type: 'paragraph',
          text: [
            'The opening words, in ',
            { type: 'bold', text: 'bold' },
            ' and with a ',
            { type: 'url', text: 'link', url: 'https://example.com/' },
            '.',
          ],
        },
        { type: 'heading', text: 'A first part', size: 2 },
        { type: 'heading', text: 'A smaller part', size: 3 },
        {
          type: 'blockquote',
          blocks: [{ type: 'paragraph', text: 'Quoted words.' }],
        },
        {
          type: 'list',
          items: [
            { blocks: [{ type: 'paragraph', text: 'One point' }] },
            { blocks: [{ type: 'paragraph', text: 'Another point' }] },
          ],
        },
        {
          type: 'list',
          items: [
            {
              blocks: [{ type: 'paragraph', text: 'First step' }],
              type: '1',
              value: 1,
            },
            {
              blocks: [{ type: 'paragraph', text: 'Second step' }],
              type: '1',
              value: 2,
            },
          ],
        },
        { ...photo(1), caption: { text: 'A harbor' } },
        { type: 'collage', blocks: [photo(2), photo(3)] },
        { type: 'paragraph', text: 'https://x.com/i/status/1234' },
        { type: 'pre', text: 'const a = 1', language: 'ts' },
        { type: 'divider' },
        { type: 'paragraph', text: 'The end.' },
      ],
    })
    expect(rich.blocks).toHaveLength(4)
    // Without the media within the text (Telegram took none), the rest.
    const bare = richMessage(message.sections!, [photo(0)])
    const details = bare.blocks[3] as { blocks: InputRichBlock[] }
    expect(details.blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'heading',
      'heading',
      'blockquote',
      'list',
      'list',
      'paragraph',
      'pre',
      'divider',
      'paragraph',
    ])
  })

  test('what else the post says stays above the title; its own media open the message with the cover; an unsendable image is left out', () => {
    const view = articlePost(
      { cover: 1, blocks: [{ type: 'image', media: [2, 3] }] },
      {
        text: `Worth a read ${ARTICLE_LINK}`,
        assets: [asset(0), asset(1), asset(2), asset(3, { size: 60_000_000 })],
      },
    )
    const message = collectionMessage(view, 'complete')
    expect(messageAssets(view).map((a) => a.position)).toEqual([1, 0])
    expect(message.inText?.map((a) => a.position)).toEqual([2])
    expect(message.sections!.slice(0, 2)).toEqual([
      {
        text: 'Author：\nWorth a read',
        entities: [
          {
            type: 'text_link',
            offset: 0,
            length: 6,
            url: 'https://x.com/someone',
          },
        ],
      },
      {
        text: 'A made-up article',
        entities: [{ type: 'bold', offset: 0, length: 17 }],
      },
    ])
  })

  test('a long opening is cut; a body without blocks has no fold', () => {
    const long = 'word '.repeat(100).trim()
    const cut = collectionMessage(
      articlePost({ blocks: [{ type: 'paragraph', text: long }] }),
      'complete',
    )
    expect(cut.sections![1]!.text).toBe(`${long.slice(0, 199)}…`)
    const bare = collectionMessage(articlePost({}), 'complete')
    expect(bare.text).toBe('Author：\nA made-up article')
    expect(bare.inText).toBeUndefined()
  })

  test('a body past what a rich message holds is cut there, with where the rest is; images after the cut are in no message', () => {
    const paragraph = 'x'.repeat(4000)
    const blocks: ArticleBlock[] = [
      ...Array.from({ length: 6 }, () => ({
        type: 'paragraph' as const,
        text: paragraph,
      })),
      { type: 'image', media: [0] },
      { type: 'paragraph', text: paragraph },
      { type: 'paragraph', text: paragraph },
      { type: 'image', media: [1] },
    ]
    const view = articlePost({ blocks }, { assets: [asset(0), asset(1)] })
    const message = collectionMessage(view, 'complete')
    expect(message.inText?.map((a) => a.position)).toEqual([0])
    // Neither image opens the message: the article shows them itself.
    expect(messageAssets(view)).toEqual([])
    const rich = richMessage(message.sections!, [], [photo(0)])
    const body = (rich.blocks.at(-1) as { blocks: InputRichBlock[] }).blocks
    expect(body.at(-1)).toEqual({ type: 'paragraph', text: FULL_TEXT })
    // The last paragraph that fitted in part ends cut.
    const cut = body.at(-2) as { text: string }
    expect(cut.text.endsWith('…')).toBe(true)
    expect(body.filter((b) => b.type === 'photo')).toHaveLength(1)
    const length = JSON.stringify(rich).length
    expect(length).toBeGreaterThan(RICH_TEXT * 0.9)
    expect(length).toBeLessThan(RICH_TEXT + 2000)
    // The text: what Telegram counts, under its limit with the rest.
    const text = body
      .map((b) => ('text' in b && typeof b.text === 'string' ? b.text : ''))
      .join('')
    expect(
      text.length + joinSections(message.sections!).text.length,
    ).toBeLessThanOrEqual(RICH_TEXT)
  })

  test('more images than a rich message holds: the body is cut at the last that fits', () => {
    const blocks: ArticleBlock[] = Array.from({ length: 40 }, (_, i) => ({
      type: 'image',
      media: [i + 1],
    }))
    const view = articlePost(
      { cover: 0, blocks },
      { assets: Array.from({ length: 41 }, (_, i) => asset(i)) },
    )
    const message = collectionMessage(view, 'complete')
    // With the cover, 36 in all.
    expect(message.inText).toHaveLength(35)
    const body = message.sections!.find((s) => s.blocks)!.blocks!
    expect(body.at(-1)).toEqual({ type: 'paragraph', text: FULL_TEXT })
  })

  test('styles and links that overlap nest; spans that do not fit are left out', () => {
    expect(
      articleRichText('a bold link here', [
        { start: 2, end: 11, style: 'bold' },
        { start: 7, end: 16, link: 'https://example.com/' },
        { start: 0, end: 99, style: 'italic' },
        { start: 0, end: 1, link: 'http://example.com/' },
        { start: 0, end: 1, style: 'unknown' },
      ]),
    ).toEqual([
      'a ',
      { type: 'bold', text: 'bold ' },
      {
        type: 'url',
        text: { type: 'bold', text: 'link' },
        url: 'https://example.com/',
      },
      { type: 'url', text: ' here', url: 'https://example.com/' },
    ])
    expect(articleRichText('plain', [])).toBe('plain')
  })
})

describe('media within the text', () => {
  let ctx: AccountsContext | undefined
  afterEach(async () => {
    await ctx?.queue.stop()
    ctx = undefined
  })
  const media = () => {
    ctx = testContext({ logger: pino({ level: 'silent' }) })
    return new Media({
      api: {} as Api,
      db: ctx.db,
      blobs: ctx.blobs,
      botId: '1',
    })
  }

  test('apart from those the message opens with; file ids learnt in the order the message has them', () => {
    const m = media()
    const cover = asset(0)
    const inText = [asset(1), asset(2, { kind: 'video', mime: 'video/mp4' })]
    const rich = m.richMedia([cover], { inText })!
    expect(rich.blocks).toHaveLength(1)
    expect(rich.blocks[0]).toMatchObject({ type: 'photo' })
    expect(rich.inText.map((b) => b.type)).toEqual(['photo', 'video'])
    expect(m.richMedia([cover], { uploaded: true, inText })).toBeUndefined()
    // Sent: the cover first, then within the folded body.
    rich.learn({
      rich_message: {
        blocks: [
          { type: 'photo', photo: [{ file_id: 'f0', width: 1, height: 1 }] },
          {
            type: 'details',
            summary: '全文',
            blocks: [
              {
                type: 'photo',
                photo: [{ file_id: 'f1', width: 1, height: 1 }],
              },
              { type: 'video', video: { file_id: 'f2' } },
            ],
          },
        ],
      },
    } as unknown as Message)
    const known = m.richMedia([cover], { uploaded: true, inText })!
    expect(known.blocks[0]).toMatchObject({ photo: { media: 'f0' } })
    expect(known.inText).toMatchObject([
      { photo: { media: 'f1' } },
      { video: { media: 'f2' } },
    ])
  })

  test('those that would not fit (a GIF, sent as a file) are left out, the rest kept', () => {
    const m = media()
    const rich = m.richMedia([asset(0)], {
      inText: [asset(1), asset(2, { mime: 'image/gif' })],
    })!
    expect(rich.blocks).toHaveLength(1)
    expect(rich.inText).toEqual([])
    // Only the text's, left out: the message is its text alone.
    expect(
      m.richMedia([], { inText: [asset(2, { mime: 'image/gif' })] }),
    ).toMatchObject({ blocks: [], inText: [] })
    expect(m.richMedia([])).toBeUndefined()
  })
})
