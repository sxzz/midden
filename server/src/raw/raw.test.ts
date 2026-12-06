import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { asc, eq, getColumns } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { backoffMs, retryAfterMs } from '#blob/s3.ts'
import { captureHandlers } from '#capture/handlers.ts'
import {
  collectCollections,
  pruneSourceResponses,
} from '#capture/maintenance.ts'
import { submit } from '#capture/submit.ts'
import { newId } from '#db/id.ts'
import {
  jobs,
  rawGarbage,
  rawPackDirty,
  rawPacks,
  rawUploadFailures,
  sourceResponseBodies,
  sourceResponses,
} from '#db/schema.ts'
import {
  RANK,
  RetryError,
  SnoozeError,
  withOrigin,
  type Job,
} from '#jobs/queue.ts'
import { deleteCollection } from '#library/delete.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { FakeS3 } from '#testing/fake-s3.ts'
import { adminId } from '#users/users.ts'
import { collectRawGarbage, collectRawPacks } from './collect.ts'
import { rawGetCommand } from './get.ts'
import {
  compressBody,
  PACK_BYTES,
  PackBuilder,
  packIndex,
  RawMismatchError,
} from './pack.ts'
import { reconcileRawPacks } from './reconcile.ts'
import { deleteSourceResponses, sourceBody } from './responses.ts'
import { rawKey } from './store.ts'
import {
  failRawUpload,
  queueRawPacks,
  runRawUpload,
  type PackKind,
} from './upload.ts'
import type { CaptureContext } from '#capture/context.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex')

let s3: FakeS3
let ctx: CaptureContext | undefined
beforeEach(async () => {
  s3 = await new FakeS3({ bucket: 'raw-private' }).start()
})
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
  await s3.stop()
})

/** Post `n`'s raw response; posts in `same` share one body. */
const bodyOf = (id: string, same: string[] = []) =>
  Buffer.from(
    JSON.stringify({
      data: { id: same.includes(id) ? 'shared' : id, text: 'x'.repeat(500) },
    }),
  )

function setup(
  options: { raw?: boolean; same?: string[]; vary?: boolean } = {},
) {
  const clock = { now: Date.now() }
  s3.now = () => clock.now
  let fetches = 0
  ctx = testContext({
    now: () => clock.now,
    platforms: [
      fakePlatform({
        current: (req) => ({
          text: `post ${req.externalId}`,
          graph: postGraph(req.externalId, {}),
          sourceResponses: [
            {
              // Varied: a response that differs from fetch to fetch while
              // the post does not.
              body: options.vary
                ? bodyOf(`${req.externalId}-${++fetches}`)
                : bodyOf(req.externalId, options.same),
              contentType: 'application/json',
              sourceUrl: `https://api.test/${req.externalId}/${fetches}`,
              visibility: 1,
            },
          ],
        }),
      }),
    ],
    handlers: captureHandlers,
    ...(options.raw === false ? {} : { raw: s3.rawStore() }),
  })
  ctx.queue.start()
  return { c: ctx, clock }
}

/** The rows, each with its body while it is in the database, else null. */
const rows = (c: CaptureContext) =>
  c.db
    .select({ ...getColumns(sourceResponses), body: sourceResponseBodies.body })
    .from(sourceResponses)
    .leftJoin(
      sourceResponseBodies,
      eq(sourceResponseBodies.responseId, sourceResponses.id),
    )
    .orderBy(asc(sourceResponses.id))
    .all()
const inPack = (row?: { body: Buffer | null; packId: number | null }) =>
  row?.body === null && row.packId !== null
const packs = (c: CaptureContext) =>
  c.db.select().from(rawPacks).orderBy(asc(rawPacks.id)).all()
const dirty = (c: CaptureContext) => c.db.select().from(rawPackDirty).all()
const puts = () => s3.requests.filter((r) => r.method === 'PUT')

const job = (ref: PackKind, attempt = 1): Job => ({
  id: 1,
  type: 'raw-upload',
  ref,
  attempt,
  maxAttempts: 12,
  signal: new AbortController().signal,
})

async function capture(c: CaptureContext, id: string) {
  const done = submit(c, {
    userId: adminId(c.db),
    url: `https://fake.test/p/${id}`,
  })
  await c.queue.drain()
  return done
}

/** Capture a saved post again; with `vary`, nothing changes but its body. */
async function refresh(c: CaptureContext, collectionId: string) {
  submit(c, { userId: adminId(c.db), refreshId: collectionId })
  await c.queue.drain()
}

/** An hour on: maintenance queues the packs due, and they are written. */
async function flush(c: CaptureContext, clock: { now: number }) {
  clock.now += 61 * MINUTE
  const queued = queueRawPacks(c)
  await c.queue.drain()
  return queued
}

/** Another body for a capture, as if it had fetched one more page. */
function addBody(c: CaptureContext, captureId: string, body: Buffer) {
  const id = newId()
  const position = rows(c).filter((r) => r.captureId === captureId).length
  c.db
    .insert(sourceResponses)
    .values({
      id,
      captureId,
      position,
      contentType: 'application/octet-stream',
      sourceUrl: `https://api.test/extra/${position}`,
      sha256: sha(body),
      size: body.length,
    })
    .run()
  c.db.insert(sourceResponseBodies).values({ responseId: id, body }).run()
  return id
}

/**
 * Make a row's body an object of its own in the bucket, as stored before
 * packs.
 */
function makeLegacy(
  c: CaptureContext,
  row: { id: string; sha256: string; body: Buffer | null },
) {
  s3.seed(rawKey(row.sha256), compressBody(row.body!, row.sha256), {
    metadata: { sha256: row.sha256 },
  })
  c.db
    .delete(sourceResponseBodies)
    .where(eq(sourceResponseBodies.responseId, row.id))
    .run()
}

describe('the pack format', () => {
  test('entries are frames read alone, the index is in the pack', () => {
    const builder = new PackBuilder()
    const bodies = [bodyOf('1'), bodyOf('2'), Buffer.from('tiny')]
    const entries = bodies.map((body) =>
      builder.add(sha(body), compressBody(body, sha(body)), body.length),
    )
    const bytes = builder.finish()
    expect(packIndex(bytes)).toEqual(entries)
    expect(entries.map((e) => e.offset)).toEqual([
      0,
      entries[0]!.length,
      entries[0]!.length + entries[1]!.length,
    ])
    expect(builder.bytes).toBe(entries.at(-1)!.offset + entries.at(-1)!.length)
    expect(() => packIndex(Buffer.from('not a pack at all'))).toThrow(
      RawMismatchError,
    )
  })
})

describe('packs', () => {
  test('bodies wait an hour, then go to a pack: uploaded, read back, then cleared', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    const body = bodyOf('1')
    // Still here: a pack waits for more.
    expect(rows(c)[0]).toMatchObject({ body, packId: null })
    expect(queueRawPacks(c)).toBe(0)
    clock.now += 59 * MINUTE
    expect(queueRawPacks(c)).toBe(0)
    expect(await flush(c, clock)).toBe(1)

    const [row] = rows(c)
    const [pack] = packs(c)
    expect(pack).toMatchObject({
      kind: 'keep',
      state: 'live',
      entries: 1,
      entryBytes: row!.packLength,
    })
    expect(row).toMatchObject({
      sha256: sha(body),
      size: body.length,
      body: null,
      packId: pack!.id,
      packOffset: 0,
    })
    expect(pack!.key).toMatch(/^raw-packs\/[0-9a-f-]{36}\.pack$/)
    const object = s3.objects.get(pack!.key)!
    expect(object.body.length).toBe(pack!.size)
    expect(object.metadata).toEqual({ sha256: sha(object.body), entries: '1' })
    expect(packIndex(object.body)).toEqual([
      {
        sha256: sha(body),
        offset: 0,
        length: row!.packLength,
        size: body.length,
      },
    ])
    expect(row!.packLength).toBeLessThan(body.length / 3)
    // Written, then read back before the body was cleared.
    expect(s3.requests.map((r) => `${r.method} ${r.key}`)).toEqual([
      `PUT ${pack!.key}`,
      `HEAD ${pack!.key}`,
    ])
    // Read on demand, its range alone, checked against the hash.
    expect(await sourceBody(c.db, c.raw, row!)).toEqual(body)
    expect(s3.requests.at(-1)).toMatchObject({
      method: 'GET',
      range: `bytes=0-${row!.packLength! - 1}`,
    })
    await expect(sourceBody(c.db, undefined, row!)).rejects.toThrow(
      'RAW_R2_BUCKET is not set',
    )
  })

  test('without the raw bucket they stay in the database, as before', async () => {
    const { c, clock } = setup({ raw: false })
    await capture(c, '1')
    expect(await flush(c, clock)).toBe(0)
    const [row] = rows(c)
    expect(row).toMatchObject({ body: bodyOf('1'), packId: null })
    expect(await sourceBody(c.db, undefined, row!)).toEqual(bodyOf('1'))
    expect(s3.requests).toEqual([])
  })

  test('captures that changed nothing go to staging packs, apart from the kept ones', async () => {
    const { c, clock } = setup({ vary: true })
    const first = await capture(c, '1')
    await refresh(c, first.collectionId)
    await capture(c, '2')
    expect(await flush(c, clock)).toBe(2)
    const [keep, staging] = packs(c)
    expect(keep).toMatchObject({ kind: 'keep', entries: 2 })
    expect(staging).toMatchObject({ kind: 'staging', entries: 1 })
    const [one, again, two] = rows(c)
    expect([one!.packId, again!.packId, two!.packId]).toEqual([
      keep!.id,
      staging!.id,
      keep!.id,
    ])
    expect(await sourceBody(c.db, c.raw, again!)).toEqual(bodyOf('1-2'))
  })

  test('bodies waiting enough bytes make a pack without waiting an hour', async () => {
    const { c } = setup()
    await capture(c, '1')
    expect(queueRawPacks(c)).toBe(0)
    // About a full pack once compressed.
    c.db
      .update(sourceResponses)
      .set({ size: 4 * PACK_BYTES })
      .run()
    expect(queueRawPacks(c)).toBe(1)
  })

  test('a pack is full at PACK_BYTES: the rest go to the next one', async () => {
    const { c, clock } = setup()
    const done = await capture(c, '1')
    // Random bytes do not compress: three of them fill a pack and a bit.
    const big = Array.from({ length: 3 }, () => randomBytes(PACK_BYTES / 2.5))
    for (const body of big) addBody(c, done.id, body)
    expect(await flush(c, clock)).toBe(1)
    const written = packs(c)
    expect(written.map((p) => p.entries)).toEqual([3, 1])
    expect(written.every((p) => p.entryBytes <= PACK_BYTES)).toBe(true)
    expect(rows(c).every((row) => inPack(row))).toBe(true)
    expect(await sourceBody(c.db, c.raw, rows(c).at(-1)!)).toEqual(big[2])
  })

  test('a body some pack holds is not uploaded again: its rows point to the entry', async () => {
    const { c, clock } = setup({ same: ['1', '2'] })
    await capture(c, '1')
    await capture(c, '3')
    await flush(c, clock)
    expect(puts()).toHaveLength(1)
    await capture(c, '2')
    // The only body waiting is one a pack holds: recorded, nothing sent.
    s3.requests.length = 0
    await flush(c, clock)
    expect(s3.requests).toEqual([])
    expect(packs(c)).toHaveLength(1)
    const [one, three, two] = rows(c)
    expect(inPack(two)).toBe(true)
    expect(two).toMatchObject({
      packId: one!.packId,
      packOffset: one!.packOffset,
      packLength: one!.packLength,
    })
    expect(three!.packOffset).not.toBe(one!.packOffset)
    expect(await sourceBody(c.db, c.raw, two!)).toEqual(bodyOf('2', ['2']))
  })

  test('two captures of one body in one pack: one entry', async () => {
    const { c, clock } = setup({ same: ['1', '2'] })
    await capture(c, '1')
    await capture(c, '2')
    await flush(c, clock)
    expect(packs(c)).toMatchObject([{ entries: 1 }])
    const [one, two] = rows(c)
    expect(two!.packOffset).toBe(one!.packOffset)
  })

  test('a body stored on its own before packs: its rows move to the pack, the object goes a day later', async () => {
    const { c, clock } = setup({ same: ['1', '2'] })
    await capture(c, '1')
    const [old] = rows(c)
    makeLegacy(c, old!)
    const key = rawKey(old!.sha256)
    // Read as before.
    expect(await sourceBody(c.db, c.raw, old!)).toEqual(bodyOf('1', ['1']))
    await capture(c, '2')
    await flush(c, clock)
    const [first, second] = rows(c)
    expect(inPack(second)).toBe(true)
    expect(first).toMatchObject({
      body: null,
      packId: second!.packId,
      packOffset: second!.packOffset,
    })
    expect(c.db.select().from(rawGarbage).all()).toMatchObject([
      { key: old!.sha256 },
    ])
    expect(await collectRawGarbage(c)).toBe(0)
    clock.now += 25 * HOUR
    expect(await collectRawGarbage(c)).toBe(1)
    expect(s3.objects.has(key)).toBe(false)
    expect(await sourceBody(c.db, c.raw, first!)).toEqual(bodyOf('1', ['1']))
  })

  test('a failed upload is retried; the bodies stay until a pack is stored, the unfinished pack goes', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    clock.now += 61 * MINUTE
    s3.failNext = 5
    const failed = await runRawUpload(c, job('keep')).catch((error) => error)
    expect(failed).toBeInstanceOf(RetryError)
    expect(failed.afterMs).toBe(30_000)
    expect(rows(c)[0]).toMatchObject({ body: bodyOf('1'), packId: null })
    expect(packs(c)).toMatchObject([{ state: 'pending' }])
    await runRawUpload(c, job('keep', 2))
    expect(inPack(rows(c)[0])).toBe(true)
    const [pending, live] = packs(c)
    expect([pending!.state, live!.state]).toEqual(['pending', 'live'])
    // A pending pack seen under the lock never made it: its object goes.
    s3.seed(pending!.key, Buffer.from('half'))
    expect(await collectRawPacks(c)).toMatchObject({ deleted: 1 })
    expect(s3.objects.has(pending!.key)).toBe(false)
    expect(packs(c)).toEqual([live])
  })

  test('a pack that reads back wrong is not trusted', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    clock.now += 61 * MINUTE
    s3.overwrite = { etag: '0'.repeat(32) }
    await expect(runRawUpload(c, job('keep'))).rejects.toThrow(
      /reads back wrong: ETag/,
    )
    expect(rows(c)[0]).toMatchObject({ body: bodyOf('1'), packId: null })
  })

  test('a body that does not match its hash is never stored, and left alone; the others go', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    await capture(c, '2')
    const [bad] = rows(c)
    c.db
      .update(sourceResponses)
      .set({ sha256: 'a'.repeat(64) })
      .where(eq(sourceResponses.id, bad!.id))
      .run()
    await flush(c, clock)
    const [one, two] = rows(c)
    expect(one).toMatchObject({ body: bodyOf('1'), packId: null })
    expect(inPack(two)).toBe(true)
    expect(c.db.select().from(rawUploadFailures).all()).toMatchObject([
      {
        responseId: bad!.id,
        retryAt: null,
        error: expect.stringMatching(/hash/),
      },
    ])
    // Days later it is still not tried.
    clock.now += 10 * 24 * HOUR
    expect(queueRawPacks(c)).toBe(0)
  })

  test('a row deleted while its pack was uploading leaves its entry dead in the pack', async () => {
    const { c, clock } = setup()
    const done = await capture(c, '1')
    clock.now += 61 * MINUTE
    let open!: () => void
    s3.gate = new Promise((resolve) => (open = resolve))
    const uploading = runRawUpload(c, job('keep'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    c.db.transaction((tx) =>
      deleteSourceResponses(tx, [done.id], new Date(clock.now)),
    )
    open()
    await uploading
    expect(rows(c)).toEqual([])
    const [pack] = packs(c)
    expect(dirty(c)).toMatchObject([{ packId: pack!.id, removed: true }])
    clock.now += 61 * MINUTE
    expect(await collectRawPacks(c)).toMatchObject({ retired: 1 })
  })

  test('a job that gave up leaves its bodies out of packs for a wait that grows', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    clock.now += 61 * MINUTE
    failRawUpload(c, 'keep', new Error('bucket down'))
    expect(c.db.select().from(rawUploadFailures).get()).toMatchObject({
      failures: 1,
      retryAt: new Date(clock.now + HOUR),
      error: 'bucket down',
    })
    expect(queueRawPacks(c)).toBe(0)
    clock.now += HOUR + 1
    await c.queue.stop()
    expect(queueRawPacks(c)).toBe(1)
    // Queued already: not again.
    expect(queueRawPacks(c)).toBe(0)
    c.db.delete(jobs).run()
    failRawUpload(c, 'keep', new Error('bucket down'))
    expect(c.db.select().from(rawUploadFailures).get()).toMatchObject({
      failures: 2,
      retryAt: new Date(clock.now + 2 * HOUR),
    })
    clock.now += HOUR
    expect(queueRawPacks(c)).toBe(0)
    clock.now += HOUR + 1
    expect(queueRawPacks(c)).toBe(1)
    // Stored at last: the record goes.
    await runRawUpload(c, job('keep'))
    expect(inPack(rows(c)[0])).toBe(true)
    expect(c.db.select().from(rawUploadFailures).all()).toEqual([])
  })

  test("a pack job is background work: never its update's, at maintenance rank", async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    await c.queue.stop()
    clock.now += 61 * MINUTE
    const origin = { updateId: 'some-update', rank: RANK.watch }
    expect(withOrigin(origin, () => queueRawPacks(c))).toBe(1)
    expect(
      c.db
        .select({
          ref: jobs.ref,
          updateId: jobs.updateId,
          priority: jobs.priority,
        })
        .from(jobs)
        .where(eq(jobs.type, 'raw-upload'))
        .all(),
    ).toEqual([{ ref: 'keep', updateId: null, priority: RANK.maintenance }])
  })
})

describe('deleting', () => {
  test('deleting raw responses takes the bodies still here with them', async () => {
    const { c, clock } = setup({ raw: false })
    const done = await capture(c, '1')
    c.db.transaction((tx) =>
      deleteSourceResponses(tx, [done.id], new Date(clock.now)),
    )
    expect(rows(c)).toEqual([])
    expect(c.db.select().from(sourceResponseBodies).all()).toEqual([])
    // Never in the bucket: nothing to collect.
    expect(c.db.select().from(rawGarbage).all()).toEqual([])
    expect(dirty(c)).toEqual([])
  })

  test("a removed collection's bodies: its pack is rewritten without them within the hour, the old one deleted a day later", async () => {
    const { c, clock } = setup()
    const one = await capture(c, '1')
    await capture(c, '2')
    await capture(c, '3')
    await flush(c, clock)
    const [old] = packs(c)
    expect(old).toMatchObject({ entries: 3 })

    deleteCollection(c.db, one.collectionId)
    expect(await collectCollections(c)).toBe(1)
    expect(dirty(c)).toMatchObject([{ packId: old!.id, removed: true }])
    // Losses of the hour make one rewrite.
    expect(await collectRawPacks(c)).toEqual({
      retired: 0,
      written: 0,
      deleted: 0,
    })
    clock.now += 61 * MINUTE
    s3.requests.length = 0
    expect(await collectRawPacks(c)).toEqual({
      retired: 1,
      written: 1,
      deleted: 0,
    })
    const [retired, fresh] = packs(c)
    expect(retired).toMatchObject({ id: old!.id, state: 'retired' })
    expect(fresh).toMatchObject({ kind: 'keep', state: 'live', entries: 2 })
    expect(s3.requests.map((r) => `${r.method} ${r.key}`)).toEqual([
      `GET ${old!.key}`,
      `PUT ${fresh!.key}`,
      `HEAD ${fresh!.key}`,
    ])
    // The new pack holds no trace of the removed body.
    expect(
      packIndex(s3.objects.get(fresh!.key)!.body).map((e) => e.sha256),
    ).toEqual([sha(bodyOf('2')), sha(bodyOf('3'))])
    for (const [i, row] of rows(c).entries()) {
      expect(row.packId).toBe(fresh!.id)
      expect(await sourceBody(c.db, c.raw, row)).toEqual(bodyOf(String(i + 2)))
    }
    expect(dirty(c)).toEqual([])
    // Kept a day, for a database restored to a moment before.
    clock.now += 23 * HOUR
    expect(await collectRawPacks(c)).toMatchObject({ deleted: 0 })
    expect(s3.objects.has(old!.key)).toBe(true)
    clock.now += 2 * HOUR
    expect(await collectRawPacks(c)).toMatchObject({ deleted: 1 })
    expect(s3.objects.has(old!.key)).toBe(false)
    expect(packs(c)).toEqual([fresh])
  })

  test('pruned bodies: a pack is rewritten once half of it is dead, and one all dead goes whole', async () => {
    const { c, clock } = setup()
    const captured: { id: string; collectionId: string }[] = []
    for (const id of ['1', '2', '3', '4']) captured.push(await capture(c, id))
    await flush(c, clock)
    const [old] = packs(c)
    const prune = (i: number) =>
      c.db.transaction((tx) =>
        deleteSourceResponses(tx, [captured[i]!.id], new Date(clock.now), {
          pruned: true,
        }),
      )
    prune(0)
    expect(dirty(c)).toMatchObject([{ packId: old!.id, removed: false }])
    clock.now += 61 * MINUTE
    // A quarter dead: left as it is until it loses more.
    expect(await collectRawPacks(c)).toEqual({
      retired: 0,
      written: 0,
      deleted: 0,
    })
    expect(dirty(c)).toEqual([])
    prune(1)
    clock.now += 61 * MINUTE
    expect(await collectRawPacks(c)).toEqual({
      retired: 1,
      written: 1,
      deleted: 0,
    })
    const fresh = packs(c).at(-1)!
    expect(fresh).toMatchObject({ entries: 2, state: 'live' })

    prune(2)
    prune(3)
    clock.now += 61 * MINUTE
    s3.requests.length = 0
    // All dead: retired without a request, deleted a day later.
    expect(await collectRawPacks(c)).toEqual({
      retired: 1,
      written: 0,
      deleted: 0,
    })
    expect(s3.requests).toEqual([])
    clock.now += 25 * HOUR
    expect(await collectRawPacks(c)).toEqual({
      retired: 0,
      written: 0,
      deleted: 2,
    })
    expect(packs(c)).toEqual([])
    expect([...s3.objects.keys()]).toEqual([])
  })

  test('maintenance prunes superseded captures as pruned, a removal is a removal', async () => {
    const { c, clock } = setup({ vary: true })
    const first = await capture(c, '1')
    await refresh(c, first.collectionId)
    await refresh(c, first.collectionId)
    await flush(c, clock)
    const staging = packs(c).find((p) => p.kind === 'staging')!
    expect(staging.entries).toBe(2)
    clock.now += 73 * HOUR
    expect(await pruneSourceResponses(c)).toBe(1)
    expect(dirty(c)).toMatchObject([{ packId: staging.id, removed: false }])
    deleteCollection(c.db, first.collectionId)
    expect(await collectCollections(c)).toBe(1)
    expect(dirty(c).map((d) => d.removed)).toEqual([true, true])
  })

  test('a rewrite that fails is tried again an hour later', async () => {
    const { c, clock } = setup()
    const one = await capture(c, '1')
    await capture(c, '2')
    await flush(c, clock)
    const [old] = packs(c)
    deleteCollection(c.db, one.collectionId)
    await collectCollections(c)
    clock.now += 61 * MINUTE
    s3.failKeys.add(old!.key)
    expect(await collectRawPacks(c)).toEqual({
      retired: 0,
      written: 0,
      deleted: 0,
    })
    expect(dirty(c)).toMatchObject([{ since: new Date(clock.now) }])
    s3.failKeys.delete(old!.key)
    expect(await collectRawPacks(c)).toMatchObject({ written: 0 })
    clock.now += 61 * MINUTE
    expect(await collectRawPacks(c)).toMatchObject({ retired: 1, written: 1 })
  })

  test('a pack whose bytes do not match is not copied; the others are rewritten', async () => {
    const { c, clock } = setup()
    const one = await capture(c, '1')
    await capture(c, '2')
    await flush(c, clock)
    const three = await capture(c, '3')
    await capture(c, '4')
    await flush(c, clock)
    const [bad, good] = packs(c)
    const object = s3.objects.get(bad!.key)!
    object.body = Buffer.from(object.body)
    // In the entry that is still live, the one copied.
    object.body[rows(c)[1]!.packOffset! + 20]! ^= 0xff
    deleteCollection(c.db, one.collectionId)
    deleteCollection(c.db, three.collectionId)
    await collectCollections(c)
    clock.now += 61 * MINUTE
    expect(await collectRawPacks(c)).toEqual({
      retired: 1,
      written: 1,
      deleted: 0,
    })
    expect(packs(c)).toMatchObject([
      { id: bad!.id, state: 'live' },
      { id: good!.id, state: 'retired' },
      { entries: 1, state: 'live' },
    ])
    expect(dirty(c)).toMatchObject([
      { packId: bad!.id, since: new Date(clock.now) },
    ])
  })
})

describe('bodies stored on their own before packs', () => {
  async function legacy(ids: string[], same: string[] = []) {
    const { c, clock } = setup({ same })
    const captured: { id: string; collectionId: string }[] = []
    for (const id of ids) captured.push(await capture(c, id))
    for (const row of rows(c)) makeLegacy(c, row)
    return { c, clock, captured }
  }

  test('an object stays while a row uses it, and goes a day after the last', async () => {
    const { c, clock, captured } = await legacy(['1', '2'], ['1', '2'])
    const key = rawKey(sha(bodyOf('1', ['1'])))
    expect(
      rows(c).every((row) => row.body === null && row.packId === null),
    ).toBe(true)

    deleteCollection(c.db, captured[0]!.collectionId)
    expect(await collectCollections(c)).toBe(1)
    expect(c.db.select().from(rawGarbage).all()).toHaveLength(1)
    // No pack involved.
    expect(dirty(c)).toEqual([])
    expect(await collectRawGarbage(c)).toBe(0)
    clock.now += 25 * HOUR
    expect(await collectRawGarbage(c)).toBe(0)
    expect(s3.objects.has(key)).toBe(true)
    expect(c.db.select().from(rawGarbage).all()).toEqual([])

    deleteCollection(c.db, captured[1]!.collectionId)
    expect(await collectCollections(c)).toBe(1)
    clock.now += 25 * HOUR
    expect(await collectRawGarbage(c)).toBe(1)
    expect(s3.objects.size).toBe(0)
  })

  test('a deletion that fails is tried again later', async () => {
    const { c, clock, captured } = await legacy(['1'])
    const key = rawKey(sha(bodyOf('1')))
    c.db.transaction((tx) =>
      deleteSourceResponses(tx, [captured[0]!.id], new Date(clock.now)),
    )
    clock.now += 25 * HOUR
    s3.failKeys.add(key)
    await expect(collectRawGarbage(c)).rejects.toThrow('raw garbage')
    expect(c.db.select().from(rawGarbage).get()).toMatchObject({
      attempts: 1,
      retryAt: new Date(clock.now + 60_000),
    })
    s3.failKeys.delete(key)
    expect(await collectRawGarbage(c)).toBe(0)
    clock.now += 61_000
    expect(await collectRawGarbage(c)).toBe(1)
    expect(s3.objects.size).toBe(0)
  })
})

describe('raw-get', () => {
  const output = () => {
    const printed: string[] = []
    const written: Buffer[] = []
    return {
      printed,
      written,
      out: {
        print: (line: string) => printed.push(line),
        error: (line: string) => printed.push(`error: ${line}`),
        write: (bytes: Buffer) => written.push(bytes),
      },
    }
  }

  test('lists a capture and writes a body from wherever it is', async () => {
    const { c, clock } = setup()
    const done = await capture(c, '1')
    addBody(c, done.id, Buffer.from('second page'))
    const legacyBody = Buffer.from('stored on its own')
    const legacyId = addBody(c, done.id, legacyBody)
    await flush(c, clock)
    // One body still here, and one as stored before packs.
    addBody(c, done.id, Buffer.from('third page'))
    c.db
      .update(sourceResponses)
      .set({ packId: null, packOffset: null, packLength: null })
      .where(eq(sourceResponses.id, legacyId))
      .run()
    makeLegacy(c, { id: legacyId, sha256: sha(legacyBody), body: legacyBody })
    const [row] = rows(c)
    const { printed, written, out } = output()
    expect(await rawGetCommand(c.db, c.raw, done.id, undefined, out)).toBe(0)
    expect(printed).toEqual([
      `0\tpack\t${row!.size}\tapplication/json\t${row!.sourceUrl}`,
      `1\tpack\t11\tapplication/octet-stream\thttps://api.test/extra/1`,
      `2\tbucket\t${legacyBody.length}\tapplication/octet-stream\thttps://api.test/extra/2`,
      `3\tdatabase\t10\tapplication/octet-stream\thttps://api.test/extra/3`,
    ])
    for (const position of [0, 1, 2, 3])
      expect(await rawGetCommand(c.db, c.raw, done.id, position, out)).toBe(0)
    expect(written).toEqual([
      bodyOf('1'),
      Buffer.from('second page'),
      legacyBody,
      Buffer.from('third page'),
    ])
    printed.length = 0
    await rawGetCommand(c.db, c.raw, done.id, undefined, out, { json: true })
    expect(
      JSON.parse(printed[0]!).map((r: { location: string }) => r.location),
    ).toEqual(['pack', 'pack', 'bucket', 'database'])
  })

  test('writes a body still in the database without a bucket', async () => {
    const { c } = setup({ raw: false })
    const done = await capture(c, '1')
    const { printed, written, out } = output()
    expect(await rawGetCommand(c.db, undefined, done.id, undefined, out)).toBe(
      0,
    )
    expect(printed[0]).toMatch(/^0\tdatabase\t/)
    expect(await rawGetCommand(c.db, undefined, done.id, 0, out)).toBe(0)
    expect(written).toEqual([bodyOf('1')])
  })
})

describe('raw-packs reconcile', () => {
  test('lists packs the database does not know and deletes them a day old; reports packs it uses that are gone', async () => {
    const { c, clock } = setup()
    await capture(c, '1')
    await capture(c, '2')
    await flush(c, clock)
    const [pack] = packs(c)
    // As after restoring a copy of the database from before these: one
    // stored a while ago, one just now.
    const unknownOld = `raw-packs/${newId()}.pack`
    s3.seed(unknownOld, Buffer.from('old'), {
      lastModified: new Date(clock.now - 2 * 24 * HOUR),
    })
    const unknownNew = `raw-packs/${newId()}.pack`
    s3.seed(unknownNew, Buffer.from('new'), {
      lastModified: new Date(clock.now - HOUR),
    })
    s3.pageSize = 2
    const printed: string[] = []
    const errors: string[] = []
    const out = {
      print: (line: string) => printed.push(line),
      error: (line: string) => errors.push(line),
    }
    expect(await reconcileRawPacks(c.db, c.raw!, out, { now: clock.now })).toBe(
      0,
    )
    expect(printed.toSorted()).toEqual(
      [
        expect.stringMatching(`^unknown\t${unknownOld}\t3\t`),
        expect.stringMatching(`^unknown\t${unknownNew}\t3\t`),
      ].toSorted(),
    )
    expect(s3.objects.size).toBe(3)
    expect(errors).toEqual(['3 packs in the bucket, 2 unknown, 0 missing'])

    printed.length = 0
    errors.length = 0
    expect(
      await reconcileRawPacks(c.db, c.raw!, out, {
        now: clock.now,
        delete: true,
      }),
    ).toBe(0)
    expect(s3.objects.has(unknownOld)).toBe(false)
    expect(s3.objects.has(unknownNew)).toBe(true)
    expect(errors).toEqual([
      '3 packs in the bucket, 2 unknown (1 deleted), 0 missing',
    ])

    s3.objects.delete(pack!.key)
    printed.length = 0
    expect(await reconcileRawPacks(c.db, c.raw!, out, { now: clock.now })).toBe(
      1,
    )
    expect(printed).toContain(`missing\t${pack!.key}\t2 rows`)
  })
})

describe('rate limits', () => {
  test('Retry-After is honoured, in seconds or as a date', () => {
    const now = Date.UTC(2026, 10, 26)
    expect(retryAfterMs('3', now)).toBe(3000)
    expect(retryAfterMs(new Date(now + 5000).toUTCString(), now)).toBe(5000)
    expect(retryAfterMs(null, now)).toBeUndefined()
    expect(retryAfterMs('soon', now)).toBeUndefined()
    expect(backoffMs(4, 500, 3000)).toBe(3000)
  })

  test('without it, waits grow exponentially with jitter', () => {
    expect(backoffMs(1, 500, undefined, () => 0)).toBe(250)
    expect(backoffMs(1, 500, undefined, () => 1)).toBe(750)
    expect(backoffMs(3, 500, undefined, () => 0.5)).toBe(2000)
  })

  test('jobs pause while the bucket rate-limits, without using attempts', async () => {
    const { c, clock } = setup({ raw: false })
    await capture(c, '1')
    const warnings: unknown[] = []
    c.logger = {
      ...c.logger,
      warn: (...args: unknown[]) => warnings.push(args),
    } as never
    c.raw = s3.rawStore({ pauseMs: 60_000, now: () => clock.now })
    clock.now += 61 * MINUTE
    s3.rateLimitNext = 5
    const first = await runRawUpload(c, job('keep')).catch((e) => e)
    expect(first).toBeInstanceOf(SnoozeError)
    expect(first.afterMs).toBe(60_000)
    expect(warnings).toHaveLength(1)
    // Meanwhile the job waits too, asking nothing, and so does collecting.
    const asked = s3.requests.length
    const second = await runRawUpload(c, job('keep')).catch((e) => e)
    expect(second).toBeInstanceOf(SnoozeError)
    expect(await collectRawPacks(c)).toMatchObject({ deleted: 0 })
    expect(s3.requests.length).toBe(asked)
    expect(rows(c)[0]).toMatchObject({ body: bodyOf('1') })
    // A Retry-After too long to wait out in the request sets the pause.
    clock.now += 61_000
    s3.rateLimitNext = 1
    s3.retryAfter = '120'
    const third = await runRawUpload(c, job('keep')).catch((e) => e)
    expect(third).toBeInstanceOf(SnoozeError)
    expect(third.afterMs).toBe(120_000)
    clock.now += 121_000
    await runRawUpload(c, job('keep'))
    expect(inPack(rows(c)[0])).toBe(true)
  })
})
