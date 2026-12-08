import { afterEach, describe, expect, test } from 'vitest'
import { newId } from '#db/id.ts'
import {
  collectionIdentityAliases,
  collections,
  entities,
  entityVersions,
  library,
} from '#db/schema.ts'
import { createInstagramPlatform } from '#platforms/instagram/index.ts'
import { createTelegramPlatform } from '#platforms/telegram/index.ts'
import { memoryPeers } from '#platforms/telegram/peers.ts'
import { FakeTelegram } from '#platforms/telegram/test-fixtures.ts'
import { createThreadsPlatform } from '#platforms/threads/index.ts'
import { createXPlatform } from '#platforms/x/index.ts'
import { testContext } from '#testing/context.ts'
import { adminPrincipal } from '#testing/principals.ts'
import { PUBLIC } from '#users/principal.ts'
import { collectionOfLink, middenLink } from './link-lookup.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Database } from '#db/client.ts'

const ID = '0f6b2c1e-8a3d-4b5e-9c7f-1a2b3c4d5e6f'
const ORIGINS = ['https://midden.test', 'https://other.test']

describe('midden links', () => {
  test('a collection’s page, a public link, the Mini App’s link', () => {
    const link = (url: string) => middenLink(url, ORIGINS, 'MiddenBot')
    expect(link(`https://midden.test/collection/${ID}`)).toEqual({
      collection: ID,
    })
    // Under the app's base path, a page under it, another of its origins.
    expect(link(`https://other.test/app/collection/${ID}/history`)).toEqual({
      collection: ID,
    })
    expect(link(`https://midden.test/collection/${ID.toUpperCase()}`)).toEqual({
      collection: ID,
    })
    expect(link('https://midden.test/s/my-cats')).toEqual({ slug: 'my-cats' })
    expect(link(`https://midden.test/s/my-cats/collection/${ID}`)).toEqual({
      slug: 'my-cats',
      collection: ID,
    })
    expect(link(`https://t.me/middenbot?startapp=c_${ID}`)).toEqual({
      collection: ID,
    })
  })

  test('a public link with a slug in another script, readable or escaped', () => {
    const link = (url: string) => middenLink(url, ORIGINS)
    expect(link('https://midden.test/s/猫猫合集')).toEqual({ slug: '猫猫合集' })
    expect(
      link(
        `https://midden.test/s/${encodeURIComponent('ねこ-まとめ')}/collection/${ID}/history`,
      ),
    ).toEqual({ slug: 'ねこ-まとめ', collection: ID })
    // Broken escapes name nothing, not another page.
    expect(link('https://midden.test/s/%E7%8C')).toBeUndefined()
  })

  test('anything else is not one', () => {
    const link = (url: string) => middenLink(url, ORIGINS, 'MiddenBot')
    for (const url of [
      `https://elsewhere.test/collection/${ID}`,
      `http://midden.test/collection/${ID}`,
      'https://midden.test/collection/not-an-id',
      'https://midden.test/settings',
      `https://t.me/OtherBot?startapp=c_${ID}`,
      `https://t.me/MiddenBot?startapp=r_${ID}`,
      'not a link',
    ])
      expect(link(url)).toBeUndefined()
    // Without a bot, no Mini App link.
    expect(
      middenLink(`https://t.me/MiddenBot?startapp=c_${ID}`, ORIGINS),
    ).toBeUndefined()
  })
})

describe('a platform’s link to what is saved', () => {
  let ctx: AccountsContext | undefined
  afterEach(async () => {
    await ctx?.queue.stop()
    ctx = undefined
  })

  /** The four platforms, and what a lookup reads. */
  function setup() {
    ctx = testContext({
      platforms: [
        createXPlatform(),
        createInstagramPlatform(),
        createThreadsPlatform(),
        createTelegramPlatform({
          connector: new FakeTelegram(),
          peers: memoryPeers(),
        }),
      ],
    })
    const lookup = {
      db: ctx.db,
      platforms: ctx.platforms,
      origins: ORIGINS,
      bot: 'MiddenBot',
    }
    return {
      db: ctx.db,
      find: (text: string, principal = adminPrincipal(ctx!.db)) =>
        collectionOfLink(lookup, principal, text),
    }
  }

  /** A collection, in the library unless `saved` is false. */
  function collection(
    db: Database,
    target: { platform: string; kind: string; externalId: string },
    saved = true,
  ): string {
    const id = newId()
    db.insert(collections)
      .values({
        id,
        ...target,
        url: `https://${target.platform}.test/${target.externalId}`,
        providerId: 'p',
      })
      .run()
    if (saved)
      db.insert(library)
        .values({
          collectionId: id,
          providerId: 'p',
          adapterId: target.platform,
        })
        .run()
    return id
  }

  /** An account the library has read, going by `username` now. */
  function account(
    db: Database,
    platform: string,
    externalId: string,
    username: string,
  ) {
    const id = newId()
    db.insert(entities)
      .values({ id, platform, kind: `${platform}.profile`, externalId })
      .run()
    db.insert(entityVersions)
      .values({
        id: newId(),
        entityId: id,
        contentHash: `h${id}`,
        data: { username, name: username },
      })
      .run()
  }

  test('X: its hosts, the FxEmbed mirrors, tracking parameters; an account by its handle', () => {
    const { db, find } = setup()
    const post = collection(db, {
      platform: 'x',
      kind: 'post',
      externalId: '1860000000000000001',
    })
    for (const link of [
      'https://x.com/orla_fixture/status/1860000000000000001',
      'https://x.com/Someone_Else/status/1860000000000000001?s=20&t=AbCdEf',
      'https://twitter.com/orla_fixture/status/1860000000000000001/photo/1',
      'https://mobile.twitter.com/orla_fixture/status/1860000000000000001',
      'https://www.x.com/i/web/status/1860000000000000001',
      'https://fxtwitter.com/orla_fixture/status/1860000000000000001',
      'https://d.fxtwitter.com/orla_fixture/status/1860000000000000001',
      'https://fixupx.com/orla_fixture/status/1860000000000000001/ja',
      'https://g.fixupx.com/orla_fixture/status/1860000000000000001/zh-Hans',
      'https://fxtwitter.com/orla_fixture/status/1860000000000000001/photo/2/en/',
      // An article's share link carries its post's id.
      'https://x.com/orla_fixture/article/1860000000000000001',
      'https://twitter.com/orla_fixture/article/1860000000000000001/?s=20',
      '  https://x.com/orla_fixture/status/1860000000000000001  ',
    ])
      expect([link, find(link)]).toEqual([link, post])

    account(db, 'x', '42', 'Orla_Fixture')
    const profile = collection(db, {
      platform: 'x',
      kind: 'profile',
      externalId: '42',
    })
    for (const link of [
      'https://x.com/orla_fixture',
      'https://twitter.com/Orla_Fixture?lang=en',
      'https://x.com/i/user/42',
    ])
      expect([link, find(link)]).toEqual([link, profile])
  })

  test('Instagram, Threads, Telegram: kept by id, found by the handle in the link', () => {
    const { db, find } = setup()
    // Captured by its handle and moved to its id: the alias says where.
    const igProfile = collection(db, {
      platform: 'instagram',
      kind: 'profile',
      externalId: '5550001',
    })
    db.insert(collectionIdentityAliases)
      .values({
        platform: 'instagram',
        kind: 'profile',
        objectScope: '',
        externalId: 'handle:fern.fixture',
        collectionId: igProfile,
      })
      .run()
    const igPost = collection(db, {
      platform: 'instagram',
      kind: 'post',
      // The shortcode `AbC123` as Instagram's id.
      externalId: '453729719',
    })
    // Saved from elsewhere, never by its handle: the account says whose.
    account(db, 'threads', '6660001', 'moss_fixture')
    const threadsProfile = collection(db, {
      platform: 'threads',
      kind: 'profile',
      externalId: '6660001',
    })
    account(db, 'telegram', '1001', 'harbor_fixture')
    const channel = collection(db, {
      platform: 'telegram',
      kind: 'profile',
      externalId: '1001',
    })
    const channelPost = collection(db, {
      platform: 'telegram',
      kind: 'post',
      externalId: '1001:12',
    })
    const cases: [string, string][] = [
      ['https://www.instagram.com/Fern.Fixture/', igProfile],
      ['https://m.instagram.com/fern.fixture?igsh=abc', igProfile],
      ['https://www.instagram.com/p/AbC123/?igsh=xyz', igPost],
      ['https://instagram.com/reel/AbC123/', igPost],
      ['https://www.threads.net/@moss_fixture', threadsProfile],
      ['https://threads.com/@Moss_Fixture', threadsProfile],
      ['https://t.me/harbor_fixture', channel],
      ['https://telegram.me/Harbor_Fixture', channel],
      ['https://t.me/harbor_fixture/12', channelPost],
      ['https://t.me/s/harbor_fixture/12?single', channelPost],
      ['https://t.me/c/1001/12', channelPost],
    ]
    for (const [link, id] of cases)
      expect([link, find(link)]).toEqual([link, id])
  })

  test('nothing for what is not saved, or not a link of a platform', () => {
    const { db, find } = setup()
    collection(
      db,
      { platform: 'x', kind: 'post', externalId: '1860000000000000002' },
      false,
    )
    for (const text of [
      'https://x.com/orla_fixture/status/1860000000000000002',
      'https://x.com/orla_fixture/status/1860000000000000003',
      // A handle nobody is known by: no platform is asked.
      'https://x.com/nobody_fixture',
      'https://t.me/nobody_fixture/3',
      'https://example.com/a/status/1',
      'https://x.com/orla_fixture/status/1 and more',
      'orla_fixture',
      '',
    ])
      expect([text, find(text)]).toEqual([text, undefined])
  })

  test('a midden link: the collection it shows, when saved and seen', () => {
    const { db, find } = setup()
    const id = collection(db, {
      platform: 'x',
      kind: 'post',
      externalId: '1860000000000000004',
    })
    expect(find(`https://midden.test/collection/${id}`)).toBe(id)
    expect(find(`https://t.me/MiddenBot?startapp=c_${id}`)).toBe(id)
    expect(find(`https://midden.test/collection/${ID}`)).toBeUndefined()
    // A share's visitor sees no collection by its id.
    expect(find(`https://midden.test/collection/${id}`, PUBLIC)).toBeUndefined()
  })
})
