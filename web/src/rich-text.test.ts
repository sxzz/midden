import { afterEach, expect, it } from 'vitest'
import {
  markMask,
  partsFrom,
  richContext,
  richText,
  xDisplay,
  type RichContext,
} from './rich-text'
import { shareSlug } from './share'
import { collection, entity } from './testing/api'

afterEach(() => {
  shareSlug.value = ''
})
/** The parts as text and where each leads, '' for plain text. */
const links = (text: string, context: RichContext = {}) =>
  richText(text, context).map((part) => [part.text, part.href ?? ''])
const x: RichContext = { platform: 'x' }
const instagram: RichContext = { platform: 'instagram' }

it('shows an X link as X does and links its expanded address', () => {
  expect(
    links('看 https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1 吧', x),
  ).toEqual([
    ['看 ', ''],
    [
      'youtube.com/watch?v=dQw4w9…',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1',
    ],
    [' 吧', ''],
  ])
  expect(xDisplay('https://akachan-desuyo.fanbox.cc')).toBe(
    'akachan-desuyo.fanbox.cc',
  )
  expect(xDisplay('http://example.com/')).toBe('example.com')
  // Instagram and plain text keep the link as it was written.
  expect(links('https://www.example.com/a', instagram)).toEqual([
    ['https://www.example.com/a', 'https://www.example.com/a'],
  ])
})
it('drops the t.co link X leaves at the end and keeps the rest', () => {
  expect(links('新图 https://t.co/AbCdEfGhIj', x)).toEqual([['新图', '']])
  expect(links('a https://t.co/AbCdEfGhIj b', x)).toEqual([
    ['a ', ''],
    ['t.co/AbCdEfGhIj', 'https://t.co/AbCdEfGhIj'],
    [' b', ''],
  ])
})
it('prefers the display text X gave a bio link', () => {
  const profile = collection({
    id: 'profile',
    text: '',
    graph: {
      root: 'author',
      entities: [
        entity({
          key: 'author',
          type: 'x.profile',
          data: {
            username: 'artist',
            metadata: {
              description: 'FANBOX→ https://artist.fanbox.cc/posts/123456789',
              raw_description: {
                text: 'FANBOX→ https://t.co/EANIUhVcTr',
                facets: [
                  {
                    type: 'url',
                    indices: [8, 31],
                    original: 'https://t.co/EANIUhVcTr',
                    replacement: 'https://artist.fanbox.cc/posts/123456789',
                    display: 'artist.fanbox.cc/posts/12…',
                  },
                ],
              },
            },
          },
        }),
      ],
      relations: [],
    },
  })
  expect(
    links(
      'FANBOX→ https://artist.fanbox.cc/posts/123456789',
      richContext(profile),
    ),
  ).toEqual([
    ['FANBOX→ ', ''],
    ['artist.fanbox.cc/posts/12…', 'https://artist.fanbox.cc/posts/123456789'],
  ])
})
it('leaves sentence punctuation and unbalanced brackets out of a link', () => {
  expect(links('See https://a.example.com/x.')).toEqual([
    ['See ', ''],
    ['https://a.example.com/x', 'https://a.example.com/x'],
    ['.', ''],
  ])
  expect(links('(https://example.com/a), "https://example.com/b"!')).toEqual([
    ['(', ''],
    ['https://example.com/a', 'https://example.com/a'],
    ['), "', ''],
    ['https://example.com/b', 'https://example.com/b'],
    ['"!', ''],
  ])
  expect(links('https://en.wikipedia.org/wiki/Vue_(framework)')).toEqual([
    [
      'https://en.wikipedia.org/wiki/Vue_(framework)',
      'https://en.wikipedia.org/wiki/Vue_(framework)',
    ],
  ])
})
it('ends a link where Chinese or Japanese text starts', () => {
  expect(links('链接https://example.com/path，很好')).toEqual([
    ['链接', ''],
    ['https://example.com/path', 'https://example.com/path'],
    ['，很好', ''],
  ])
  expect(links('官网example.com/shop看看')).toEqual([
    ['官网', ''],
    ['example.com/shop', 'https://example.com/shop'],
    ['看看', ''],
  ])
  expect(links('リンク:skeb.jp/@artist。')).toEqual([
    ['リンク:', ''],
    ['skeb.jp/@artist', 'https://skeb.jp/@artist'],
    ['。', ''],
  ])
})
it('links bare domains only with a known TLD', () => {
  expect(links('lit.link and www.sega.jp and docs.github.io')).toEqual([
    ['lit.link', 'https://lit.link'],
    [' and ', ''],
    ['www.sega.jp', 'https://www.sega.jp'],
    [' and ', ''],
    ['docs.github.io', 'https://docs.github.io'],
  ])
  // A short ccTLD domain needs a path; files, versions and abbreviations
  // are not domains.
  for (const text of [
    'sega.jp',
    'README.md',
    'main.py',
    'Vue.js',
    'index.html',
    'v1.2.3',
    'e.g. this',
    'mail@example.com',
    'example.comics',
    'src/foo.com',
  ])
    expect(links(text)).toEqual([[text, '']])
  expect(links('sega.jp/games')).toEqual([
    ['sega.jp/games', 'https://sega.jp/games'],
  ])
})
it('links mentions to a saved profile in-app, otherwise to the platform', () => {
  const context: RichContext = {
    platform: 'x',
    profiles: new Map([['friend', 'friend-id']]),
  }
  expect(
    links('@Friend 和@someone，还有@toolonghandle_xxxxx', context),
  ).toEqual([
    ['@Friend', '/collection/friend-id'],
    [' 和', ''],
    ['@someone', 'https://x.com/someone'],
    ['，还有@toolonghandle_xxxxx', ''],
  ])
  expect(links('by @the.artist. 谢谢', instagram)).toEqual([
    ['by ', ''],
    ['@the.artist', 'https://www.instagram.com/the.artist/'],
    ['. 谢谢', ''],
  ])
  // A mention needs a platform; an address's @ is part of the address.
  expect(links('@someone')).toEqual([['@someone', '']])
  expect(links('skeb.jp/@artist', x)).toEqual([
    ['skeb.jp/@artist', 'https://skeb.jp/@artist'],
  ])
})
it('links hashtags to a search, or to the platform inside a share', () => {
  expect(links('#明日方舟 和 ＃イラスト・落書き 不是C#也不是#2026', x)).toEqual(
    [
      ['#明日方舟', '/?q=%23%E6%98%8E%E6%97%A5%E6%96%B9%E8%88%9F'],
      [' 和 ', ''],
      ['＃イラスト・落書き', `/?q=${encodeURIComponent('#イラスト・落書き')}`],
      [' 不是C#也不是#2026', ''],
    ],
  )
  shareSlug.value = 'slug'
  expect(links('#cats', x)).toEqual([['#cats', 'https://x.com/hashtag/cats']])
  expect(links('#cats', instagram)).toEqual([
    ['#cats', 'https://www.instagram.com/explore/tags/cats/'],
  ])
})
it('opens only other sites in a new tab', () => {
  const parts = richText('@a #b https://example.com', {
    platform: 'x',
    profiles: new Map([['a', 'a-id']]),
  })
  expect(
    parts.filter((part) => part.href).map((part) => !!part.external),
  ).toEqual([false, false, true])
})
it('marks search terms in text and links alike', () => {
  expect(markMask('ｃａｔｓ', ['cat'])).toEqual([true, true, true, false])
  expect(markMask('😺cat', ['cat'])).toEqual([false, false, true, true, true])
  const parts = richText('A CAT at example.com/cat', x, ['cat'])
  expect(parts.map(({ text, mark }) => [text, !!mark])).toEqual([
    ['A ', false],
    ['CAT', true],
    [' at ', false],
    ['example.com/cat', true],
  ])
})
it('starts a row past the text before a far match', () => {
  const text = `${'x'.repeat(50)} https://example.com ${'y'.repeat(50)}`
  const parts = richText(text, {})
  const from = partsFrom(parts, 30)
  expect(from[0]!.text).toBe('…')
  expect(from[1]!.text).toBe(`${'x'.repeat(20)} `)
  expect(from[2]!.href).toBe('https://example.com')
  expect(partsFrom(parts, 0)).toBe(parts)
})
