import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { captures, entityVersions, revisions } from '#db/schema.ts'
import { getEntity } from '#library/entities.ts'
import { getCaptureCollection, getCollection } from '#library/read.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, type FakeFetch } from '#testing/fake-platform.ts'
import { jpegOf } from '#testing/images.ts'
import { revisionGraphMismatches } from '#testing/revision-digests.ts'
import { adminId } from '#users/users.ts'
import { storedPayload } from './graph-skeleton.ts'
import { captureHandlers } from './handlers.ts'
import { revisionPayload } from './revision-payloads.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'
import type { Payload } from './payload.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const IMAGE = jpegOf(40, 20, 'image')
const AVATAR = jpegOf(10, 10, 'avatar')

function setup(fetch: FakeFetch) {
  const handle = { current: fetch }
  ctx = testContext({
    platforms: [fakePlatform(handle)],
    handlers: captureHandlers,
    fetch: async (input) => {
      const url = String(input)
      const file = url.endsWith('/image.jpg')
        ? IMAGE
        : url.endsWith('/avatar.jpg')
          ? AVATAR
          : undefined
      return new Response(file ?? null, { status: file ? 200 : 404 })
    },
  })
  ctx.queue.start()
  return { ctx, handle }
}

async function capture(c: CaptureContext, id: string) {
  const job = submit(c, {
    userId: adminId(c.db),
    url: `https://fake.test/p/${id}`,
  })
  await c.queue.drain()
  return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
}

const entity = (
  key: string,
  type: string,
  externalId: string,
  data: Record<string, unknown>,
  extra: { resourceIndices?: number[]; contextOnly?: boolean } = {},
) => ({
  key,
  type,
  externalId,
  dataJson: Buffer.from(JSON.stringify(data)),
  resourceIndices: extra.resourceIndices ?? [],
  contextOnly: extra.contextOnly ?? false,
})

/** A post with an image, its author with an avatar, and a mention. */
const post =
  (author?: Record<string, unknown>): FakeFetch =>
  (req) => ({
    text: 'An invented sentence.',
    resources: [
      { url: 'https://m.test/image.jpg', purpose: '' },
      { url: 'https://m.test/avatar.jpg', purpose: 'avatar' },
    ].map((r) => ({
      kind: 'image',
      immutableKey: '',
      altText: '',
      sensitive: false,
      ...r,
    })),
    graph: {
      root: 'post',
      entities: [
        entity(
          'post',
          'fake.post',
          req.externalId,
          { text: 'An invented sentence.', likes: 3 },
          { resourceIndices: [0] },
        ),
        entity(
          'author',
          'fake.profile',
          '7',
          author ?? { name: 'Author', bio: 'Made up.' },
          {
            resourceIndices: [1],
            contextOnly: true,
          },
        ),
        entity(
          'mention',
          'fake.profile',
          '8',
          { name: 'Someone' },
          { contextOnly: true },
        ),
      ],
      relations: [
        { source: 'post', target: 'mention', type: 'mentions' },
        { source: 'post', target: 'author', type: 'authored_by' },
      ],
    },
  })

describe('revision payloads', () => {
  test('a revision stores the skeleton of its graph; reads put the graph back', async () => {
    const { ctx } = setup(post())
    const done = await capture(ctx, '1')
    expect(done.state).toBe('complete')
    const revision = ctx.db.select().from(revisions).get()!
    expect(revision.payload).toEqual({
      text: 'An invented sentence.',
      text_kind: 'plain',
      warnings: [],
      adapter_version: '1',
      media_sensitive: [false, false],
      media_descriptions: ['', ''],
      graph: {
        root: 'post',
        entities: [
          { key: 'author', resource_indices: [1], context_only: true },
          { key: 'mention', context_only: true },
          { key: 'post', resource_indices: [0] },
        ],
      },
    })
    const whole = revisionPayload(ctx.db, revision)
    expect(whole.graph).toEqual({
      root: 'post',
      entities: [
        expect.objectContaining({
          key: 'author',
          type: 'fake.profile',
          external_id: '7',
          data: { name: 'Author', bio: 'Made up.' },
          resource_indices: [1],
          context_only: true,
        }),
        expect.objectContaining({
          key: 'mention',
          data: { name: 'Someone' },
          context_only: true,
        }),
        expect.objectContaining({
          key: 'post',
          type: 'fake.post',
          external_id: '1',
          // Counts are the capture's, not the revision's.
          data: { text: 'An invented sentence.' },
          resource_indices: [0],
        }),
      ],
      // Ordered as the graph check orders them.
      relations: [
        { source: 'post', target: 'author', type: 'authored_by' },
        { source: 'post', target: 'mention', type: 'mentions' },
      ],
    })
    expect(storedPayload(whole)).toEqual(revision.payload)
    // The size still counts what the capture saved.
    expect(revision.contentBytes).toBeGreaterThan(
      Buffer.byteLength(JSON.stringify(revision.payload)),
    )
    expect(revisionGraphMismatches(ctx)).toEqual({
      checked: 1,
      mismatches: [],
    })

    const view = getCollection(ctx, done.collectionId)
    const author = view.graph!.entities.find((e) => e.key === 'author')!
    expect(author.assets?.map((a) => a.purpose)).toEqual(['avatar'])
    expect(view.graph!.entities.find((e) => e.key === 'post')!.data).toEqual({
      text: 'An invented sentence.',
      likes: 3,
    })
    // An entity reads as its capture shows it, without links to saved ones.
    for (const shown of getCaptureCollection(ctx, done.id).graph!.entities)
      expect(getEntity(ctx, shown.id!)).toEqual(shown)
  })

  test('an unchanged capture keeps its revision, also when a version holds its data in another key order', async () => {
    const { ctx, handle } = setup(post({ name: 'Author', bio: 'Made up.' }))
    await capture(ctx, '1')
    // The same author, its fields written in another order: the same
    // content, so post 2 refers to the version post 1 stored.
    handle.current = post({ bio: 'Made up.', name: 'Author' })
    const first = await capture(ctx, '2')
    expect(
      ctx.db
        .select()
        .from(entityVersions)
        .all()
        .filter((v) => (v.data as { name?: string }).name === 'Author'),
    ).toHaveLength(1)
    const revision = ctx.db
      .select()
      .from(revisions)
      .where(eq(revisions.collectionId, first.collectionId))
      .get()!
    const author = revisionPayload(ctx.db, revision).graph!.entities.find(
      (e) => e.key === 'author',
    )!
    expect(Object.keys(author.data)).toEqual(['name', 'bio'])

    const again = await capture(ctx, '2')
    expect(again.revisionId).toBe(first.revisionId)
    expect(
      ctx.db
        .select()
        .from(revisions)
        .where(eq(revisions.collectionId, first.collectionId))
        .all(),
    ).toHaveLength(1)
    expect(revisionGraphMismatches(ctx).mismatches).toEqual([])
  })

  test('a revision without a graph reads as it was stored', () => {
    const { ctx } = setup(post())
    const payload: Payload = {
      text: 'Plain.',
      text_kind: 'plain',
      warnings: [],
      adapter_version: '1',
    }
    expect(storedPayload(payload)).toEqual(payload)
    expect(revisionPayload(ctx.db, { id: 'none', payload })).toEqual(payload)
  })
})
