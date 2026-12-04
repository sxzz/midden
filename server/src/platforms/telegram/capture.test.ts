import { Buffer } from 'node:buffer'
import { gzipSync } from 'node:zlib'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { storeAccount, type AccountsContext } from '#accounts/accounts.ts'
import { databasePeers } from '#accounts/telegram-peers.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { DEFAULT_OPTIONS, resolveOptions } from '#capture/options.ts'
import { captureURL } from '#capture/records.ts'
import { startUpdate } from '#capture/updates.ts'
import {
  assets,
  blobs,
  blobThumbnails,
  captureMetrics,
  captures,
  collections,
  library,
  rateLimits,
  removedMedia,
  revisions,
  telegramPeers,
} from '#db/schema.ts'
import { listCollections } from '#library/list.ts'
import { restoreMedia } from '#library/media-restore.ts'
import { getCollection, listCounts, listHistory } from '#library/read.ts'
import { testContext } from '#testing/context.ts'
import { jpegOf } from '#testing/images.ts'
import { adminId } from '#users/users.ts'
import { encodeCredential } from './credential.ts'
import {
  CREDENTIAL,
  documentMedia,
  emojiDocument,
  FakeTelegram,
  messageFixture,
  photoMedia,
  SELF,
} from './test-fixtures.ts'
import { createTelegramPlatform, TELEGRAM_PROVIDER } from './index.ts'

// Telegram through the whole capture pipeline: the queue, the downloads
// (which come from the platform, not from an address) and the library.

const CHANNEL = '1500000001'
const PHOTO = jpegOf(1280, 853, 'photo')
const PHOTO_THUMB = jpegOf(320, 213, 'photo-thumb')
const POSTER = jpegOf(320, 180, 'poster')
const AVATAR = jpegOf(640, 640, 'avatar')
const AVATAR_SMALL = jpegOf(160, 160, 'avatar-small')
const PDF = Buffer.from('%PDF-1.7\nfixture')
/** An MP4 header and some bytes after it. */
const VIDEO = (() => {
  const file = Buffer.alloc(64, 7)
  Buffer.from([0, 0, 0, 0x18]).copy(file, 0)
  file.write('ftypmp42', 4, 'latin1')
  file.write('mp42isom', 16, 'latin1')
  return file
})()

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup(options: { account?: boolean; setup?: string } = {}) {
  const telegram = new FakeTelegram()
  const made: AccountsContext = testContext({
    platforms: [
      createTelegramPlatform({
        connector: telegram,
        // Lazily: the database comes with the context.
        peers: {
          get: (...a) => databasePeers(made.db).get(...a),
          byUsername: (...a) => databasePeers(made.db).byUsername(...a),
          put: (...a) => databasePeers(made.db).put(...a),
          forget: (...a) => databasePeers(made.db).forget(...a),
        },
        ...(options.setup ? { setup: () => options.setup } : {}),
      }),
    ],
    handlers: captureHandlers,
  })
  ctx = made
  const account =
    options.account === false
      ? undefined
      : storeAccount(
          made,
          'telegram',
          TELEGRAM_PROVIDER,
          encodeCredential(CREDENTIAL),
          { accountId: SELF.id, username: SELF.username },
        ).id
  made.queue.start()
  telegram.files.set(`${CHANNEL}/photo`, AVATAR)
  telegram.files.set(`${CHANNEL}/photo/small`, AVATAR_SMALL)
  return { ctx: made, telegram, account }
}

/** A channel with a photo post, a video post and a document post. */
function channel(telegram: FakeTelegram) {
  const entry = telegram.add({}, [
    messageFixture(CHANNEL, 1, {
      message: 'Dawn',
      media: photoMedia('7001'),
    }),
    messageFixture(CHANNEL, 2, {
      message: 'A film',
      media: documentMedia('7002', { size: VIDEO.length }),
    }),
    messageFixture(CHANNEL, 3, {
      message: 'The tables',
      media: documentMedia('7003', {
        mime: 'application/pdf',
        size: PDF.length,
        thumbs: false,
        attributes: [
          { className: 'DocumentAttributeFilename', fileName: 'tides.pdf' },
        ],
      }),
    }),
  ])
  telegram.files.set(`${CHANNEL}/1/7001`, PHOTO)
  telegram.files.set(`${CHANNEL}/1/7001/m`, PHOTO_THUMB)
  telegram.files.set(`${CHANNEL}/2/7002`, VIDEO)
  telegram.files.set(`${CHANNEL}/2/7002/m`, POSTER)
  telegram.files.set(`${CHANNEL}/3/7003`, PDF)
  return entry
}

const collection = (c: AccountsContext, externalId: string) =>
  c.db
    .select()
    .from(collections)
    .where(eq(collections.externalId, externalId))
    .get()!

describe('capturing a channel', () => {
  test('saves the channel under its id, its posts and their files', async () => {
    const { ctx, telegram, account } = setup()
    channel(telegram)
    const job = captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db))
    expect(job.connectionId).toBe(account)
    await ctx.queue.drain()

    expect(
      ctx.db
        .select()
        .from(captures)
        .all()
        .map((c) => [c.state, c.error]),
    ).toEqual(Array.from({ length: 4 }, () => ['complete', '']))
    // The channel moved from its username to its id; the posts were listed
    // by id and took their public address when captured.
    expect(
      ctx.db
        .select({
          kind: collections.kind,
          externalId: collections.externalId,
          url: collections.url,
        })
        .from(collections)
        .all()
        .toSorted((a, b) => a.externalId.localeCompare(b.externalId)),
    ).toEqual([
      {
        kind: 'profile',
        externalId: CHANNEL,
        url: 'https://t.me/harbor_notes',
      },
      {
        kind: 'post',
        externalId: `${CHANNEL}:1`,
        url: 'https://t.me/harbor_notes/1',
      },
      {
        kind: 'post',
        externalId: `${CHANNEL}:2`,
        url: 'https://t.me/harbor_notes/2',
      },
      {
        kind: 'post',
        externalId: `${CHANNEL}:3`,
        url: 'https://t.me/harbor_notes/3',
      },
    ])
    // One request for the channel, one for its history: the posts came
    // from the listing, and the name was asked for once.
    expect(telegram.count('contacts.resolveUsername')).toBe(1)
    expect(telegram.count('channels.getFullChannel')).toBe(1)
    expect(telegram.count('messages.getHistory')).toBe(1)
    expect(telegram.count('channels.getMessages')).toBe(0)
    expect(ctx.db.select().from(telegramPeers).all()).toMatchObject([
      { connectionId: account, channelId: CHANNEL, username: 'harbor_notes' },
    ])

    // The avatar hangs on the channel's entity, as any account's does.
    const profile = getCollection(ctx, collection(ctx, CHANNEL).id)
    expect(profile.graph!.entities[0]!.assets).toMatchObject([
      {
        purpose: 'avatar',
        state: 'ready',
        mime: 'image/jpeg',
        thumbnail: true,
      },
    ])
    expect(profile.graph!.entities[0]!.data).toMatchObject({
      username: 'harbor_notes',
      metadata: { followers: 1280 },
    })

    const photo = getCollection(ctx, collection(ctx, `${CHANNEL}:1`).id)
    expect(photo.assets.filter((a) => !a.purpose)).toMatchObject([
      {
        kind: 'image',
        state: 'ready',
        mime: 'image/jpeg',
        size: PHOTO.length,
        thumbnail: true,
        width: 320,
        height: 213,
      },
    ])
    const film = getCollection(ctx, collection(ctx, `${CHANNEL}:2`).id)
    expect(film.assets.filter((a) => !a.purpose)).toMatchObject([
      {
        kind: 'video',
        state: 'ready',
        mime: 'video/mp4',
        file_name: 'harbour.mp4',
        thumbnail: true,
      },
    ])
    const tables = getCollection(ctx, collection(ctx, `${CHANNEL}:3`).id)
    expect(tables.assets.filter((a) => !a.purpose)).toMatchObject([
      {
        kind: 'file',
        state: 'ready',
        mime: 'application/pdf',
        size: PDF.length,
        file_name: 'tides.pdf',
      },
    ])
    expect(tables.assets[0]!.download_url).toContain('tides.pdf')
    // The avatar is one file, whichever capture listed it.
    expect(ctx.db.select().from(blobs).all()).toHaveLength(4)
  })

  test('an edit is a new version; views and reactions are not', async () => {
    const { ctx, telegram } = setup()
    const entry = channel(telegram)
    captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db))
    await ctx.queue.drain()
    const post = collection(ctx, `${CHANNEL}:1`)
    const versions = () =>
      ctx.db
        .select()
        .from(revisions)
        .where(eq(revisions.collectionId, post.id))
        .all().length
    expect(versions()).toBe(1)

    // Seen more, and reacted to.
    entry.messages.set(1, {
      ...entry.messages.get(1)!,
      views: 9000,
      editDate: 1_760_050_000,
      editHide: true,
      reactions: {
        className: 'MessageReactions',
        results: [
          {
            className: 'ReactionCount',
            reaction: { className: 'ReactionEmoji', emoticon: '🌊' },
            count: 5,
          },
        ],
      },
    })
    captureURL(
      ctx,
      'https://t.me/harbor_notes/1',
      adminId(ctx.db),
      undefined,
      DEFAULT_OPTIONS,
      true,
    )
    await ctx.queue.drain()
    expect(versions()).toBe(1)
    const metrics = ctx.db
      .select()
      .from(captureMetrics)
      .all()
      .map((row) => row.metrics[`telegram.post/${CHANNEL}:1`])
      .filter(Boolean)
    expect(metrics.at(-1)).toMatchObject({
      '/views': 9000,
      '/reactions': [{ emoji: '🌊', count: 5 }],
    })

    // Rewritten by its author.
    entry.messages.set(1, {
      ...entry.messages.get(1)!,
      message: 'Dawn, corrected',
      editDate: 1_760_060_000,
      editHide: false,
    })
    captureURL(
      ctx,
      'https://t.me/harbor_notes/1',
      adminId(ctx.db),
      undefined,
      DEFAULT_OPTIONS,
      true,
    )
    await ctx.queue.drain()
    expect(versions()).toBe(2)
    const view = getCollection(ctx, post.id)
    expect(view.text).toBe('Dawn, corrected')
    // The photo is the same one: nothing was downloaded again.
    expect(telegram.read.filter((key) => key === `${CHANNEL}/1/7001`)).toEqual([
      `${CHANNEL}/1/7001`,
    ])
  })

  test('views alone make no history point, but stay in the trends', async () => {
    const { ctx, telegram } = setup()
    const entry = channel(telegram)
    captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db))
    await ctx.queue.drain()
    const { id } = collection(ctx, `${CHANNEL}:1`)
    const refresh = async (change: object) => {
      entry.messages.set(1, { ...entry.messages.get(1)!, ...change })
      captureURL(
        ctx,
        'https://t.me/harbor_notes/1',
        adminId(ctx.db),
        undefined,
        DEFAULT_OPTIONS,
        true,
      )
      await ctx.queue.drain()
    }
    const readings = () =>
      listCounts(ctx, id).points.map((p) => p.counts['/views'])
    const before = listHistory(ctx, id).items

    await refresh({ views: 9000 })
    expect(listHistory(ctx, id).items).toEqual(before)
    expect(readings().at(-1)).toBe(9000)

    await refresh({ views: 9100, forwards: 70 })
    expect(listHistory(ctx, id).items).toHaveLength(before.length + 1)
    expect(readings().at(-1)).toBe(9100)
  })

  test('a file over the size limit is not read: its poster and size are kept', async () => {
    const { ctx, telegram } = setup()
    const entry = channel(telegram)
    // Telegram states five gigabytes for the film.
    entry.messages.get(2)!.media.document.size = String(5 * 1024 ** 3)
    captureURL(
      ctx,
      'https://t.me/harbor_notes/2',
      adminId(ctx.db),
      undefined,
      resolveOptions({ max_file_mb: 500 }),
    )
    await ctx.queue.drain()
    expect(telegram.read).not.toContain(`${CHANNEL}/2/7002`)
    expect(telegram.read).toContain(`${CHANNEL}/2/7002/m`)
    expect(ctx.db.select().from(removedMedia).get()).toMatchObject({
      kind: 'video',
      reason: 'size',
      size: 5 * 1024 ** 3,
      thumbnailWidth: 320,
    })
    const post = collection(ctx, `${CHANNEL}:2`)
    const film = getCollection(ctx, post.id).assets.find((a) => !a.purpose)
    expect(film).toMatchObject({
      state: 'removed',
      oversize: true,
      source_size: 5 * 1024 ** 3,
      file_name: 'harbour.mp4',
      thumbnail: true,
    })
    expect(
      ctx.db
        .select()
        .from(captures)
        .where(eq(captures.collectionId, post.id))
        .get(),
    ).toMatchObject({ state: 'complete' })

    // By hand it is downloaded whatever its size.
    const asset = ctx.db
      .select()
      .from(assets)
      .where(eq(assets.purpose, ''))
      .get()!
    await restoreMedia(ctx, post.id, asset.id)
    await ctx.queue.drain()
    expect(telegram.read).toContain(`${CHANNEL}/2/7002`)
    expect(ctx.db.select().from(removedMedia).all()).toEqual([])
    expect(
      ctx.db
        .select()
        .from(blobThumbnails)
        .all()
        .some((t) => t.width === 320),
    ).toBe(true)
  })

  test('a file Telegram no longer has fails that media alone', async () => {
    const { ctx, telegram } = setup()
    channel(telegram)
    telegram.files.delete(`${CHANNEL}/3/7003`)
    captureURL(ctx, 'https://t.me/harbor_notes/3', adminId(ctx.db))
    await ctx.queue.drain()
    const post = collection(ctx, `${CHANNEL}:3`)
    expect(
      ctx.db
        .select()
        .from(captures)
        .where(eq(captures.collectionId, post.id))
        .get(),
    ).toMatchObject({ state: 'partial' })
    expect(
      getCollection(ctx, post.id).assets.filter((a) => !a.purpose),
    ).toMatchObject([{ state: 'failed', error: 'Telegram 上已没有这个文件' }])
  })

  test('a flood wait is a rate limit the job waits out, by method', async () => {
    const { ctx, telegram, account } = setup()
    channel(telegram)
    telegram.fail('channels.getFullChannel', 'FLOOD_WAIT_300')
    const job = captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(ctx.db.select().from(rateLimits).all()).toMatchObject([
      {
        scope: `telegram:session:${account}:channels.getFullChannel`,
        hits: 1,
      },
    ])
    // Still queued, with no attempt spent: it runs when the limit ends.
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'queued' })
  })

  test('a post keeps every custom emoji it uses, beyond the limit of other media', async () => {
    const { ctx, telegram } = setup()
    const WEBP = Buffer.concat([
      Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'),
      Buffer.alloc(32, 1),
    ])
    // Twenty distinct emoji, the last an animated (Lottie) one.
    const ids = Array.from(
      { length: 20 },
      (_, i) => `51000000000000001${String(i).padStart(2, '0')}`,
    )
    for (const [i, id] of ids.entries()) {
      telegram.emoji.set(
        id,
        emojiDocument(id, i === 19 ? 'animated' : 'static'),
      )
      telegram.files.set(
        `emoji/${id}`,
        i === 19 ? gzipSync(JSON.stringify({ v: '5.5.2', layers: [] })) : WEBP,
      )
    }
    telegram.files.set(`emoji/${ids[19]}/m`, WEBP)
    telegram.add({}, [
      messageFixture(CHANNEL, 1, {
        message: '🌊'.repeat(20),
        entities: ids.map((id, i) => ({
          className: 'MessageEntityCustomEmoji',
          offset: i * 2,
          length: 2,
          documentId: id,
        })),
      }),
    ])
    captureURL(ctx, 'https://t.me/harbor_notes/1', adminId(ctx.db))
    await vi.waitFor(
      async () => {
        await ctx.queue.drain()
        const view = getCollection(ctx, collection(ctx, `${CHANNEL}:1`).id)
        const root = view.graph!.entities.find((e) => e.key === 'post')!
        const emoji = root.assets!.filter((a) => a.purpose === 'emoji')
        expect(emoji).toHaveLength(20)
        expect(emoji.every((a) => a.state === 'ready')).toBe(true)
        // The Lottie file to play, with its still.
        expect(emoji.at(-1)).toMatchObject({ kind: 'file', thumbnail: true })
        expect(root.data.custom_emoji).toEqual(ids)
        expect(view.warnings).toEqual([])
      },
      { timeout: 5000, interval: 100 },
    )
  })

  test('custom emoji of a page are read once and saved as the posts’ images', async () => {
    const { ctx, telegram } = setup()
    const WEBP = Buffer.concat([
      Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'),
      Buffer.alloc(32, 1),
    ])
    for (const id of ['5100000000000000001', '5100000000000000002']) {
      telegram.emoji.set(id, emojiDocument(id))
      telegram.files.set(`emoji/${id}`, WEBP)
    }
    const custom = (id: string) => ({
      className: 'MessageEntityCustomEmoji',
      offset: 0,
      length: 2,
      documentId: id,
    })
    telegram.add({}, [
      messageFixture(CHANNEL, 1, {
        message: '🌊',
        entities: [custom('5100000000000000001')],
      }),
      messageFixture(CHANNEL, 2, {
        message: '🌊',
        entities: [custom('5100000000000000002')],
        reactions: {
          className: 'MessageReactions',
          results: [
            {
              className: 'ReactionCount',
              reaction: {
                className: 'ReactionCustomEmoji',
                documentId: '5100000000000000001',
              },
              count: 3,
            },
          ],
        },
      }),
    ])
    captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db))
    await vi.waitFor(
      async () => {
        await ctx.queue.drain()
        const view = getCollection(ctx, collection(ctx, `${CHANNEL}:2`).id)
        const root = view.graph!.entities.find((e) => e.key === 'post')!
        expect(root.assets?.map((a) => [a.purpose, a.state, a.mime])).toEqual([
          ['emoji', 'ready', 'image/webp'],
          ['emoji', 'ready', 'image/webp'],
        ])
        expect(root.data.custom_emoji).toEqual([
          '5100000000000000002',
          '5100000000000000001',
        ])
      },
      { timeout: 5000, interval: 100 },
    )
    // One request for the page; the listed posts asked nothing more, and
    // each emoji file was read once, the same one shared.
    expect(telegram.count('messages.getCustomEmojiDocuments')).toBe(1)
    expect(telegram.count('channels.getMessages')).toBe(0)
    expect(
      telegram.read.filter((key) => key === 'emoji/5100000000000000001'),
    ).toHaveLength(1)
  })

  test('a renamed channel stays one collection; its old name, taken by another, is that other', async () => {
    const { ctx, telegram } = setup()
    const entry = telegram.add({}, [messageFixture(CHANNEL, 1)])
    const options = resolveOptions({ posts: 'none' })
    captureURL(
      ctx,
      'https://t.me/harbor_notes',
      adminId(ctx.db),
      undefined,
      options,
    )
    await ctx.queue.drain()
    const first = collection(ctx, CHANNEL)

    // The channel takes a new username; another channel takes the old one.
    entry.channel.username = 'harbor_log'
    telegram.add({ id: '1500000009', title: 'Other Harbor' }, [
      messageFixture('1500000009', 1),
    ])
    captureURL(
      ctx,
      'https://t.me/harbor_log',
      adminId(ctx.db),
      undefined,
      options,
      true,
    )
    await ctx.queue.drain()
    expect(collection(ctx, CHANNEL)).toMatchObject({
      id: first.id,
      url: 'https://t.me/harbor_log',
    })
    // A post by the new name is the same post as by the old one.
    captureURL(ctx, 'https://t.me/harbor_log/1', adminId(ctx.db))
    await ctx.queue.drain()
    expect(collection(ctx, `${CHANNEL}:1`).url).toBe(
      'https://t.me/harbor_log/1',
    )
    captureURL(
      ctx,
      'https://t.me/harbor_notes',
      adminId(ctx.db),
      undefined,
      options,
      true,
    )
    await ctx.queue.drain()
    expect(collection(ctx, '1500000009')).toMatchObject({
      url: 'https://t.me/harbor_notes',
    })
    expect(collection(ctx, '1500000009').id).not.toBe(first.id)
    // What a link by name was first staged under holds nothing and is not
    // in the library: everything is kept by id.
    const staged = ctx.db
      .select({ id: collections.id, externalId: collections.externalId })
      .from(collections)
      .all()
      .filter((row) => row.externalId.startsWith('handle:'))
    expect(staged.length).toBeGreaterThan(0)
    for (const row of staged) {
      expect(
        ctx.db
          .select()
          .from(library)
          .where(eq(library.collectionId, row.id))
          .all(),
      ).toEqual([])
      expect(
        ctx.db
          .select()
          .from(revisions)
          .where(eq(revisions.collectionId, row.id))
          .all(),
      ).toEqual([])
    }
  })

  test('a mention opens the saved channel that goes by the name now', async () => {
    const { ctx, telegram } = setup()
    const options = resolveOptions({ posts: 'none' })
    telegram.add({ about: 'Our friends at @tide_office' })
    const friend = telegram.add({
      id: '1500000009',
      username: 'tide_office',
      title: 'Tide Office',
    })
    captureURL(
      ctx,
      'https://t.me/harbor_notes',
      adminId(ctx.db),
      undefined,
      options,
    )
    await ctx.queue.drain()
    const mention = () =>
      getCollection(ctx, collection(ctx, CHANNEL).id).graph!.entities.find(
        (e) => e.external_id === 'handle:tide_office',
      )!
    // Not saved: nothing to open here (the web links t.me).
    expect(mention().saved_collection_id).toBeUndefined()
    captureURL(
      ctx,
      'https://t.me/tide_office',
      adminId(ctx.db),
      undefined,
      options,
    )
    await ctx.queue.drain()
    expect(mention().saved_collection_id).toBe(collection(ctx, '1500000009').id)
    // The channel gives up the name: the mention is no longer it.
    friend.channel.username = 'tide_desk'
    captureURL(
      ctx,
      'https://t.me/c/1500000009',
      adminId(ctx.db),
      undefined,
      options,
      true,
    )
    await ctx.queue.drain()
    telegram.add({ id: '1500000010', username: 'tide_office', title: 'New' })
    captureURL(
      ctx,
      'https://t.me/tide_office',
      adminId(ctx.db),
      undefined,
      options,
    )
    await ctx.queue.drain()
    expect(mention().saved_collection_id).toBe(collection(ctx, '1500000010').id)
  })

  test('a reply captures the post it replies to, which its card then opens', async () => {
    const { ctx, telegram } = setup()
    telegram.add({}, [
      messageFixture(CHANNEL, 5, { message: 'When is high tide?' }),
      messageFixture(CHANNEL, 7, {
        message: 'At six.',
        replyTo: { className: 'MessageReplyHeader', replyToMsgId: 5 },
      }),
    ])
    captureURL(ctx, 'https://t.me/harbor_notes/7', adminId(ctx.db))
    // The account is lent to one request at a time: the post replied to
    // waits (a snooze of a second) while the channel's photo downloads.
    await vi.waitFor(
      async () => {
        await ctx.queue.drain()
        expect(collection(ctx, `${CHANNEL}:5`).url).toBe(
          'https://t.me/harbor_notes/5',
        )
      },
      { timeout: 5000, interval: 100 },
    )
    const asked = collection(ctx, `${CHANNEL}:5`)
    const reply = getCollection(ctx, collection(ctx, `${CHANNEL}:7`).id)
    expect(
      reply.graph!.entities.find((e) => e.external_id === `${CHANNEL}:5`),
    ).toMatchObject({
      type: 'telegram.post',
      saved_collection_id: asked.id,
      saved_text: 'When is high tide?',
    })
  })

  test('a forward is a repost of the post it came from, captured as asked', async () => {
    for (const references of [true, false]) {
      const { ctx, telegram } = setup()
      telegram.add(
        { id: '1500000003', username: 'tide_office', title: 'Tide Office' },
        [messageFixture('1500000003', 88, { message: 'Spring tide' })],
      )
      telegram.add({}, [
        messageFixture(CHANNEL, 1, { message: 'Our own' }),
        messageFixture(CHANNEL, 2, {
          message: 'Spring tide',
          fwdFrom: {
            className: 'MessageFwdHeader',
            fromId: { className: 'PeerChannel', channelId: '1500000003' },
            channelPost: 88,
          },
        }),
        messageFixture(CHANNEL, 3, {
          message: 'Passed on',
          fwdFrom: { className: 'MessageFwdHeader', fromName: 'Someone' },
        }),
      ])
      const options = resolveOptions({ capture_references: references })
      const { collectionId } = captureURL(
        ctx,
        'https://t.me/harbor_notes',
        adminId(ctx.db),
        undefined,
        options,
      )
      // The original waits for the account the forwards' own captures hold.
      await vi.waitFor(
        async () => {
          await ctx.queue.drain()
          expect(
            ctx.db
              .select()
              .from(collections)
              .where(eq(collections.externalId, '1500000003:88'))
              .get()?.id !== undefined,
          ).toBe(references)
        },
        { timeout: 5000, interval: 100 },
      )
      const ids = (filter: Parameters<typeof listCollections>[1]) =>
        listCollections(ctx, filter)
          .items.map((item) => item.external_id)
          .toSorted()
      // Both forwards are reposts, in the library and under the channel;
      // the post one of them reposts stays an original.
      expect(ids({ postType: 'repost' })).toEqual([
        `${CHANNEL}:2`,
        `${CHANNEL}:3`,
      ])
      expect(
        ids({
          postType: 'repost',
          relatedTo: collectionId,
          entityType: 'telegram.post',
        }),
      ).toEqual([`${CHANNEL}:2`, `${CHANNEL}:3`])
      expect(ids({ postType: 'post', entityType: 'telegram.post' })).toEqual(
        references ? [`${CHANNEL}:1`, '1500000003:88'] : [`${CHANNEL}:1`],
      )
      const forward = getCollection(ctx, collection(ctx, `${CHANNEL}:2`).id)
      const original = forward.graph!.entities.find(
        (e) => e.external_id === '1500000003:88',
      )
      expect(original?.saved_collection_id).toBe(
        references ? collection(ctx, '1500000003:88').id : undefined,
      )
      if (references)
        expect(
          getCollection(
            ctx,
            collection(ctx, '1500000003:88').id,
          ).incoming_relations?.map((r) => [r.type, r.entity.external_id]),
        ).toEqual([['reposted', `${CHANNEL}:2`]])
      await ctx.queue.stop()
    }
  })

  test('an update reads until the posts saved before; older pages read on', async () => {
    const { ctx, telegram } = setup()
    const entry = telegram.add(
      {},
      Array.from({ length: 250 }, (_, i) => messageFixture(CHANNEL, i + 1)),
    )
    const posts = () =>
      ctx.db
        .select({ id: collections.externalId })
        .from(collections)
        .where(eq(collections.kind, 'post'))
        .all()
        .map((row) => Number(row.id.split(':', 2)[1]))
        .toSorted((a, b) => a - b)
    // The newest five, to begin with.
    const { collectionId } = captureURL(
      ctx,
      'https://t.me/harbor_notes',
      adminId(ctx.db),
      undefined,
      resolveOptions({ count: 5 }),
    )
    await ctx.queue.drain()
    expect(posts()).toEqual([246, 247, 248, 249, 250])

    // Three more are posted. An update reads pages of a hundred until one
    // holds posts saved before, and one page more: 253 down to 54.
    for (const id of [251, 252, 253])
      entry.messages.set(id, messageFixture(CHANNEL, id))
    startUpdate(
      ctx,
      { target: 'collection', id: collectionId },
      {
        userId: adminId(ctx.db),
        options: resolveOptions({ posts: 'until_existing' }),
      },
    )
    await ctx.queue.drain()
    expect(posts()).toHaveLength(200)
    expect(posts()[0]).toBe(54)

    // Older posts read on from there.
    startUpdate(
      ctx,
      { target: 'collection', id: collectionId },
      {
        userId: adminId(ctx.db),
        options: resolveOptions({ count: 100 }),
        older: true,
      },
    )
    await ctx.queue.drain()
    expect(posts()).toHaveLength(253)
    expect(posts()[0]).toBe(1)
    // The name was asked for once; every post came from a listing.
    expect(telegram.count('contacts.resolveUsername')).toBe(1)
    expect(telegram.count('channels.getMessages')).toBe(0)
  }, 30_000)

  test('older posts read on from the oldest read, not from the newest update', async () => {
    const { ctx, telegram } = setup()
    const entry = telegram.add(
      {},
      Array.from({ length: 400 }, (_, i) => messageFixture(CHANNEL, i + 1)),
    )
    const posts = () =>
      ctx.db
        .select({ id: collections.externalId })
        .from(collections)
        .where(eq(collections.kind, 'post'))
        .all()
        .map((row) => Number(row.id.split(':', 2)[1]))
        .toSorted((a, b) => a - b)
    const older = async () => {
      startUpdate(
        ctx,
        { target: 'collection', id: collectionId },
        {
          userId: adminId(ctx.db),
          options: resolveOptions({ count: 100 }),
          older: true,
        },
      )
      await ctx.queue.drain()
    }
    const { collectionId } = captureURL(
      ctx,
      'https://t.me/harbor_notes',
      adminId(ctx.db),
      undefined,
      resolveOptions({ count: 100 }),
    )
    await ctx.queue.drain()
    await older()
    expect(posts()[0]).toBe(201)

    // Three new posts; an update reads down to the saved ones and a page
    // more, which ends above where the older posts got to (at 204).
    for (const id of [401, 402, 403])
      entry.messages.set(id, messageFixture(CHANNEL, id))
    startUpdate(
      ctx,
      { target: 'collection', id: collectionId },
      {
        userId: adminId(ctx.db),
        options: resolveOptions({ posts: 'until_existing' }),
      },
    )
    await ctx.queue.drain()
    expect(posts()[0]).toBe(201)

    telegram.offsets.length = 0
    await older()
    // From 201 on, reading none of 203–201 again.
    expect(telegram.offsets[0]).toBe(201)
    expect(posts()).toHaveLength(303)
    expect(posts()[0]).toBe(101)
  }, 30_000)

  test('without an account it says what to set up', () => {
    const { ctx } = setup({ account: false, setup: '先配置 Telegram 应用' })
    expect(() =>
      captureURL(ctx, 'https://t.me/harbor_notes', adminId(ctx.db)),
    ).toThrow('先配置 Telegram 应用')
    const plain = setup({ account: false })
    expect(() =>
      captureURL(plain.ctx, 'https://t.me/harbor_notes', adminId(plain.ctx.db)),
    ).toThrow('需要先在采集账号中添加并选择 Telegram 账号')
  })
})
