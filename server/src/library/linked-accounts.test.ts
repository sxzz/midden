import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, test } from 'vitest'
import { addAccount } from '#accounts/accounts.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { createThreadsPlatform } from '#platforms/threads/index.ts'
import { CaptureStrategy } from '#platforms/threads/strategy.ts'
import { profile, webFixture } from '#platforms/threads/test-fixtures.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform } from '#testing/fake-platform.ts'
import { capture, JPEG } from '#testing/library.ts'
import { SYSTEM } from '#users/principal.ts'
import { getPublicCollection } from './public.ts'
import { getCollection } from './read.ts'
import { createShare } from './shares.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Platform } from '#platforms/platform.ts'
import type { Node } from '#platforms/threads/entities.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** Instagram, as far as the library sees it: profiles by handle. */
function fakeInstagram(profiles: Record<string, Node>): Platform {
  const base = fakePlatform({
    current: (req) => {
      const handle = req.externalId.replace('handle:', '')
      const found = profiles[handle]!
      return {
        text: '',
        graph: {
          root: 'author',
          entities: [
            {
              key: 'author',
              type: 'instagram.profile',
              externalId: found.id,
              dataJson: Buffer.from(JSON.stringify(found.data)),
              resourceIndices: [],
              contextOnly: false,
            },
          ],
          relations: [],
        },
        canonicalTarget: {
          url: `https://www.instagram.com/${handle}/`,
          platform: 'instagram',
          kind: 'profile',
          objectScope: '',
          externalId: found.id,
          collection: true,
          refreshOnSubmit: true,
        },
      }
    },
  })
  const types = ['instagram.profile']
  return {
    ...base,
    description: {
      ...base.description,
      adapterId: 'instagram',
      displayName: 'Instagram',
      hosts: ['www.instagram.com'],
      entityTypes: [
        { ...base.description.entityTypes[1]!, name: 'instagram.profile' },
      ],
      providers: base.description.providers.map((p) => ({
        ...p,
        entityTypes: types,
      })),
    },
    resolve(raw) {
      const handle = new URL(raw).pathname.split('/', 2)[1]!.toLowerCase()
      return {
        url: `https://www.instagram.com/${handle}/`,
        platform: 'instagram',
        kind: 'profile',
        objectScope: '',
        externalId: /^\d+$/.test(handle) ? handle : `handle:${handle}`,
        collection: true,
        refreshOnSubmit: true,
      }
    },
  }
}

const threadsUser = (extra: Node) =>
  profile({ biography: 'Writes', text_app_biography: undefined, ...extra })

let threadsAccount = ''

/** Threads read with a Threads account over fixtures, beside `instagram`. */
async function setup(threads: Node, instagram: Record<string, Node> = {}) {
  const web = webFixture({
    handles: { [threads.username]: { pk: threads.pk } },
    profiles: {
      [threads.pk]: threads,
      '9100': { pk: '9100', username: 'fixture.reader' },
    },
    timelines: { '': { rows: [] } },
  })
  const accounts = testContext({
    platforms: [
      fakeInstagram(instagram),
      createThreadsPlatform(new CaptureStrategy(web), web),
    ],
    handlers: captureHandlers,
    fetch: () => Promise.resolve(new Response(JPEG)),
  })
  ctx = accounts
  ;({ id: threadsAccount } = await addAccount(accounts, 'threads', {
    credential: Buffer.from(
      'sessionid=9100%3Afixture%3Atoken; csrftoken=fixture-csrf; ds_user_id=9100',
    ),
  }))
  accounts.queue.start()
  return accounts
}

const THREADS = 'https://www.threads.com/@fixture.writer'
const INSTAGRAM = 'https://www.instagram.com/fixture.writer/'

describe('a Threads account and its Instagram account', () => {
  test('a Threads profile that shows its Instagram links to it, saved or not', async () => {
    const c = await setup(threadsUser({ show_text_post_app_badge: true }), {
      'fixture.writer': {
        id: '8001',
        data: { username: 'fixture.writer', name: 'Fixture' },
      },
    })
    const threads = (
      await capture(c, { url: THREADS, connectionId: threadsAccount })
    ).collectionId
    expect(getCollection(c, threads).linked_account).toMatchObject({
      type: 'instagram.profile',
      external_id: 'handle:fixture.writer',
      data: { username: 'fixture.writer' },
    })
    expect(getCollection(c, threads).linked_account!.id).toBeUndefined()

    // Once saved, both pages link to each other's saved collection.
    const instagram = (await capture(c, INSTAGRAM)).collectionId
    const linked = getCollection(c, threads).linked_account!
    expect(linked).toMatchObject({
      type: 'instagram.profile',
      external_id: '8001',
      data: { username: 'fixture.writer', name: 'Fixture' },
    })
    expect(linked.id).toBeTruthy()
    expect(linked.saved_collection_id).toBe(instagram)
    expect(getCollection(c, instagram).linked_account).toMatchObject({
      type: 'threads.profile',
      external_id: '9001',
      saved_collection_id: threads,
    })
  })

  test('an Instagram profile whose Threads badge names the account links to it', async () => {
    // The Threads profile hides its Instagram; the Instagram one names it.
    const c = await setup(threadsUser({ show_text_post_app_badge: false }), {
      'fixture.ig': {
        id: '8001',
        data: {
          username: 'fixture.ig',
          metadata: { threads_username: 'fixture.writer' },
        },
      },
    })
    const instagram = (
      await capture(c, 'https://www.instagram.com/fixture.ig/')
    ).collectionId
    expect(getCollection(c, instagram).linked_account).toMatchObject({
      type: 'threads.profile',
      external_id: 'handle:fixture.writer',
    })
    const threads = (
      await capture(c, { url: THREADS, connectionId: threadsAccount })
    ).collectionId
    expect(getCollection(c, threads).linked_account).toMatchObject({
      type: 'instagram.profile',
      external_id: '8001',
      data: { username: 'fixture.ig' },
    })
  })

  test('the same username alone links nothing', async () => {
    const c = await setup(threadsUser({ show_text_post_app_badge: false }), {
      'fixture.writer': { id: '8001', data: { username: 'fixture.writer' } },
    })
    const threads = (
      await capture(c, { url: THREADS, connectionId: threadsAccount })
    ).collectionId
    const instagram = (await capture(c, INSTAGRAM)).collectionId
    expect(getCollection(c, threads).linked_account).toBeUndefined()
    expect(getCollection(c, instagram).linked_account).toBeUndefined()
  })

  test('a shared page links within the share only', async () => {
    const c = await setup(threadsUser({ show_text_post_app_badge: true }), {
      'fixture.writer': { id: '8001', data: { username: 'fixture.writer' } },
    })
    const threads = (
      await capture(c, { url: THREADS, connectionId: threadsAccount })
    ).collectionId
    await capture(c, INSTAGRAM)
    const share = createShare(c.db, { target: 'collection', id: threads })
    const view = getPublicCollection(
      { ...c, principal: SYSTEM },
      share.slug,
      threads,
    )
    expect(view.linked_account).toMatchObject({ type: 'instagram.profile' })
    expect(view.linked_account!.saved_collection_id).toBeUndefined()
  })
})
