import { afterEach, expect, it } from 'vitest'
import { xDisplay } from './platforms'
import {
  emojiRuns,
  markMask,
  partsFrom,
  richContext,
  richText,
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
                text: 'FANBOX→ https://t.co/FiXtUrE001',
                facets: [
                  {
                    type: 'url',
                    indices: [8, 31],
                    original: 'https://t.co/FiXtUrE001',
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
it('links no part of an e-mail address, nor mentions inside one', () => {
  for (const text of [
    'oreoreo1126＠gmail.com',
    'oreoreo1126@gmail.com',
    'first.name@example.co.jp',
    'user＠host.example.com',
    'a.b.example.com.cn@x',
  ]) {
    expect(links(text, x)).toEqual([[text, '']])
    expect(links(text, instagram)).toEqual([[text, '']])
  }
  expect(links('联系：foo@bar.com 或 @bar', x)).toEqual([
    ['联系：foo@bar.com 或 ', ''],
    ['@bar', 'https://x.com/bar'],
  ])
})
it('resolves a mention by the account its text mentions, then by handle now or before', () => {
  const profile = (
    key: string,
    username: string,
    saved: string,
    current?: string,
  ) =>
    entity({
      key,
      type: 'x.profile',
      data: { username },
      saved_collection_id: saved,
      ...(current && { current: { data: { username: current } } as never }),
    })
  const post = collection({
    id: 'post',
    text: '',
    graph: {
      root: 'post',
      entities: [
        entity({ key: 'post', type: 'x.post' }),
        // Another saved account goes by @friend now; the post meant this one.
        profile('other', 'friend', 'other-id'),
        profile('mentioned', 'Friend', 'mentioned-id'),
        // Saved by its old handle, renamed since.
        profile('renamed', 'oldname', 'renamed-id', 'NewName'),
        // Known by its handle alone (no id), linked by the server.
        profile('handle-only', 'ZQMVVTPK', 'zqmvvtpk-id'),
      ],
      relations: [
        { source: 'post', target: 'mentioned', type: 'mentions' },
        { source: 'post', target: 'handle-only', type: 'mentions' },
      ],
    },
  })
  expect(
    links('@friend @OLDNAME @newname @zqmvvtpk', richContext(post)).filter(
      ([, href]) => href,
    ),
  ).toEqual([
    ['@friend', '/collection/mentioned-id'],
    ['@OLDNAME', '/collection/renamed-id'],
    ['@newname', '/collection/renamed-id'],
    ['@zqmvvtpk', '/collection/zqmvvtpk-id'],
  ])
})
it('resolves a quoted post’s mentions by the accounts it mentions', () => {
  const quote = entity({
    key: 'quote',
    type: 'x.post',
    saved_mentions: [
      entity({
        key: 'saved_mention_0',
        type: 'x.profile',
        data: { username: 'ZQMVVTPK' },
        saved_collection_id: 'zqmvvtpk-id',
      }),
    ],
  })
  const post = collection({
    id: 'post',
    text: '',
    graph: {
      root: 'post',
      entities: [entity({ key: 'post', type: 'x.post' }), quote],
      relations: [{ source: 'post', target: 'quote', type: 'quoted' }],
    },
  })
  expect(links('看@zqmvvtpk', richContext(post, quote))).toEqual([
    ['看', ''],
    ['@zqmvvtpk', '/collection/zqmvvtpk-id'],
  ])
})
it('always shows a link’s whole host; only its path is cut', () => {
  // The host alone is past 26 characters: it stays whole.
  expect(xDisplay('https://aa54c359f30164d67.app.workbuddy.host')).toBe(
    'aa54c359f30164d67.app.workbuddy.host',
  )
  expect(
    xDisplay('https://aa54c359f30164d67.app.workbuddy.host/some/long/path'),
  ).toBe('aa54c359f30164d67.app.workbuddy.host/…')
  expect(xDisplay('https://www.a.b.workbuddy.host/p?q=1')).toBe(
    'a.b.workbuddy.host/p?q=1',
  )
  expect(
    xDisplay('https://a.b.workbuddy.host/a-very-long-path/that-goes-on'),
  ).toBe('a.b.workbuddy.host/a-very-…')
  // X's own text is kept only when it shows the whole host.
  const displays = new Map([
    [
      'https://aa54c359f30164d67.app.workbuddy.host/x',
      'aa54c359f30164d67.app.workbu…',
    ],
    ['https://short.example.com/a/b/c/d/e/f/g/h', 'short.example.com/a/b/c/d…'],
  ])
  expect(
    links(
      'https://aa54c359f30164d67.app.workbuddy.host/x https://short.example.com/a/b/c/d/e/f/g/h',
      { platform: 'x', displays },
    ).map(([text]) => text),
  ).toEqual([
    'aa54c359f30164d67.app.workbuddy.host/…',
    ' ',
    'short.example.com/a/b/c/d…',
  ])
})

it('finds runs of whole emoji: joined, toned, flags, keycaps, tags', () => {
  const runs = (text: string) =>
    emojiRuns(text).map(([start, end]) => text.slice(start, end))
  expect(runs('a👨‍👩‍👧b 👍🏽👋 🇯🇵🇺🇸')).toEqual(['👨‍👩‍👧', '👍🏽👋', '🇯🇵🇺🇸'])
  expect(runs('1️⃣ #️⃣ 🏴󠁧󠁢󠁳󠁣󠁴󠁿 ☃️')).toEqual(['1️⃣', '#️⃣', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '☃️'])
  // Drawn as text unless asked: © ™, a bare heart; digits are digits.
  expect(runs('© ™ ❤ ❤️ 2024')).toEqual(['❤️'])
})

it('sets emoji larger in text, not in links or code', () => {
  const text = 'ok 🎉 `🎉` 🎉link'
  const context: RichContext = {
    platform: 'telegram',
    entities: {
      text,
      list: [
        { type: 'code', offset: 6, length: 4 },
        {
          type: 'text_link',
          offset: 11,
          length: 6,
          url: 'https://example.test/',
        },
      ],
    },
  }
  const parts = richText(text, context)
  expect(parts.filter((part) => part.pictograph).map((p) => p.text)).toEqual([
    '🎉',
  ])
  expect(parts.find((part) => part.href)?.text).toBe('🎉link')
  // A search's mark splits a run no differently: whole emoji stay whole.
  const marked = richText('🎉🎉 party', {}, ['party'])
  expect(marked.map((part) => [part.text, !!part.pictograph])).toEqual([
    ['🎉🎉', true],
    [' ', false],
    ['party', false],
  ])
})
