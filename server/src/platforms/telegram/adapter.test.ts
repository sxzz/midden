import { Buffer } from 'node:buffer'
import { describe, expect, test } from 'vitest'
import { isProviderFailure, rateLimitedKey } from '../platform.ts'
import { FetchRequest, type FetchResponse } from '../protocol.ts'
import { status } from '../rpc.ts'
import { encodeCredential } from './credential.ts'
import { rpcError } from './errors.ts'
import { memoryPeers } from './peers.ts'
import { resolveTarget } from './resolve.ts'
import {
  CREDENTIAL,
  documentMedia,
  emojiDocument,
  FakeTelegram,
  messageFixture,
  photoMedia,
} from './test-fixtures.ts'
import { createTelegramPlatform } from './index.ts'
import type { TL } from './api.ts'

const CHANNEL = '1500000001'
const signal = () => AbortSignal.timeout(5000)

function setup() {
  const telegram = new FakeTelegram()
  const peers = memoryPeers()
  const platform = createTelegramPlatform({ connector: telegram, peers })
  const fetch = (url: string, extra: Partial<FetchRequest> = {}) =>
    platform.fetch(
      FetchRequest.fromPartial({
        ...resolveTarget(url),
        providerId: 'telegram-session',
        connectionId: 'one',
        accessScope: 'connection:one',
        credential: encodeCredential(CREDENTIAL),
        ...extra,
      }),
      signal(),
    )
  return { telegram, peers, platform, fetch }
}

const data = (result: FetchResponse, key = result.graph!.root) =>
  JSON.parse(
    Buffer.from(
      result.graph!.entities.find((e) => e.key === key)!.dataJson,
    ).toString(),
  )

async function failure(run: Promise<unknown>) {
  const error = await run.then(
    () => undefined,
    (error) => error,
  )
  if (!isProviderFailure(error)) throw new Error('expected a provider failure')
  return error
}

describe('links', () => {
  test.each([
    ['https://t.me/harbor_notes', 'profile', 'handle:harbor_notes'],
    ['https://t.me/Harbor_Notes/', 'profile', 'handle:harbor_notes'],
    ['https://t.me/s/harbor_notes', 'profile', 'handle:harbor_notes'],
    ['https://telegram.me/harbor_notes', 'profile', 'handle:harbor_notes'],
    ['https://t.me/harbor_notes/42', 'post', 'handle:harbor_notes:42'],
    ['https://t.me/s/harbor_notes/42', 'post', 'handle:harbor_notes:42'],
    ['https://t.me/harbor_notes/42?single', 'post', 'handle:harbor_notes:42'],
    ['https://t.me/c/1500000001/42', 'post', '1500000001:42'],
    ['https://t.me/c/1500000001', 'profile', '1500000001'],
  ])('%s is a %s', (url, kind, externalId) => {
    expect(resolveTarget(url)).toMatchObject({
      platform: 'telegram',
      kind,
      externalId,
    })
  })

  test('a channel link is a collection; a post link is not', () => {
    expect(resolveTarget('https://t.me/harbor_notes')).toMatchObject({
      url: 'https://t.me/harbor_notes',
      collection: true,
      refreshOnSubmit: true,
    })
    expect(resolveTarget('https://t.me/harbor_notes/42')).toMatchObject({
      url: 'https://t.me/harbor_notes/42',
      collection: false,
    })
  })

  test.each([
    'https://t.me/+AbCdEfGhIjKlMnOp',
    'https://t.me/joinchat/AbCdEfGhIjKlMnOp',
    'https://t.me/addstickers/Fixture',
    'https://t.me/c/1500000001/7/42',
    'https://t.me/harbor_notes/42/7',
    'https://t.me/ab',
    'https://t.me/',
    'https://t.me/harbor_notes/abc',
    'https://example.test/harbor_notes',
  ])('%s is no channel or post', (url) => {
    expect(() => resolveTarget(url)).toThrow('不支持的 Telegram 链接')
  })
})

describe('a channel', () => {
  test('is kept by its id, with its profile and counts', async () => {
    const { telegram, fetch } = setup()
    telegram.add({ pinned: 3 }, [messageFixture(CHANNEL, 3)])
    const result = await fetch('https://t.me/harbor_notes')
    expect(result.externalId).toBe('handle:harbor_notes')
    expect(result.canonicalTarget).toMatchObject({
      url: 'https://t.me/harbor_notes',
      kind: 'profile',
      externalId: CHANNEL,
      collection: true,
    })
    expect(data(result)).toEqual({
      username: 'harbor_notes',
      name: 'Harbor Notes',
      avatar_url: expect.stringContaining('photo='),
      metadata: {
        protected: false,
        verified: false,
        url: 'https://t.me/harbor_notes',
        description: 'Tide tables and harbour photos.',
        followers: 1280,
        created_at: '2023-11-14T22:13:20.000Z',
        pinned_posts: [`${CHANNEL}:3`],
      },
    })
    expect(result.resources).toEqual([
      expect.objectContaining({
        kind: 'image',
        purpose: 'avatar',
        immutableKey: `telegram:photo:61000000000${CHANNEL}`,
        url: `https://t.me/c/${CHANNEL}?photo=61000000000${CHANNEL}&dc=4&via=harbor_notes`,
        thumbnailUrl: `https://t.me/c/${CHANNEL}?photo=61000000000${CHANNEL}&dc=4&size=small&via=harbor_notes`,
      }),
    ])
    expect(result.text).toBe('Tide tables and harbour photos.')
    // The answers are kept as the capture's raw responses.
    expect(result.sourceResponses.map((s) => s.sourceUrl)).toEqual([
      `mtproto://telegram/channels.getFullChannel?channel=${CHANNEL}`,
      `mtproto://telegram/messages.getHistory?channel=${CHANNEL}&offset_id=0&limit=100`,
    ])
  })

  test('asks for a username once: the hash it learned serves afterwards', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [messageFixture(CHANNEL, 1)])
    await fetch('https://t.me/harbor_notes')
    await fetch('https://t.me/harbor_notes')
    // By id, as a saved channel is asked for again.
    await fetch('https://t.me/harbor_notes', { externalId: CHANNEL })
    expect(telegram.count('contacts.resolveUsername')).toBe(1)
    expect(telegram.count('channels.getFullChannel')).toBe(3)
  })

  test('a private one is found among the channels the account is in', async () => {
    const { telegram, fetch } = setup()
    telegram.add({ id: '1500000002', username: '', joined: true, photo: false })
    const result = await fetch('https://t.me/c/1500000002')
    expect(telegram.count('messages.getDialogs')).toBe(1)
    expect(data(result)).toMatchObject({
      username: '',
      metadata: { protected: true, url: 'https://t.me/c/1500000002' },
    })
    expect(result.canonicalTarget?.url).toBe('https://t.me/c/1500000002')
    await fetch('https://t.me/c/1500000002')
    expect(telegram.count('messages.getDialogs')).toBe(1)
  })

  test('one the account is not in says so', async () => {
    const { telegram, fetch } = setup()
    telegram.add({ id: '1500000002', username: '' })
    const error = await failure(fetch('https://t.me/c/1500000002'))
    expect(error.code).toBe(status.PERMISSION_DENIED)
    expect(error.message).toBe('采集账号看不到这个频道：私有频道需要账号先加入')
  })

  test('a group is not a channel', async () => {
    const { telegram, fetch } = setup()
    telegram.add({ group: true, username: 'harbor_chat' })
    const error = await failure(fetch('https://t.me/harbor_chat'))
    expect(error.code).toBe(status.FAILED_PRECONDITION)
    expect(error.message).toContain('只支持频道')
  })

  test('an unused username is not found', async () => {
    const { fetch } = setup()
    const error = await failure(fetch('https://t.me/nobody_here'))
    expect(error.code).toBe(status.NOT_FOUND)
  })

  test('a username that moved to another channel is asked for again', async () => {
    const { telegram, peers, fetch } = setup()
    telegram.add({ id: '1500000009', username: 'old_name' })
    await fetch('https://t.me/old_name')
    // The first channel gives the name up; another takes it.
    telegram.channels.get('1500000009')!.channel.username = 'renamed'
    telegram.add({ id: '1500000010', username: 'old_name', title: 'Newcomer' })
    const result = await fetch('https://t.me/old_name')
    expect(result.canonicalTarget?.externalId).toBe('1500000010')
    expect(peers.byUsername('one', 'old_name')?.id).toBe('1500000010')
  })
})

describe('a timeline', () => {
  test('lists posts newest first, an album as one, each with its prefetch', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 1),
      messageFixture(CHANNEL, 2, {
        groupedId: '9001',
        message: 'Album',
        media: photoMedia('7001'),
      }),
      messageFixture(CHANNEL, 3, {
        groupedId: '9001',
        message: '',
        media: documentMedia('7002'),
      }),
      { className: 'MessageService', id: 4, peerId: {}, date: 1 },
      messageFixture(CHANNEL, 5, {
        fwdFrom: { className: 'MessageFwdHeader', fromName: 'Someone' },
        media: documentMedia('7003', {
          mime: 'application/pdf',
          name: 'tides.pdf',
          attributes: [
            { className: 'DocumentAttributeFilename', fileName: 'tides.pdf' },
          ],
        }),
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes')
    expect(
      result.relatedTargets.map((t) => [t.url, t.postType, t.mediaTypes]),
    ).toEqual([
      [`https://t.me/c/${CHANNEL}/5`, 'quote', ['file']],
      [`https://t.me/c/${CHANNEL}/2`, 'post', ['image', 'video']],
      [`https://t.me/c/${CHANNEL}/1`, 'post', []],
    ])
    expect(result.relatedTargets[1]).toMatchObject({
      publishedAt: '2025-10-09T08:55:20.000Z',
      listedAt: '2025-10-09T08:55:20.000Z',
      pinned: false,
    })
    expect(result.nextPageCursor).toBe('')
    expect(result.maxBatchSize).toBe(1000)

    // A listed post is built from what the listing handed over.
    const before = telegram.calls.length
    const album = await fetch(`https://t.me/c/${CHANNEL}/2`, {
      automatic: true,
      prefetch: result.relatedTargets[1]!.prefetch,
    })
    expect(telegram.calls).toHaveLength(before)
    expect(album.canonicalTarget).toMatchObject({
      url: 'https://t.me/harbor_notes/2',
      externalId: `${CHANNEL}:2`,
    })
    expect(data(album)).toMatchObject({ text: 'Album', message_ids: [2, 3] })
    expect(data(album, 'author')).toMatchObject({
      name: 'Harbor Notes',
      metadata: { followers: 1280, description: expect.any(String) },
    })
  })

  test('reads on from where a page ended, and stops at the end', async () => {
    const { telegram, fetch } = setup()
    telegram.add(
      {},
      Array.from({ length: 230 }, (_, i) => messageFixture(CHANNEL, i + 1)),
    )
    const first = await fetch('https://t.me/harbor_notes', { pageSize: 100 })
    expect(first.relatedTargets).toHaveLength(100)
    expect(first.relatedTargets[0]!.url).toBe(`https://t.me/c/${CHANNEL}/230`)
    expect(JSON.parse(first.nextPageCursor)).toEqual({
      channel: CHANNEL,
      offset: 131,
    })
    const second = await fetch('https://t.me/harbor_notes', {
      externalId: CHANNEL,
      pageSize: 100,
      pageCursor: first.nextPageCursor,
    })
    expect(second.relatedTargets[0]!.url).toBe(`https://t.me/c/${CHANNEL}/130`)
    const third = await fetch('https://t.me/harbor_notes', {
      externalId: CHANNEL,
      pageSize: 100,
      pageCursor: second.nextPageCursor,
    })
    expect(third.relatedTargets.map((t) => t.url).at(-1)).toBe(
      `https://t.me/c/${CHANNEL}/1`,
    )
    expect(third.relatedTargets).toHaveLength(30)
    expect(third.nextPageCursor).toBe('')
    // Only a first page says what is pinned.
    expect(data(second).metadata.pinned_posts).toBeUndefined()
  })

  test('an album a full page ends in is left whole to the next page', async () => {
    const { telegram, fetch } = setup()
    // Messages 1 and 2 are an album, and the first full answer (101 down
    // to 2) ends inside it.
    telegram.add({}, [
      messageFixture(CHANNEL, 1, { groupedId: '9002', media: photoMedia('1') }),
      messageFixture(CHANNEL, 2, { groupedId: '9002', media: photoMedia('2') }),
      ...Array.from({ length: 99 }, (_, i) => messageFixture(CHANNEL, i + 3)),
    ])
    const result = await fetch('https://t.me/harbor_notes', { pageSize: 100 })
    // 101 down to 3, then message 2 alone of its album: the rest of the
    // album is read at once, and it is listed whole.
    expect(telegram.count('messages.getHistory')).toBe(2)
    expect(result.relatedTargets).toHaveLength(100)
    expect(result.relatedTargets.at(-2)!.url).toBe(
      `https://t.me/c/${CHANNEL}/3`,
    )
    expect(result.relatedTargets.at(-1)).toMatchObject({
      url: `https://t.me/c/${CHANNEL}/1`,
      mediaTypes: ['image'],
    })
    expect(result.nextPageCursor).toBe('')
    const album = await fetch(`https://t.me/c/${CHANNEL}/1`, {
      automatic: true,
      prefetch: result.relatedTargets.at(-1)!.prefetch,
    })
    expect(data(album).message_ids).toEqual([1, 2])
  })

  test('stops past a date cutoff, keeping the cursor', async () => {
    const { telegram, fetch } = setup()
    telegram.add(
      {},
      Array.from({ length: 150 }, (_, i) => messageFixture(CHANNEL, i + 1)),
    )
    const result = await fetch('https://t.me/harbor_notes', {
      pageSize: 1000,
      // Message 120's time: the first page (150 down to 51) crosses it.
      since: new Date((1_760_000_000 + 120 * 60) * 1000).toISOString(),
    })
    expect(telegram.count('messages.getHistory')).toBe(1)
    expect(JSON.parse(result.nextPageCursor).offset).toBe(51)
  })

  test('a flood wait before any post fails the call as a rate limit', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [messageFixture(CHANNEL, 1)])
    telegram.fail('messages.getHistory', 'FLOOD_WAIT_120')
    const error = await failure(fetch('https://t.me/harbor_notes'))
    expect(error.code).toBe(status.RESOURCE_EXHAUSTED)
    expect(error.metadata.get(rateLimitedKey)).toEqual(['1'])
    expect(error.metadata.get('retry-after')).toEqual(['120'])
  })

  test('a failure after some posts keeps them, marked interrupted', async () => {
    const { telegram, fetch } = setup()
    // The newest ten are service notices, so the first answer of 100
    // messages holds 90 posts and the page asks for more.
    telegram.add(
      {},
      Array.from({ length: 150 }, (_, i) =>
        i >= 140
          ? { className: 'MessageService', id: i + 1, peerId: {}, date: 1 }
          : messageFixture(CHANNEL, i + 1),
      ),
    )
    // The first history request answers; the second is told to wait.
    telegram.fail('messages.getHistory', '', 'FLOOD_WAIT_30')
    const result = await fetch('https://t.me/harbor_notes', { pageSize: 100 })
    expect(result.relatedTargets).toHaveLength(90)
    expect(result).toMatchObject({ incomplete: true, interrupted: true })
    expect(result.warnings).toEqual([
      '动态获取中断：Telegram 请求过于频繁，请稍后重试。',
    ])
    expect(
      isProviderFailure(result.interruption) &&
        result.interruption.metadata.get(rateLimitedKey),
    ).toEqual(['1'])
    // The cursor stays where the reading stopped.
    expect(JSON.parse(result.nextPageCursor).offset).toBe(51)
  })
})

describe('a post', () => {
  test('keeps its text, formatting, counts and what it was forwarded from', async () => {
    const { telegram, fetch } = setup()
    telegram.add({
      id: '1500000003',
      username: 'tide_office',
      title: 'Tide Office',
    })
    telegram.add({}, [
      messageFixture(CHANNEL, 7, {
        message: 'High tide at 6 #tides see t.me/x',
        entities: [
          { className: 'MessageEntityBold', offset: 0, length: 9 },
          { className: 'MessageEntityHashtag', offset: 15, length: 6 },
          {
            className: 'MessageEntityTextUrl',
            offset: 22,
            length: 3,
            url: 'https://example.test/tides',
          },
          // Out of range: dropped rather than trusted.
          { className: 'MessageEntityItalic', offset: 40, length: 9 },
        ],
        editDate: 1_760_009_000,
        replies: { className: 'MessageReplies', replies: 4 },
        reactions: {
          className: 'MessageReactions',
          results: [
            {
              className: 'ReactionCount',
              reaction: { className: 'ReactionEmoji', emoticon: '👍' },
              count: 12,
            },
            {
              className: 'ReactionCount',
              reaction: {
                className: 'ReactionCustomEmoji',
                documentId: '5300000000000000001',
              },
              count: 3,
            },
          ],
        },
        fwdFrom: {
          className: 'MessageFwdHeader',
          fromId: { className: 'PeerChannel', channelId: '1500000003' },
          channelPost: 88,
          date: 1_759_990_000,
        },
        replyTo: {
          className: 'MessageReplyHeader',
          replyToMsgId: 5,
          quoteText: 'When?',
        },
        postAuthor: 'Orla',
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes/7')
    expect(result.externalId).toBe('handle:harbor_notes:7')
    expect(result.canonicalTarget).toMatchObject({
      url: 'https://t.me/harbor_notes/7',
      externalId: `${CHANNEL}:7`,
    })
    expect(data(result)).toEqual({
      text: 'High tide at 6 #tides see t.me/x',
      entities: [
        { type: 'bold', offset: 0, length: 9 },
        { type: 'hashtag', offset: 15, length: 6 },
        {
          type: 'text_link',
          offset: 22,
          length: 3,
          url: 'https://example.test/tides',
        },
      ],
      published_at: '2025-10-09T09:00:20.000Z',
      edited_at: '2025-10-09T11:23:20.000Z',
      views: 107,
      forwards: 2,
      replies: 4,
      reactions: [
        { emoji: '👍', count: 12 },
        { custom_emoji_id: '5300000000000000001', count: 3 },
      ],
      forwarded_from: {
        channel_id: '1500000003',
        name: 'Tide Office',
        username: 'tide_office',
        post_id: 88,
        url: 'https://t.me/tide_office/88',
        date: '2025-10-09T06:06:40.000Z',
      },
      reply_to: {
        post_id: `${CHANNEL}:5`,
        url: 'https://t.me/harbor_notes/5',
        quote: 'When?',
      },
      author_signature: 'Orla',
    })
    // The post it replies to is kept by reference, by the channel's id, and
    // captured on its own; it is the channel's, so the channel wrote it.
    expect(
      result.graph!.entities.find((e) => e.key === 'replied'),
    ).toMatchObject({
      type: 'telegram.post',
      externalId: `${CHANNEL}:5`,
      contextOnly: true,
    })
    expect(data(result, 'replied')).toEqual({ text: '' })
    // A forward reposts the channel post it came from, kept by reference
    // like the reply; its author is that channel.
    expect(
      result.graph!.entities.find((e) => e.key === 'original'),
    ).toMatchObject({
      type: 'telegram.post',
      externalId: '1500000003:88',
      contextOnly: true,
    })
    expect(
      result.graph!.entities.find((e) => e.key === 'original_author'),
    ).toMatchObject({
      type: 'telegram.profile',
      externalId: '1500000003',
      contextOnly: true,
    })
    expect(data(result, 'original_author')).toEqual({
      username: 'tide_office',
      name: 'Tide Office',
      metadata: { protected: false, url: 'https://t.me/tide_office' },
    })
    expect(result.graph!.relations).toEqual([
      { source: 'post', target: 'author', type: 'authored_by' },
      { source: 'post', target: 'replied', type: 'replied' },
      { source: 'replied', target: 'author', type: 'authored_by' },
      { source: 'post', target: 'original', type: 'reposted' },
      { source: 'original', target: 'original_author', type: 'authored_by' },
    ])
    // A public channel's post is read by its username, which any account
    // can find.
    expect(
      result.relatedTargets.map((t) => [t.url, t.refreshAfterSeconds]),
    ).toEqual([
      [`https://t.me/c/${CHANNEL}`, 3600],
      [`https://t.me/c/${CHANNEL}/5`, 3600],
      ['https://t.me/tide_office/88', 3600],
    ])
    expect(result.summary).toBe(
      'Harbor Notes：High tide at 6 #tides see t.me/x',
    )
    expect(result.incomplete).toBe(false)
  })

  test('an edit Telegram hides (a reaction, a vote) is no edit', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 7, { editDate: 1_760_009_000, editHide: true }),
    ])
    expect(data(await fetch('https://t.me/harbor_notes/7')).edited_at).toBe(
      undefined,
    )
  })

  test('an album is one post under its first message, whichever link names it', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 10, {
        groupedId: '9003',
        message: 'Three of the harbour',
        media: photoMedia('7101'),
      }),
      messageFixture(CHANNEL, 11, {
        groupedId: '9003',
        message: '',
        media: photoMedia('7102'),
      }),
      messageFixture(CHANNEL, 12, {
        groupedId: '9003',
        message: 'and a film',
        media: documentMedia('7103'),
      }),
      messageFixture(CHANNEL, 13),
    ])
    const result = await fetch('https://t.me/harbor_notes/11')
    expect(telegram.count('channels.getMessages')).toBe(1)
    expect(result.canonicalTarget).toMatchObject({
      url: 'https://t.me/harbor_notes/10',
      externalId: `${CHANNEL}:10`,
    })
    expect(data(result)).toMatchObject({
      text: 'Three of the harbour\n\nand a film',
      message_ids: [10, 11, 12],
      media: [
        { type: 'photo', size: 148_000 },
        { type: 'photo', size: 148_000 },
        {
          type: 'video',
          file_name: 'harbour.mp4',
          mime: 'video/mp4',
          size: 2_400_000,
          duration: 42.5,
        },
      ],
    })
    expect(
      result.resources
        .filter((r) => !r.purpose)
        .map((r) => [r.kind, r.url, r.thumbnailUrl, r.width, r.height]),
    ).toEqual([
      [
        'image',
        `https://t.me/c/${CHANNEL}/10?file=7101&via=harbor_notes`,
        `https://t.me/c/${CHANNEL}/10?file=7101&thumb=m&via=harbor_notes`,
        1280,
        853,
      ],
      [
        'image',
        `https://t.me/c/${CHANNEL}/11?file=7102&via=harbor_notes`,
        `https://t.me/c/${CHANNEL}/11?file=7102&thumb=m&via=harbor_notes`,
        1280,
        853,
      ],
      [
        'video',
        `https://t.me/c/${CHANNEL}/12?file=7103&via=harbor_notes`,
        `https://t.me/c/${CHANNEL}/12?file=7103&thumb=m&via=harbor_notes`,
        1280,
        720,
      ],
    ])
    expect(result.resources.map((r) => r.immutableKey)).toEqual([
      'telegram:photo:7101',
      'telegram:photo:7102',
      'telegram:document:7103',
      `telegram:photo:61000000000${CHANNEL}`,
    ])
  })

  test('documents are files, named as posted; a voice note and a sticker by what they are', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 20, {
        media: documentMedia('7201', {
          mime: 'application/pdf',
          size: 5_000_000_000,
          attributes: [
            { className: 'DocumentAttributeFilename', fileName: 'atlas.pdf' },
          ],
        }),
      }),
      messageFixture(CHANNEL, 21, {
        media: documentMedia('7202', {
          mime: 'audio/ogg',
          thumbs: false,
          attributes: [
            { className: 'DocumentAttributeAudio', duration: 12, voice: true },
          ],
        }),
      }),
      messageFixture(CHANNEL, 22, {
        media: documentMedia('7203', {
          mime: 'image/webp',
          attributes: [
            { className: 'DocumentAttributeImageSize', w: 512, h: 512 },
            { className: 'DocumentAttributeSticker', alt: '🌊' },
          ],
        }),
      }),
    ])
    const pdf = await fetch('https://t.me/harbor_notes/20')
    expect(pdf.resources[0]).toMatchObject({
      kind: 'file',
      fileName: 'atlas.pdf',
      immutableKey: 'telegram:document:7201',
    })
    expect(data(pdf).media).toEqual([
      {
        type: 'document',
        file_name: 'atlas.pdf',
        mime: 'application/pdf',
        size: 5_000_000_000,
      },
    ])
    const voice = await fetch('https://t.me/harbor_notes/21')
    expect(voice.resources[0]).toMatchObject({ kind: 'file' })
    expect(voice.resources[0]!.thumbnailUrl).toBeUndefined()
    expect(data(voice).media).toEqual([
      { type: 'voice', mime: 'audio/ogg', size: 2_400_000, duration: 12 },
    ])
    const sticker = await fetch('https://t.me/harbor_notes/22')
    expect(sticker.resources[0]).toMatchObject({
      kind: 'image',
      width: 512,
      height: 512,
    })
    expect(data(sticker).media[0].type).toBe('sticker')
  })

  test('a link preview is kept as its link; a place is said to be left out', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 30, {
        media: {
          className: 'MessageMediaWebPage',
          webpage: {
            className: 'WebPage',
            url: 'https://example.test/tides',
            siteName: 'Example',
            title: 'Tides this week',
            description: 'A table.',
          },
        },
      }),
      messageFixture(CHANNEL, 31, {
        media: {
          className: 'MessageMediaGeo',
          geo: { className: 'GeoPoint', long: 1.5, lat: 50.5 },
        },
      }),
    ])
    const preview = await fetch('https://t.me/harbor_notes/30')
    expect(data(preview).link_preview).toEqual({
      url: 'https://example.test/tides',
      site_name: 'Example',
      title: 'Tides this week',
      description: 'A table.',
    })
    expect(preview.incomplete).toBe(false)
    const place = await fetch('https://t.me/harbor_notes/31')
    expect(place.incomplete).toBe(true)
    expect(place.warnings).toEqual(['不支持此类内容：位置。'])
  })

  test('a poll keeps its question and choices; votes, voters and closing are counts', async () => {
    const { telegram, platform, fetch } = setup()
    const answer = (text: string, option: string) => ({
      className: 'PollAnswer',
      text: { className: 'TextWithEntities', text, entities: [] },
      option,
    })
    const poll = (patch: Record<string, unknown>, results: unknown) => ({
      className: 'MessageMediaPoll',
      poll: {
        className: 'Poll',
        id: '8100000000000000001',
        question: {
          className: 'TextWithEntities',
          text: 'Best tide?',
          entities: [],
        },
        answers: [
          answer('Spring', 'MA=='),
          answer('Neap', 'MQ=='),
          answer('Spring', 'Mg=='),
        ],
        hash: '0',
        ...patch,
      },
      results,
    })
    telegram.add({}, [
      // Open, results hidden until the account votes: only the voters.
      messageFixture(CHANNEL, 40, {
        message: '',
        media: poll(
          { multipleChoice: true },
          { className: 'PollResults', totalVoters: 57 },
        ),
      }),
      // A closed quiz shows its results and its right answer.
      messageFixture(CHANNEL, 41, {
        message: 'Quiz time',
        media: poll(
          { quiz: true, closed: true, closeDate: 1_760_100_000 },
          {
            className: 'PollResults',
            totalVoters: 10,
            results: [
              // In any order: matched by option, not position.
              { className: 'PollAnswerVoters', option: 'Mg==', voters: 1 },
              {
                className: 'PollAnswerVoters',
                option: 'MA==',
                voters: 6,
                correct: true,
              },
              { className: 'PollAnswerVoters', option: 'MQ==', voters: 3 },
            ],
          },
        ),
      }),
    ])
    const open = await fetch('https://t.me/harbor_notes/40')
    expect(open.incomplete).toBe(false)
    expect(open.warnings).toEqual([])
    expect(data(open)).toMatchObject({
      text: '',
      poll: {
        question: 'Best tide?',
        multiple: true,
        // Labels may repeat, as on X.
        choices: [{ label: 'Spring' }, { label: 'Neap' }, { label: 'Spring' }],
      },
      poll_voters: 57,
      poll_final: false,
    })
    expect(data(open)).not.toHaveProperty('poll_votes_1')
    expect(open.summary).toBe('Harbor Notes：Best tide?')

    const quiz = data(await fetch('https://t.me/harbor_notes/41'))
    expect(quiz.poll).toEqual({
      question: 'Best tide?',
      quiz: true,
      ends_at: '2025-10-10T12:40:00.000Z',
      choices: [
        { label: 'Spring', correct: true },
        { label: 'Neap' },
        { label: 'Spring' },
      ],
    })
    expect(quiz).toMatchObject({
      poll_votes_1: 6,
      poll_votes_2: 3,
      poll_votes_3: 1,
      poll_voters: 10,
      poll_final: true,
    })
    // The votes and the closing are counts: no new version for them.
    const post = platform.description.entityTypes.find(
      (type) => type.name === 'telegram.post',
    )!
    expect(post.metricPaths).toEqual(
      expect.arrayContaining([
        '/poll_votes_1',
        '/poll_votes_12',
        '/poll_voters',
        '/poll_final',
      ]),
    )
  })

  test('a poll of more choices than kept, or with media, is incomplete', async () => {
    const { telegram, fetch } = setup()
    const answers = Array.from({ length: 14 }, (_, i) => ({
      className: 'PollAnswer',
      text: {
        className: 'TextWithEntities',
        text: `Tide ${i + 1}`,
        entities: [],
      },
      option: Buffer.from([i]).toString('base64'),
      ...(i === 0 ? { media: { className: 'MessageMediaPhoto' } } : {}),
    }))
    telegram.add({}, [
      messageFixture(CHANNEL, 42, {
        media: {
          className: 'MessageMediaPoll',
          poll: {
            className: 'Poll',
            id: '8100000000000000002',
            question: {
              className: 'TextWithEntities',
              text: 'Which?',
              entities: [],
            },
            answers,
            hash: '0',
          },
          results: { className: 'PollResults' },
        },
      }),
      messageFixture(CHANNEL, 43, {
        media: {
          className: 'MessageMediaPoll',
          poll: { className: 'Poll', answers: [] },
          results: {},
        },
      }),
    ])
    const many = await fetch('https://t.me/harbor_notes/42')
    expect(data(many).poll.choices).toHaveLength(12)
    expect(many.incomplete).toBe(true)
    expect(many.warnings).toEqual([
      '投票有14个选项，只保存了前12个。',
      '不支持投票中的图片或视频。',
    ])
    const broken = await fetch('https://t.me/harbor_notes/43')
    expect(data(broken)).not.toHaveProperty('poll')
    expect(broken.warnings).toEqual(['投票数据无效。'])
  })

  test('custom emoji are kept as media of the post: still, video, or a Lottie file with its still', async () => {
    const { telegram, fetch } = setup()
    telegram.emoji.set(
      '5100000000000000001',
      emojiDocument('5100000000000000001'),
    )
    telegram.emoji.set(
      '5100000000000000002',
      emojiDocument('5100000000000000002', 'video', '🔥'),
    )
    telegram.emoji.set(
      '5100000000000000003',
      emojiDocument('5100000000000000003', 'animated', '⭐'),
    )
    const custom = (offset: number, id: string) => ({
      className: 'MessageEntityCustomEmoji',
      offset,
      length: 2,
      documentId: id,
    })
    telegram.add({}, [
      messageFixture(CHANNEL, 50, {
        message: '🌊 🔥 ⭐ 🌊 ❓',
        entities: [
          custom(0, '5100000000000000001'),
          custom(3, '5100000000000000002'),
          custom(6, '5100000000000000003'),
          // The same one again, and one Telegram no longer has.
          custom(9, '5100000000000000001'),
          custom(12, '5100000000000000009'),
        ],
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes/50')
    expect(data(result).custom_emoji).toEqual([
      '5100000000000000001',
      '5100000000000000002',
      '5100000000000000003',
    ])
    const post = result.graph!.entities.find((e) => e.key === 'post')!
    const emoji = post.resourceIndices.map((i) => result.resources[i]!)
    const url = (id: string, thumb = '') =>
      `https://t.me/c/${CHANNEL}/50?emoji=${id}${thumb && `&thumb=${thumb}`}`
    expect(emoji).toMatchObject([
      {
        purpose: 'emoji',
        kind: 'image',
        altText: '🌊',
        url: url('5100000000000000001'),
        immutableKey: 'telegram:document:5100000000000000001',
      },
      {
        purpose: 'emoji',
        kind: 'video',
        altText: '🔥',
        url: url('5100000000000000002'),
        thumbnailUrl: url('5100000000000000002', 'm'),
      },
      {
        purpose: 'emoji',
        kind: 'file',
        altText: '⭐',
        url: url('5100000000000000003'),
        thumbnailUrl: url('5100000000000000003', 'm'),
        immutableKey: 'telegram:document:5100000000000000003',
      },
    ])
    // One request for the post's emoji, kept as a raw response.
    expect(telegram.count('messages.getCustomEmojiDocuments')).toBe(1)
    expect(result.sourceResponses.map((r) => r.sourceUrl)).toContain(
      'mtproto://telegram/messages.getCustomEmojiDocuments?document_id=5100000000000000001%2C5100000000000000002%2C5100000000000000003%2C5100000000000000009',
    )
    expect(result.incomplete).toBe(false)
  })

  test('custom emoji that cannot be read leave the post as it is', async () => {
    const { telegram, fetch } = setup()
    telegram.fail('messages.getCustomEmojiDocuments', 'FLOOD_WAIT_30')
    telegram.add({}, [
      messageFixture(CHANNEL, 51, {
        message: '🌊',
        entities: [
          {
            className: 'MessageEntityCustomEmoji',
            offset: 0,
            length: 2,
            documentId: '5100000000000000001',
          },
        ],
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes/51')
    expect(data(result).text).toBe('🌊')
    expect(data(result)).not.toHaveProperty('custom_emoji')
    expect(result.incomplete).toBe(false)
  })

  test('mentions by username are kept as references to link, not captured', async () => {
    const { telegram, fetch } = setup()
    telegram.add(
      { about: 'Friends: @Tide_Office, @harbor_notes and mail@example.test' },
      [
        messageFixture(CHANNEL, 60, {
          message: 'Ask @tide_office or @ab, or @Pier_Watch',
          entities: [
            { className: 'MessageEntityMention', offset: 4, length: 12 },
            // Too short for a username: Telegram would not have marked it.
            { className: 'MessageEntityMention', offset: 20, length: 3 },
            { className: 'MessageEntityMention', offset: 28, length: 11 },
          ],
        }),
      ],
    )
    const mentions = (result: FetchResponse, source: string) =>
      result
        .graph!.relations.filter(
          (r) => r.source === source && r.type === 'mentions',
        )
        .map((r) => {
          const entity = result.graph!.entities.find((e) => e.key === r.target)!
          return [entity.type, entity.externalId, entity.contextOnly]
        })
    const profile = await fetch('https://t.me/harbor_notes')
    // Its own username is the channel itself; an e-mail is no mention.
    expect(mentions(profile, 'author')).toEqual([
      ['telegram.profile', 'handle:tide_office', true],
    ])
    const post = await fetch('https://t.me/harbor_notes/60')
    expect(mentions(post, 'post')).toEqual([
      ['telegram.profile', 'handle:tide_office', true],
      ['telegram.profile', 'handle:pier_watch', true],
    ])
    // Nothing is captured for them.
    expect(post.relatedTargets.map((t) => t.url)).toEqual([
      `https://t.me/c/${CHANNEL}`,
    ])
  })

  test('a deleted post says so; a service notice is no post', async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 1),
      { className: 'MessageService', id: 2, peerId: {}, date: 1 },
    ])
    const deleted = await failure(fetch('https://t.me/harbor_notes/99'))
    expect(deleted.code).toBe(status.NOT_FOUND)
    expect(deleted.message).toBe('原帖已删除')
    expect(deleted.metadata.get('source-state')).toEqual(['deleted'])
    const notice = await failure(fetch('https://t.me/harbor_notes/2'))
    expect(notice.code).toBe(status.FAILED_PRECONDITION)
    expect(notice.metadata.get('source-state')).toEqual([])
  })

  test('a private channel names its posts by the channel id', async () => {
    const { telegram, fetch } = setup()
    telegram.add({ id: '1500000002', username: '', joined: true }, [
      messageFixture('1500000002', 4, {
        replyTo: { className: 'MessageReplyHeader', replyToMsgId: 3 },
      }),
    ])
    const result = await fetch('https://t.me/c/1500000002/4')
    expect(result.canonicalTarget?.url).toBe('https://t.me/c/1500000002/4')
    expect(data(result).reply_to).toEqual({
      post_id: '1500000002:3',
      url: 'https://t.me/c/1500000002/3',
    })
    expect(data(result, 'author').metadata.protected).toBe(true)
  })

  test("a forward of a private channel's post is captured only by a member", async () => {
    const forward = (id: number) =>
      messageFixture(CHANNEL, id, {
        fwdFrom: {
          className: 'MessageFwdHeader',
          fromId: { className: 'PeerChannel', channelId: '1500000005' },
          channelPost: 12,
          date: 1_759_990_000,
        },
      })
    for (const joined of [true, false]) {
      const { telegram, fetch } = setup()
      telegram.add(
        { id: '1500000005', username: '', title: 'Quiet Cove', joined },
        [],
      )
      telegram.add({}, [forward(9)])
      const result = await fetch('https://t.me/harbor_notes/9')
      expect(data(result).forwarded_from).toEqual({
        channel_id: '1500000005',
        name: 'Quiet Cove',
        post_id: 12,
        url: 'https://t.me/c/1500000005/12',
        date: '2025-10-09T06:06:40.000Z',
      })
      expect(result.graph!.relations).toContainEqual({
        source: 'post',
        target: 'original',
        type: 'reposted',
      })
      expect(data(result, 'original_author').metadata).toEqual({
        protected: true,
        url: 'https://t.me/c/1500000005',
      })
      // Not a member: the post stays a reference, not a failed capture.
      expect(
        result.relatedTargets.some(
          (t) => t.url === 'https://t.me/c/1500000005/12',
        ),
      ).toBe(joined)
    }
  })

  test("a forward of the channel's own post is the channel's", async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 9, {
        fwdFrom: {
          className: 'MessageFwdHeader',
          fromId: { className: 'PeerChannel', channelId: CHANNEL },
          channelPost: 3,
        },
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes/9')
    expect(result.graph!.relations).toEqual([
      { source: 'post', target: 'author', type: 'authored_by' },
      { source: 'post', target: 'original', type: 'reposted' },
      { source: 'original', target: 'author', type: 'authored_by' },
    ])
    expect(result.relatedTargets.map((t) => t.url)).toContain(
      'https://t.me/harbor_notes/3',
    )
  })

  test("a forward of a user's, a group's or a hidden sender's message names them alone", async () => {
    const { telegram, fetch } = setup()
    telegram.add(
      {
        id: '1500000006',
        username: 'pier_chat',
        title: 'Pier Chat',
        group: true,
      },
      [],
    )
    const headers: TL[] = [
      {
        className: 'MessageFwdHeader',
        fromId: { className: 'PeerUser', userId: '4200000001' },
        date: 1_759_990_000,
      },
      { className: 'MessageFwdHeader', fromName: 'Someone', date: 1 },
      // A group's message has no channel post, whoever sent it.
      {
        className: 'MessageFwdHeader',
        fromId: { className: 'PeerChannel', channelId: '1500000006' },
        date: 1_759_990_000,
      },
    ]
    telegram.add(
      {},
      headers.map((fwdFrom, i) => messageFixture(CHANNEL, 20 + i, { fwdFrom })),
    )
    for (const [i] of headers.entries()) {
      const result = await fetch(`https://t.me/harbor_notes/${20 + i}`)
      expect(data(result).forwarded_from).toBeDefined()
      expect(data(result).forwarded_from.post_id).toBeUndefined()
      expect(
        result.graph!.relations.filter((r) => r.type === 'reposted'),
      ).toEqual([])
      expect(result.relatedTargets.map((t) => t.url)).toEqual([
        `https://t.me/c/${CHANNEL}`,
      ])
    }
  })

  test("a reply to another channel's post names that post, without its author", async () => {
    const { telegram, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 9, {
        replyTo: {
          className: 'MessageReplyHeader',
          replyToMsgId: 41,
          replyToPeerId: { className: 'PeerChannel', channelId: '1500000004' },
        },
      }),
    ])
    const result = await fetch('https://t.me/harbor_notes/9')
    expect(data(result).reply_to).toEqual({
      post_id: '1500000004:41',
      url: 'https://t.me/c/1500000004/41',
    })
    expect(result.graph!.relations).toEqual([
      { source: 'post', target: 'author', type: 'authored_by' },
      { source: 'post', target: 'replied', type: 'replied' },
    ])
    expect(result.relatedTargets.map((t) => t.url)).toContain(
      'https://t.me/c/1500000004/41',
    )
  })
})

test('an RPC error is said by its name; a data centre timing out passes', () => {
  for (const name of ['TIMEOUT', 'Timeout']) {
    const error = rpcError({ message: name })
    expect([error.code, error.message]).toEqual([
      status.UNAVAILABLE,
      'Telegram 暂时不可用',
    ])
  }
  expect(rpcError({ message: 'MEDIA_EMPTY' }).message).toBe(
    'Telegram 请求失败（MEDIA_EMPTY）',
  )
  // Not a name: nothing of it is repeated.
  expect(rpcError({ message: 'connection reset by peer' }).message).toBe(
    'Telegram 请求失败',
  )
})

describe('accounts and requests', () => {
  test('checks an account by asking who it is', async () => {
    const { telegram, platform } = setup()
    expect(
      await platform.checkConnection(
        'telegram-session',
        encodeCredential(CREDENTIAL),
        signal(),
      ),
    ).toEqual({ accountId: '900000001', username: 'orla_fixture' })
    telegram.revoked.add(CREDENTIAL.session)
    const error = await failure(
      platform.checkConnection(
        'telegram-session',
        encodeCredential(CREDENTIAL),
        signal(),
      ),
    )
    expect(error.code).toBe(status.UNAUTHENTICATED)
  })

  test('takes no pasted credential, and nothing without its account', async () => {
    const { platform, fetch } = setup()
    expect(() =>
      platform.prepareCredential('telegram-session', Buffer.from('x')),
    ).toThrow('Telegram 账号通过扫码登录添加')
    const error = await failure(
      fetch('https://t.me/harbor_notes', { credential: undefined }),
    )
    expect(error.code).toBe(status.INVALID_ARGUMENT)
    const other = await failure(
      fetch('https://t.me/harbor_notes', { externalId: 'handle:other_name' }),
    )
    expect(other.message).toBe('目标标识无效')
  })

  test('declares what it captures', () => {
    const { platform } = setup()
    const { description } = platform
    expect(description.adapterId).toBe('telegram')
    expect(description.hosts).toContain('t.me')
    expect(description.entityTypes.map((t) => [t.name, t.metricPaths])).toEqual(
      [
        [
          'telegram.post',
          [
            '/views',
            '/forwards',
            '/replies',
            '/reactions',
            ...Array.from({ length: 12 }, (_, i) => `/poll_votes_${i + 1}`),
            '/poll_voters',
            '/poll_final',
          ],
        ],
        ['telegram.profile', ['/metadata/followers']],
      ],
    )
    const [provider] = description.providers
    expect(provider).toMatchObject({
      id: 'telegram-session',
      authentication: 'session',
      defaultProvider: true,
    })
    expect(provider!.capabilities.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'credential.login',
        'media.file',
        'capture.page',
      ]),
    )
    expect(provider!.capabilities.map((c) => c.name)).not.toContain(
      'credential.prepare',
    )
  })
})

describe('media', () => {
  test('opens a file by its address, through the account', async () => {
    const { telegram, platform, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 10, { media: photoMedia('7101') }),
    ])
    telegram.files.set(`${CHANNEL}/10/7101`, Buffer.from('full'))
    telegram.files.set(`${CHANNEL}/10/7101/m`, Buffer.from('thumb'))
    telegram.files.set(`${CHANNEL}/photo`, Buffer.from('avatar'))
    const post = await fetch('https://t.me/harbor_notes/10')
    const read = async (url: string) => {
      expect(platform.media!.handles(url)).toBe(true)
      const opened = await platform.media!.open(
        { url, connectionId: 'one', credential: encodeCredential(CREDENTIAL) },
        signal(),
      )
      const chunks: Uint8Array[] = []
      for await (const chunk of opened.body) chunks.push(chunk)
      return { ...opened, bytes: Buffer.concat(chunks).toString() }
    }
    expect(await read(post.resources[0]!.url)).toMatchObject({
      bytes: 'full',
      size: 4,
      mime: 'image/jpeg',
    })
    expect((await read(post.resources[0]!.thumbnailUrl!)).bytes).toBe('thumb')
    expect((await read(post.resources[1]!.url)).bytes).toBe('avatar')
    expect(platform.media!.handles('https://t.me/harbor_notes/10')).toBe(false)
    expect(platform.media!.handles('https://example.test/a.jpg?file=1')).toBe(
      false,
    )
  })

  test('another account finds a public channel by the name in the address', async () => {
    const { telegram, platform, fetch } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 10, { media: photoMedia('7101') }),
    ])
    telegram.files.set(`${CHANNEL}/10/7101`, Buffer.from('full'))
    const post = await fetch('https://t.me/harbor_notes/10')
    const resolved = telegram.count('contacts.resolveUsername')
    const opened = await platform.media!.open(
      {
        url: post.resources[0]!.url,
        connectionId: 'two',
        credential: encodeCredential(CREDENTIAL),
      },
      signal(),
    )
    expect(opened.size).toBe(4)
    expect(telegram.count('contacts.resolveUsername')).toBe(resolved + 1)
  })

  test('a file a post no longer has is gone', async () => {
    const { telegram, platform, fetch } = setup()
    const entry = telegram.add({}, [
      messageFixture(CHANNEL, 10, { media: photoMedia('7101') }),
    ])
    const post = await fetch('https://t.me/harbor_notes/10')
    entry.messages.set(10, messageFixture(CHANNEL, 10))
    const error = await failure(
      platform.media!.open(
        {
          url: post.resources[0]!.url,
          connectionId: 'one',
          credential: encodeCredential(CREDENTIAL),
        },
        signal(),
      ),
    )
    expect(error.code).toBe(status.NOT_FOUND)
  })
})
