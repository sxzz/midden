import { describe, expect, test } from 'vitest'
import { appURL, miniAppLink, startParam } from './links.ts'
import { collages, videoSize } from './media.ts'
import {
  deliveryParts,
  OVERSIZED_LIVE,
  sendableAssets,
  VIDEO_PENDING,
  withNotes,
  withOversized,
  type Part,
} from './parts.ts'
import {
  collectionMessage,
  commandsFor,
  helpText,
  progressMessage,
  waitLabel,
} from './presentation.ts'
import { joinSections, richMessage, richText, sectionsOf } from './rich.ts'
import { addressedText, chunks, messageLinks, threadLinks } from './text.ts'
import type { AssetView, CollectionView } from '#library/views.ts'

const asset = (id: string, extra: Partial<AssetView> = {}): AssetView => ({
  id,
  position: 0,
  state: 'ready',
  kind: 'image',
  sensitive: false,
  size: 10,
  mime: 'image/png',
  ...extra,
})

const collection = (patch: Partial<CollectionView> = {}): CollectionView => ({
  id: '01a20000-0000-7000-8000-000000000001',
  url: 'https://x.com/a/status/1',
  external_id: '1',
  provider_id: 'fxtwitter',
  revision_id: 'r',
  text: 'hello',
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
      { key: 'post', type: 'x.post', external_id: '1', data: {} },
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
})

describe('text', () => {
  test('chunks never split a surrogate pair', () => {
    const parts = chunks('a😀b😀', 2)
    expect(parts.join('')).toBe('a😀b😀')
    expect(parts.every((p) => p.length <= 2)).toBe(true)
  })

  test('links come from entities and bare words, once each', () => {
    expect(
      messageLinks({
        text: '看 https://x.com/a/status/1 和 链接',
        entities: [
          { type: 'url', offset: 2, length: 24 },
          { type: 'text_link', offset: 29, length: 2, url: 'https://x.com/b' },
        ],
      }),
    ).toEqual(['https://x.com/a/status/1', 'https://x.com/b'])
  })

  test('a link Telegram marks without its scheme is an https one', () => {
    const text = '/p fake.test/p/1 和 HTTP://x.com/a'
    expect(
      messageLinks({
        text,
        entities: [
          { type: 'bot_command', offset: 0, length: 2 },
          { type: 'url', offset: 3, length: 13 },
          { type: 'url', offset: 19, length: 14 },
        ],
      }),
    ).toEqual(['https://fake.test/p/1', 'HTTP://x.com/a'])
  })

  test('links of the replied-to message follow the own links', () => {
    const own = {
      text: '@OurBot https://a.test/1',
      entities: [{ type: 'url', offset: 8, length: 16 }] as never,
    }
    const replied = {
      text: 'see https://b.test/2 and https://a.test/1',
      entities: [{ type: 'url', offset: 4, length: 16 }] as never,
    }
    expect(threadLinks({ ...own, reply_to_message: replied })).toEqual([
      'https://a.test/1',
      'https://b.test/2',
    ])
    expect(threadLinks(own)).toEqual(['https://a.test/1'])
    expect(threadLinks({ text: '@OurBot', reply_to_message: replied })).toEqual(
      ['https://b.test/2', 'https://a.test/1'],
    )
    expect(
      threadLinks({
        text: '@OurBot',
        reply_to_message: {
          caption: 'pic',
          caption_entities: [
            { type: 'text_link', offset: 0, length: 3, url: 'https://c.test' },
          ],
        },
      }),
    ).toEqual(['https://c.test'])
    expect(
      threadLinks({ text: '@OurBot', reply_to_message: { text: 'hi' } }),
    ).toEqual([])
  })

  test('groups need an @mention of this bot, or one of its commands', () => {
    const at = (
      text: string,
      offset: number,
      length: number,
      type = 'mention',
    ) =>
      addressedText(
        { text, entities: [{ type, offset, length } as never] },
        'OurBot',
        new Set(['usage', 'preview']),
      )
    expect(at('@ourbot https://x', 0, 7)).toEqual({
      addressed: true,
      text: 'https://x',
    })
    expect(at('@OurBotExtra https://x', 0, 12).addressed).toBe(false)
    expect(at('/usage@OurBot', 0, 13, 'bot_command').addressed).toBe(true)
    // A bare command is this bot's when it has it in groups and the
    // message starts with it; another bot's, or one it has only in
    // private, is not.
    expect(at('/usage', 0, 6, 'bot_command').addressed).toBe(true)
    expect(at('/preview on', 0, 8, 'bot_command')).toEqual({
      addressed: true,
      text: '/preview on',
    })
    expect(at('/usage@OtherBot', 0, 15, 'bot_command').addressed).toBe(false)
    expect(at('/start', 0, 6, 'bot_command').addressed).toBe(false)
    expect(at('see /usage', 4, 6, 'bot_command').addressed).toBe(false)
    expect(at('😀 @OurBot x', 3, 7).addressed).toBe(true)
  })
})

describe('commands', () => {
  test('each person gets only what they may use', () => {
    const names = (role: 'admin' | 'user', group: boolean) =>
      commandsFor(role, group).map((c) => c.name)
    // A user saves too, in private (Q142), and sees the library's totals,
    // read-only, as the admin does. In groups links are previewed, never
    // saved (Q18); the admin alone turns a group's previews on.
    for (const role of ['admin', 'user'] as const)
      expect(names(role, false)).toEqual([
        'start',
        'save',
        'p',
        'usage',
        'passkey',
        'login',
        'help',
      ])
    expect(names('user', true)).toEqual(['p', 'usage', 'help'])
    expect(names('admin', true)).toEqual(['p', 'preview', 'usage', 'help'])
    // In groups, help is the asker's alone.
    expect(
      commandsFor('user', true)
        .filter((c) => c.ephemeral)
        .map((c) => c.name),
    ).toEqual(['help'])
    expect(helpText('user', false)).toBe(
      '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。\n/start — 开始使用\n/save — 保存动态\n/p — 预览链接（不保存）\n/usage — 查看收藏库统计\n/passkey — 添加网页登录的通行密钥\n/login — 在浏览器中登录\n/help — 查看使用帮助',
    )
    expect(helpText('admin', true)).toBe(
      '提到 Bot 并附上支持的平台链接，或使用 /p，查看预览（不保存）；预览下的「收藏」保存到自己的收藏库。\n/p — 预览链接（不保存）\n/preview — 开关本群的链接预览\n/usage — 查看收藏库统计\n/help — 查看使用帮助',
    )
    // Platforms whose links are previewed in private say so there.
    const previewed = [
      { name: 'Bilibili', saves: false },
      { name: 'Fake', saves: true },
    ]
    expect(helpText('user', false, previewed).split('\n').slice(0, 3)).toEqual([
      '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。',
      'Bilibili 链接只预览，不保存。',
      'Fake 链接默认只预览，按「收藏」保存。',
    ])
    expect(helpText('user', true, previewed)).toBe(helpText('user', true))
  })
})

describe('presentation', () => {
  test('a post message: no id, author linked, body as it is', () => {
    const message = collectionMessage(collection(), 'complete', {
      miniApp: 'MiddenBot',
    })
    const id = collection().id
    expect(message.text).toBe('Author：\nhello')
    expect(message.entities).toEqual([
      {
        type: 'text_link',
        offset: 0,
        length: 6,
        url: 'https://x.com/someone',
      },
    ])
    // The source and the Mini App: links, so groups show them too. The id
    // is in the link alone.
    expect(message.keyboard).toEqual([
      [
        { text: '原帖', url: 'https://x.com/a/status/1' },
        {
          text: '在小程序中打开',
          url: `https://t.me/MiddenBot?startapp=c_${id}`,
        },
      ],
    ])
    // As a rich message: a paragraph; the buttons stay a keyboard under it.
    expect(richMessage(message.sections!)).toEqual({
      blocks: [
        {
          type: 'paragraph',
          text: [
            { type: 'url', text: 'Author', url: 'https://x.com/someone' },
            '：\nhello',
          ],
        },
      ],
    })
    // Without the Mini App, the source alone.
    expect(collectionMessage(collection(), 'complete').keyboard).toEqual([
      [{ text: '原帖', url: 'https://x.com/a/status/1' }],
    ])
  })

  test('media descriptions fold away in a rich message; a plain one heads them', () => {
    const message = collectionMessage(
      collection({
        assets: [
          asset('a', { alt_text: 'A harbor' }),
          asset('b', { position: 1, alt_text: 'Boats' }),
        ],
      }),
      'complete',
    )
    expect(message.text).toBe(
      'Author：\nhello\n\n媒体描述：\n媒体 1：A harbor\n媒体 2：Boats',
    )
    expect(richMessage(message.sections!).blocks[1]).toEqual({
      type: 'details',
      summary: '媒体描述',
      blocks: [{ type: 'paragraph', text: '媒体 1：A harbor\n媒体 2：Boats' }],
    })
  })

  test('a profile message links the profile on its platform', () => {
    const profile = collection({
      url: 'https://www.instagram.com/someone/',
      graph: {
        root: 'p',
        entities: [
          {
            key: 'p',
            type: 'instagram.profile',
            external_id: '9',
            data: { username: 'someone', name: 'Some One' },
          },
        ],
        relations: [],
      },
    })
    expect(
      collectionMessage(profile, 'complete', {
        miniApp: 'MiddenBot',
        platform: 'Instagram',
      }).keyboard,
    ).toEqual([
      [
        {
          text: '在 Instagram 查看',
          url: 'https://www.instagram.com/someone/',
        },
        {
          text: '在小程序中打开',
          url: `https://t.me/MiddenBot?startapp=c_${profile.id}`,
        },
      ],
    ])
  })

  test('a channel or Threads profile is a profile too, on its own platform', () => {
    const profileOf = (type: string, url: string, username: string) =>
      collection({
        url,
        graph: {
          root: 'p',
          entities: [
            {
              key: 'p',
              type,
              external_id: '9',
              data: { username, name: 'Harbor Notes' },
            },
          ],
          relations: [],
        },
      })
    const channel = collectionMessage(
      profileOf('telegram.profile', 'https://t.me/harbor', 'harbor'),
      'complete',
      { platform: 'Telegram' },
    )
    expect(channel.keyboard).toEqual([
      [{ text: '在 Telegram 查看', url: 'https://t.me/harbor' }],
    ])
    expect(channel.text).toBe('Harbor Notes\n@harbor')
    expect(channel.entities).toEqual([
      {
        type: 'text_link',
        offset: 0,
        length: 12,
        url: 'https://t.me/harbor',
      },
    ])
    const threads = collectionMessage(
      profileOf('threads.profile', 'https://www.threads.com/@orla', 'orla'),
      'complete',
      { platform: 'Threads' },
    )
    expect(threads.keyboard[0]).toEqual([
      { text: '在 Threads 查看', url: 'https://www.threads.com/@orla' },
    ])
  })

  test('an empty body shows only the author; reasons are translated once', () => {
    const message = collectionMessage(
      collection({
        text: '',
        warnings: ['动态不存在或已删除'],
        assets: [asset('a', { state: 'failed', error: '动态不存在或已删除' })],
      }),
      'partial',
    )
    expect(message.text).toBe(
      'Author\n\n部分内容未保存\n\n未完整保存原因：动态不存在或已删除',
    )
  })

  test('Mini App links open the Main Mini App with what they name', () => {
    expect(miniAppLink('MiddenBot')).toBe('https://t.me/MiddenBot?startapp')
    const id = '01a20000-0000-7000-8000-000000000001'
    const token = 'A'.repeat(43)
    expect(
      [
        startParam.collection(id),
        startParam.record(id),
        startParam.invite(token),
        startParam.bind(token),
      ].map((param) => miniAppLink('MiddenBot', param)),
    ).toEqual([
      `https://t.me/MiddenBot?startapp=c_${id}`,
      `https://t.me/MiddenBot?startapp=r_${id}`,
      `https://t.me/MiddenBot?startapp=i_${token}`,
      `https://t.me/MiddenBot?startapp=b_${token}`,
    ])
    // startapp takes letters, digits, _ and - only, up to 512.
    expect(() => miniAppLink('MiddenBot', 'a b')).toThrow()
    expect(() => miniAppLink('MiddenBot', 'a'.repeat(513))).toThrow()
  })

  test('a queued capture is being fetched unless its job waits', () => {
    expect(waitLabel(undefined)).toBe('正在采集')
    expect(waitLabel('queue')).toBe('排队中')
    expect(waitLabel('retry')).toBe('等待重试')
    expect(waitLabel('rate_limit')).toBe('限流中')
  })

  test('progress controls follow the collection state', () => {
    const base = {
      submissionId: 's',
      collectionId: 'c',
      url: 'https://x.com/a',
      input: 'https://x.com/a',
      rootState: 'complete',
      rootError: '',
      total: 5,
      complete: 2,
      partial: 2,
      failed: 1,
      known: 0,
      done: false,
      stopped: false,
      pageError: false,
      reasons: [{ reason: '存储空间不足', count: 2 }],
    }
    const keyboard = (p: typeof base, miniApp?: string, platform = 'X') =>
      progressMessage(p, { miniApp, platform }).keyboard!
    expect(keyboard(base, 'MiddenBot')).toEqual([
      [{ text: '在 X 查看', url: 'https://x.com/a' }],
      [{ text: '中止', callback_data: '/collection_stop s' }],
      [
        {
          text: '在小程序查看进度',
          url: 'https://t.me/MiddenBot?startapp=r_s',
        },
      ],
      [{ text: '在小程序中打开', url: 'https://t.me/MiddenBot?startapp=c_c' }],
    ])
    // Done or stopped: nothing to stop, nothing more to fetch from here.
    expect(keyboard({ ...base, done: true }).map((r) => r[0]!.text)).toEqual([
      '在 X 查看',
    ])
    expect(keyboard({ ...base, stopped: true }).map((r) => r[0]!.text)).toEqual(
      ['在 X 查看'],
    )
    // The button names the link's platform, whichever it is.
    for (const [url, name] of [
      ['https://www.instagram.com/a/', 'Instagram'],
      ['https://www.threads.com/@a', 'Threads'],
      ['https://t.me/harbor', 'Telegram'],
    ])
      expect(keyboard({ ...base, url }, undefined, name)[0]).toEqual([
        { text: `在 ${name} 查看`, url },
      ])
    // A link no platform here names: no platform's name on it.
    expect(
      keyboard({ ...base, url: 'https://example.com/a' }, undefined, '')[0],
    ).toEqual([{ text: '查看原链接', url: 'https://example.com/a' }])
    expect(progressMessage(base).text).toContain(
      '内容不完整 2 · 失败 1 · 进行中 0',
    )
    expect(progressMessage(base).text).toContain('存储空间不足（2 条）')
    expect(progressMessage(base).text).not.toContain('新增')
    expect(progressMessage({ ...base, added: 3, updated: 4 }).text).toContain(
      '其中新增 3 · 更新 4',
    )
    // The reasons fold away in a rich message.
    const rendered = progressMessage(base, { platform: 'X' })
    expect(richMessage(rendered.sections!).blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'paragraph',
      'details',
    ])
    // Of those in progress, the ones waiting for a rate limit.
    const limited = { ...base, complete: 0, limited: 2 }
    expect(progressMessage(limited).text).toContain('进行中 2（限流中 2）')
  })
})

describe('deliveryParts', () => {
  const kinds = (parts: Part[]) =>
    parts.map((p) => (p.kind === 'media' ? p.assets.length : p.kind))

  test('no media: the text alone, in plain parts of 3500', () => {
    const parts = deliveryParts(
      [
        {
          text: 'x'.repeat(5000),
          entities: [{ type: 'bold', offset: 3450, length: 100 }],
        },
      ],
      [],
    )
    expect(kinds(parts)).toEqual(['text', 'text'])
    expect(parts[0]).toMatchObject({
      text: 'x'.repeat(3500),
      entities: [{ type: 'bold', offset: 3450, length: 50 }],
    })
    expect(parts[1]).toMatchObject({
      text: 'x'.repeat(1500),
      entities: [{ type: 'bold', offset: 0, length: 50 }],
    })
  })

  test('one medium carries the text as its caption, a folded part as an expandable quote', () => {
    const parts = deliveryParts(
      [
        { text: 'A：\nhi', entities: [{ type: 'bold', offset: 0, length: 1 }] },
        { summary: '媒体描述', text: '媒体 1：a cat' },
      ],
      [asset('a')],
    )
    expect(parts).toEqual([
      {
        kind: 'captioned',
        asset: asset('a'),
        text: 'A：\nhi\n\n媒体描述：\n媒体 1：a cat',
        entities: [
          { type: 'bold', offset: 0, length: 1 },
          { type: 'expandable_blockquote', offset: 13, length: 10 },
        ],
      },
    ])
  })

  test('a caption over 1024 characters: the medium alone, then the text', () => {
    const parts = deliveryParts([{ text: 'x'.repeat(1025) }], [asset('a')])
    expect(kinds(parts)).toEqual([1, 'text'])
    expect(
      deliveryParts([{ text: 'x'.repeat(1024) }], [asset('a')]).map(
        (p) => p.kind,
      ),
    ).toEqual(['captioned'])
  })

  test('two to ten: an album, then the text', () => {
    const parts = deliveryParts(
      [{ text: 't' }],
      Array.from({ length: 4 }, (_, i) => asset(`p${i}`)),
    )
    expect(kinds(parts)).toEqual([4, 'text'])
  })

  test('over ten: albums of ten, one left over takes the caption, more an album and the text', () => {
    const photos = (n: number) =>
      Array.from({ length: n }, (_, i) => asset(`p${i}`))
    expect(kinds(deliveryParts([{ text: 't' }], photos(11)))).toEqual([
      10,
      'captioned',
    ])
    expect(kinds(deliveryParts([{ text: 't' }], photos(13)))).toEqual([
      10,
      3,
      'text',
    ])
  })

  test('files never share an album with photos and videos: theirs follow, each in order', () => {
    const parts = deliveryParts(
      [{ text: 't' }],
      [
        asset('w', { mime: 'video/webm' }),
        asset('p1'),
        asset('g', { mime: 'image/gif' }),
        asset('v', { kind: 'video', mime: 'video/mp4' }),
        asset('f', { kind: 'file', mime: 'application/pdf' }),
      ],
    )
    expect(
      parts.map((p) =>
        p.kind === 'media'
          ? p.assets.map((a) => a.id)
          : p.kind === 'captioned'
            ? [p.asset.id, p.kind]
            : p.kind,
      ),
    ).toEqual([['p1', 'v'], ['w', 'g', 'f'], 'text'])
  })

  test('oversized files become a notice in the text', () => {
    const { assets, oversized } = sendableAssets([
      asset('big', { size: 50_000_001 }),
      asset('bigger', { size: 60_000_000 }),
    ])
    expect(
      deliveryParts(withOversized([{ text: 't' }], oversized), assets),
    ).toEqual([
      {
        kind: 'text',
        text: 't\n\n文件超过 Telegram 大小限制，请在网页查看。\n文件超过 Telegram 大小限制，请在网页查看。',
        entities: [],
      },
    ])
  })
})

describe('notes under a message', () => {
  const paragraphs = (sections: Parameters<typeof richMessage>[0]) =>
    richMessage(sections).blocks.map((b) =>
      b.type === 'paragraph' ? b.text : b.type,
    )

  test('one block, an empty line under the text, the notes on lines of their own', () => {
    const sections = withNotes(
      [{ text: 'Author：\nhello' }],
      [OVERSIZED_LIVE, VIDEO_PENDING],
    )
    const block = `${OVERSIZED_LIVE}\n${VIDEO_PENDING}`
    // Paragraphs of a rich message sit with no space between them: the
    // notes go into the text's own paragraph, after an empty line.
    expect(paragraphs(sections)).toEqual([`Author：\nhello\n\n${block}`])
    expect(joinSections(sections).text).toBe(`Author：\nhello\n\n${block}`)
  })

  test('alone, with no empty line before them; none, nothing', () => {
    const sections = withNotes([{ text: '' }], [OVERSIZED_LIVE, VIDEO_PENDING])
    const block = `${OVERSIZED_LIVE}\n${VIDEO_PENDING}`
    expect(paragraphs(sections)).toEqual([block])
    expect(joinSections(sections).text).toBe(block)
    expect(withNotes([{ text: 't' }], [])).toEqual([{ text: 't' }])
  })

  test('under a folded part, a paragraph of their own', () => {
    const sections = withNotes(
      [{ text: 't' }, { summary: '媒体描述', text: '媒体 1：海' }],
      [VIDEO_PENDING],
    )
    expect(paragraphs(sections)).toEqual(['t', 'details', VIDEO_PENDING])
  })
})

describe('collages', () => {
  test('one up to twelve, more as even as can be, never a lone one', () => {
    const sizes = (n: number) =>
      collages(Array.from({ length: n }, (_, i) => i)).map((c) => c.length)
    expect(sizes(1)).toEqual([1])
    expect(sizes(11)).toEqual([11])
    expect(sizes(12)).toEqual([12])
    expect(sizes(13)).toEqual([7, 6])
    expect(sizes(20)).toEqual([10, 10])
    expect(sizes(25)).toEqual([9, 8, 8])
    expect(sizes(36)).toEqual([12, 12, 12])
  })
})

describe('video sizes', () => {
  test('come from the asset, with nothing run on the file', () => {
    expect(videoSize(asset('v', { width: 1920, height: 1080 }))).toEqual({
      width: 1920,
      height: 1080,
    })
    expect(videoSize(asset('v'))).toBeUndefined()
    expect(videoSize(asset('v', { width: 70_000, height: 10 }))).toBeUndefined()
  })
})

describe('the web app’s addresses', () => {
  test('are plain paths under the app, with no fragment', () => {
    expect(appURL('https://midden.test/', '/captures/x').href).toBe(
      'https://midden.test/captures/x',
    )
    expect(appURL('https://midden.test', '/settings/admin').href).toBe(
      'https://midden.test/settings/admin',
    )
    // The route's query, then the app address's own (a cache-buster).
    expect(
      appURL('https://midden.test/?v=2', '/captures?dialog=accounts').href,
    ).toBe('https://midden.test/captures?dialog=accounts&v=2')
  })
})

describe('rich messages', () => {
  test('entities become rich text; ones out of the text or overlapping are left out', () => {
    expect(richText('plain')).toBe('plain')
    expect(
      richText('see abc and def', [
        { type: 'code', offset: 4, length: 3 },
        { type: 'bold', offset: 5, length: 5 },
        { type: 'text_link', offset: 12, length: 3, url: 'https://e.test/' },
        { type: 'italic', offset: 14, length: 9 },
      ]),
    ).toEqual([
      'see ',
      { type: 'code', text: 'abc' },
      ' and ',
      { type: 'url', text: 'def', url: 'https://e.test/' },
    ])
  })

  test('a plain reply splits at its blank lines', () => {
    const sections = sectionsOf('one\n\ntwo x', [
      { type: 'code', offset: 9, length: 1 },
    ])
    expect(sections).toEqual([
      { text: 'one', entities: [] },
      { text: 'two x', entities: [{ type: 'code', offset: 4, length: 1 }] },
    ])
    expect(richMessage(sections).blocks).toEqual([
      { type: 'paragraph', text: 'one' },
      {
        type: 'paragraph',
        text: ['two ', { type: 'code', text: 'x' }],
      },
    ])
  })
})
