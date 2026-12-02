import { expect, it } from 'vitest'
import { profileURL } from './platforms'
import { present } from './presentation'
import { qrPath } from './qr'
import { richContext, richText } from './rich-text'
import {
  asEmoji,
  clock,
  customEmoji,
  galleryAssets,
  hasReplyCard,
  linkPreview,
  postFiles,
  postOrigin,
  reactions,
  savedOriginal,
  telegramPost,
  topReactions,
} from './telegram'
import { asset, collection, entity } from './testing/api'

// Made-up channel and posts, as the server gives a Telegram capture.
const channel = entity({
  key: 'author',
  type: 'telegram.profile',
  external_id: '1500000001',
  context_only: true,
  data: {
    username: 'harbor_notes',
    name: 'Harbor Notes',
    metadata: { followers: 1280, protected: false, verified: false },
  },
})
function post(
  data: Record<string, unknown>,
  assets = [] as ReturnType<typeof asset>[],
) {
  const text = typeof data.text === 'string' ? data.text : ''
  return collection({
    id: 'c1',
    text,
    assets,
    graph: {
      root: 'post',
      entities: [
        entity({
          key: 'post',
          type: 'telegram.post',
          external_id: '1500000001:7',
          data: { text, ...data },
        }),
        channel,
      ],
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    },
  })
}

it('presents a channel post as any post, with what Telegram counts', () => {
  const view = present(
    post({ text: 'High tide', views: 107, forwards: 2, replies: 4 }),
  )
  expect(view).toMatchObject({
    name: 'Harbor Notes',
    handle: 'harbor_notes',
    body: 'High tide',
    profileHref: 'https://t.me/harbor_notes',
    locked: false,
  })
  expect(view.stats).toEqual({
    label: '动态统计',
    items: [
      { label: '浏览', value: '107' },
      { label: '转发', value: '2' },
      { label: '评论', value: '4' },
    ],
  })
})

it('links a channel by its username, a private one by its id', () => {
  expect(
    profileURL({ type: 'telegram.profile', username: 'harbor_notes' }),
  ).toBe('https://t.me/harbor_notes')
  expect(
    profileURL({ type: 'telegram.profile', external_id: '1500000002' }),
  ).toBe('https://t.me/c/1500000002')
  expect(profileURL({ type: 'telegram.profile' })).toBeUndefined()
})

it("sets a post's text as its own formatting says", () => {
  const item = post({
    text: 'High tide at 6, see the table by @tide_office',
    entities: [
      { type: 'bold', offset: 0, length: 9 },
      { type: 'italic', offset: 5, length: 9 },
      {
        type: 'text_link',
        offset: 24,
        length: 5,
        url: 'https://example.test/t',
      },
      // Out of range, and a link that is none: both left alone.
      { type: 'code', offset: 90, length: 4 },
      { type: 'text_link', offset: 16, length: 3, url: 'javascript:alert(1)' },
    ],
  })
  const parts = richText(item.text!, richContext(item))
  expect(
    parts.map((part) => [part.text, part.styles ?? [], part.href ?? '']),
  ).toEqual([
    ['High ', ['bold'], ''],
    ['tide', ['bold', 'italic'], ''],
    [' at 6', ['italic'], ''],
    [', see the ', [], ''],
    ['table', [], 'https://example.test/t'],
    [' by ', [], ''],
    ['@tide_office', [], 'https://t.me/tide_office'],
  ])
  // Another text is not the one the entities were written for.
  expect(
    richText('High tide', richContext(item)).some((part) => part.styles),
  ).toBe(false)
})

it('says where a post came from', () => {
  const forwarded = telegramPost(
    post({
      forwarded_from: {
        name: 'Tide Office',
        username: 'tide_office',
        url: 'https://t.me/tide_office/88',
      },
      reply_to: {
        post_id: '1500000001:5',
        url: 'https://t.me/harbor_notes/5',
        quote: 'When?',
      },
    }),
  )!
  expect(postOrigin(forwarded)).toEqual({
    forwarded: { name: 'Tide Office', href: 'https://t.me/tide_office/88' },
    reply: { href: 'https://t.me/harbor_notes/5', quote: 'When?' },
  })
  // A hidden source leaves a name alone; an address that is none is dropped.
  expect(
    postOrigin(
      telegramPost(
        post({
          forwarded_from: { name: 'Someone', url: 'javascript:alert(1)' },
        }),
      )!,
    ),
  ).toEqual({ forwarded: { name: 'Someone' } })
  // A user has no post to open, whatever their username.
  expect(
    postOrigin(
      telegramPost(
        post({
          forwarded_from: {
            user_id: '4200000001',
            name: 'Wren',
            username: 'wren',
          },
        }),
      )!,
    ),
  ).toEqual({ forwarded: { name: 'Wren' } })
  // The original saved here opens here.
  expect(postOrigin(forwarded, false, '/collection/c9').forwarded).toEqual({
    name: 'Tide Office',
    href: '/collection/c9',
  })
  expect(postOrigin(telegramPost(post({}))!)).toEqual({})
  // With the reply shown as a card, only the text it quotes stays.
  expect(postOrigin(forwarded, true)).toEqual({
    forwarded: { name: 'Tide Office', href: 'https://t.me/tide_office/88' },
    quote: 'When?',
  })
})

it("finds the forwarded post's collection when it is saved", () => {
  const item = post({ forwarded_from: { name: 'Tide Office', post_id: 88 } })
  expect(savedOriginal(item)).toBeUndefined()
  item.graph!.entities.push(
    entity({
      key: 'original',
      type: 'telegram.post',
      external_id: '1500000003:88',
      context_only: true,
      data: { text: '' },
    }),
  )
  item.graph!.relations.push({
    source: 'post',
    target: 'original',
    type: 'reposted',
  })
  expect(savedOriginal(item)).toBeUndefined()
  item.graph!.entities.at(-1)!.saved_collection_id = 'c9'
  expect(savedOriginal(item)).toBe('/collection/c9')
})

it('knows whether a reply has a card of its own', () => {
  const item = post({})
  expect(hasReplyCard(item)).toBe(false)
  item.graph!.relations.push({
    source: 'post',
    target: 'replied',
    type: 'replied',
  })
  expect(hasReplyCard(item)).toBe(true)
})

it('reads the link preview and the reactions', () => {
  const item = telegramPost(
    post({
      link_preview: {
        url: 'https://example.test/tides',
        site_name: 'Example',
        title: 'Tides this week',
      },
      reactions: [
        { emoji: '👍', count: 12 },
        { custom_emoji_id: '53', count: 3 },
        { paid: true, count: 1 },
        { emoji: '🌊', count: 0 },
      ],
    }),
  )!
  expect(linkPreview(item)).toEqual({
    url: 'https://example.test/tides',
    site: 'Example',
    title: 'Tides this week',
    description: undefined,
  })
  expect(reactions(item)).toEqual([
    { label: '👍', count: 12 },
    { label: '•', count: 3 },
    { label: '⭐', count: 1 },
  ])
})

it('lists files apart from the gallery, each with what the post says of it', () => {
  const photo = asset({ id: 'a1', kind: 'image', mime: 'image/jpeg' })
  const pdf = asset({
    id: 'a2',
    kind: 'file',
    mime: 'application/pdf',
    size: 2048,
    file_name: 'tides.pdf',
  })
  const big = asset({
    id: 'a3',
    kind: 'file',
    state: 'removed',
    mime: undefined,
    size: 0,
    oversize: true,
    source_size: 5 * 1024 ** 3,
  })
  const item = post(
    {
      media: [
        { type: 'photo' },
        { type: 'document', file_name: 'tides.pdf', mime: 'application/pdf' },
        { type: 'audio', mime: 'audio/mpeg', duration: 185, title: 'Swell' },
      ],
    },
    [photo, pdf, big],
  )
  expect(galleryAssets(item.assets).map((a) => a.id)).toEqual(['a1'])
  expect(postFiles(item).map((file) => [file.asset.id, file.info])).toEqual([
    [
      'a2',
      {
        type: 'document',
        name: 'tides.pdf',
        mime: 'application/pdf',
        size: 2048,
        duration: undefined,
        title: undefined,
        performer: undefined,
      },
    ],
    [
      'a3',
      {
        type: 'audio',
        name: undefined,
        mime: 'audio/mpeg',
        size: 5 * 1024 ** 3,
        duration: 185,
        title: 'Swell',
        performer: undefined,
      },
    ],
  ])
})

it('reads a length as a clock does', () => {
  expect([5, 65, 3723].map(clock)).toEqual(['0:05', '1:05', '1:02:03'])
})

it('draws a QR code as one path in a square', () => {
  const { size, d } = qrPath('tg://login?token=Zml4dHVyZS10b2tlbi0x')
  expect(size).toBeGreaterThan(21)
  expect(d).toMatch(/^(?:M\d+ \d+h\d+v1h-\d+z)+$/)
  expect(qrPath('tg://login?token=another').d).not.toBe(d)
})

it('shows a saved custom emoji as itself, any other as the emoji it stands for', () => {
  const item = post({
    text: '🌊 high 🔥 ⭐',
    entities: [
      { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '51' },
      { type: 'custom_emoji', offset: 8, length: 2, custom_emoji_id: '52' },
      // Not saved (yet): no asset.
      { type: 'custom_emoji', offset: 11, length: 1, custom_emoji_id: '53' },
    ],
    custom_emoji: ['51', '52', '53'],
  })
  const root = telegramPost(item)!
  root.assets = [
    asset({
      id: 'e2',
      purpose: 'emoji',
      position: 2,
      kind: 'video',
      alt_text: '🔥',
      url: '/media/e2.webm',
    }),
    asset({
      id: 'e1',
      purpose: 'emoji',
      position: 1,
      alt_text: '🌊',
      url: '/media/e1.webp',
    }),
    asset({ id: 'e3', purpose: 'emoji', position: 3, state: 'queued' }),
  ]
  expect([...customEmoji(root)]).toEqual([
    ['51', { url: '/media/e1.webp', video: false, alt: '🌊' }],
    ['52', { url: '/media/e2.webm', video: true, alt: '🔥' }],
  ])
  const parts = richText('🌊 high 🔥 ⭐', richContext(item))
  expect(
    parts.map((part) => [part.text, part.emoji?.url, !!part.pictograph]),
  ).toEqual([
    ['🌊', '/media/e1.webp', false],
    [' high ', undefined, false],
    ['🔥', '/media/e2.webm', false],
    [' ', undefined, false],
    // The emoji it stands for, as any other emoji in the text.
    ['⭐', undefined, true],
  ])
})

it('orders reactions by count, a saved custom one as its image; a row shows three', () => {
  const item = post({
    custom_emoji: ['51'],
    reactions: [
      { emoji: '🌊', count: 2 },
      { custom_emoji_id: '51', count: 9 },
      { emoji: '🔥', count: 5 },
      { custom_emoji_id: '52', count: 4 },
      { paid: true, count: 1 },
    ],
  })
  const root = telegramPost(item)!
  root.assets = [
    asset({
      id: 'e1',
      purpose: 'emoji',
      position: 1,
      alt_text: '🐳',
      url: '/media/e1.webp',
    }),
  ]
  const list = reactions(root)
  expect(list).toEqual([
    {
      label: '🐳',
      count: 9,
      emoji: { url: '/media/e1.webp', video: false, alt: '🐳' },
    },
    { label: '🔥', count: 5 },
    { label: '•', count: 4 },
    { label: '🌊', count: 2 },
    { label: '⭐', count: 1 },
  ])
  const top = topReactions(list)
  expect(top.shown.map((r) => r.count)).toEqual([9, 5, 4])
  expect(top.more).toBe(2)
  expect(topReactions(list.slice(0, 2)).more).toBe(0)
})

it('an animated custom emoji is its Lottie file, with its still', () => {
  const item = post({ custom_emoji: ['54'] })
  const root = telegramPost(item)!
  root.assets = [
    asset({
      id: 'e4',
      purpose: 'emoji',
      position: 1,
      kind: 'file',
      alt_text: '⭐',
      url: '/media/e4.tgs',
      thumbnail_url: '/media/e4-thumb.webp',
    }),
  ]
  expect(customEmoji(root).get('54')).toEqual({
    url: '/media/e4.tgs',
    video: false,
    lottie: true,
    poster: '/media/e4-thumb.webp',
    alt: '⭐',
  })
})

it('draws a reaction as an emoji, asking for it where the font would draw text', () => {
  expect(asEmoji('❤')).toBe('❤\u{FE0F}')
  expect(asEmoji('☺')).toBe('☺\u{FE0F}')
  // Already asked for, drawn as emoji anyway, or not to be: unchanged.
  for (const kept of ['❤️', '😨', '👍🏽', '❤️‍🔥', '©', '®', '™', '1', '#', '•'])
    expect(asEmoji(kept)).toBe(kept)
  const item = post({ reactions: [{ emoji: '❤', count: 1 }] })
  expect(reactions(telegramPost(item)!)).toEqual([
    { label: '❤\u{FE0F}', count: 1 },
  ])
})

it('links a mention to the saved channel of that name, else to t.me', () => {
  const item = post({ text: 'Ask @tide_office' })
  const href = () =>
    richText('Ask @tide_office', richContext(item)).find((part) => part.href)
      ?.href
  expect(href()).toBe('https://t.me/tide_office')
  // The capture's reference to it, linked by the server to its collection.
  item.graph!.entities.push(
    entity({
      key: 'mention_1',
      type: 'telegram.profile',
      external_id: 'handle:tide_office',
      context_only: true,
      saved_collection_id: 'c9',
      data: { username: 'tide_office', name: 'tide_office', metadata: {} },
    }),
  )
  item.graph!.relations.push({
    source: 'post',
    target: 'mention_1',
    type: 'mentions',
  })
  expect(href()).toBe('/collection/c9')
})
