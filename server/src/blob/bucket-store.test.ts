import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { FAKE_PUBLIC, FakeS3 } from '#testing/fake-s3.ts'
import { recordingLogger } from '#testing/logs.ts'
import { SPILL_BYTES, type BucketBlobStore } from './bucket-store.ts'
import { mediaRoutes } from './route.ts'
import { MediaSigner } from './signer.ts'
import { DiskLowError, TooLargeError } from './staging.ts'
import { IMMUTABLE, objectPath } from './store.ts'

const BODY = Buffer.from('a media file, as bytes')
const KEY = createHash('sha256').update(BODY).digest('hex')

let s3: FakeS3
let store: BucketBlobStore
let dir: string
const signer = new MediaSigner({ secret: new TextEncoder().encode('test') })
const logger = pino({ level: 'silent' })

beforeEach(async () => {
  s3 = await new FakeS3().start()
  dir = mkdtempSync(path.join(tmpdir(), 'bucket-store-'))
  store = s3.store({ dir: path.join(dir, 'media'), signer, logger })
})
afterEach(() => s3.stop())

async function putLocal(body = BODY, key = KEY) {
  const file = path.join(dir, `staged-${key}`)
  writeFileSync(file, body)
  await store.local.putFile(key, file)
}

describe('bucket store', () => {
  test('uploads with the type and an immutable cache policy, checked by MD5 and hash', async () => {
    await putLocal()
    await store.upload(KEY, 'image/jpeg')
    const object = s3.objects.get(objectPath(KEY))!
    expect(object.body.equals(BODY)).toBe(true)
    expect(object.contentType).toBe('image/jpeg')
    expect(object.cacheControl).toBe(IMMUTABLE)
    expect(IMMUTABLE).toBe('public, max-age=31536000, immutable')
    const put = s3.requests.find((r) => r.method === 'PUT')!
    expect(put.key).toBe(`${KEY.slice(0, 2)}/${KEY.slice(2, 4)}/${KEY}`)
    expect(put.headers['content-md5']).toBe(
      createHash('md5').update(BODY).digest('base64'),
    )
    expect(put.headers['x-amz-content-sha256']).toBe(KEY)
    // No storage class: the bucket's default (Standard).
    expect(put.headers['x-amz-storage-class']).toBeUndefined()
    // Read back after the upload.
    expect(s3.requests.at(-1)!.method).toBe('HEAD')
    // The local file stays.
    expect(await store.local.stat(KEY)).toBe(BODY.length)
  })

  test('an upload of a corrupt local file is refused', async () => {
    await putLocal(Buffer.from('other bytes'), KEY)
    await expect(store.upload(KEY, 'image/jpeg')).rejects.toThrow(
      'does not match its hash',
    )
    expect(s3.objects.size).toBe(0)
  })

  test('the public URL only for confirmed uploads, and never for downloads', () => {
    expect(store.url(KEY, { contentType: 'video/mp4', remote: true })).toBe(
      `${FAKE_PUBLIC}/${objectPath(KEY)}`,
    )
    expect(store.url(KEY, { contentType: 'video/mp4' })).toMatch(
      new RegExp(String.raw`^/media/${KEY}\?`),
    )
    expect(
      store.url(KEY, {
        contentType: 'video/mp4',
        filename: 'a.mp4',
        remote: true,
      }),
    ).toMatch(new RegExp(String.raw`^/media/${KEY}\?.*n=a.mp4`))
  })

  test('reads the local file first, then the bucket, ranges included', async () => {
    s3.seed(objectPath(KEY), BODY)
    expect(await store.stat(KEY)).toBe(BODY.length)
    expect(await text(await store.read(KEY, { start: 2, end: 6 }))).toBe(
      'media',
    )
    expect(s3.requests.find((r) => r.method === 'GET')!.range).toBe('bytes=2-6')
    await putLocal()
    s3.requests.length = 0
    expect(await text(await store.read(KEY))).toBe(BODY.toString())
    expect(s3.requests).toEqual([])
    await expect(store.read('0'.repeat(64))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('deleting purges the public URL, then removes the object', async () => {
    await putLocal()
    s3.seed(objectPath(KEY), BODY)
    await store.delete(KEY)
    expect(await store.local.stat(KEY)).toBeUndefined()
    expect(s3.objects.size).toBe(0)
    expect(s3.purged).toEqual([`${FAKE_PUBLIC}/${objectPath(KEY)}`])
    // Not in the bucket: nothing to purge.
    await store.delete(KEY)
    expect(s3.purged).toHaveLength(1)
  })

  test('a failed purge keeps the object for the next attempt', async () => {
    s3.seed(objectPath(KEY), BODY)
    s3.failPurge = true
    await expect(store.delete(KEY)).rejects.toThrow('cache purge failed: 500')
    expect(s3.objects.size).toBe(1)
    s3.failPurge = false
    await store.delete(KEY)
    expect(s3.objects.size).toBe(0)
    expect(s3.purged).toHaveLength(1)
  })

  test('without the zone, the purge is logged and skipped', async () => {
    const logs = recordingLogger()
    const unpurged = s3.store(
      { dir: path.join(dir, 'media'), signer, logger: logs.logger },
      { zone: false },
    )
    s3.seed(objectPath(KEY), BODY)
    await unpurged.delete(KEY)
    expect(s3.objects.size).toBe(0)
    expect(s3.purged).toEqual([])
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        msg: 'cache purge skipped: no CF_ZONE_ID configured',
        url: `${FAKE_PUBLIC}/${objectPath(KEY)}`,
      }),
    )
  })

  test('S3 server errors are retried', async () => {
    await putLocal()
    s3.failNext = 2
    await store.upload(KEY, 'image/jpeg')
    expect(s3.objects.size).toBe(1)
  })

  test('the media route streams a download from the bucket', async () => {
    s3.seed(objectPath(KEY), BODY, { contentType: 'video/mp4' })
    const app = mediaRoutes(store, signer, { sharedCache: true })
    const response = await app.request(
      store.url(KEY, {
        contentType: 'video/mp4',
        filename: 'clip.mp4',
        remote: true,
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toContain(
      'attachment; filename="clip.mp4"',
    )
    expect(response.headers.get('cache-control')).toMatch(/^private/)
    expect(await response.text()).toBe(BODY.toString())
    expect(s3.requests.map((r) => r.method)).toEqual(['HEAD', 'GET'])
    const ranged = await app.request(
      store.url(KEY, { contentType: 'video/mp4', filename: 'clip.mp4' }),
      { headers: { Range: 'bytes=0-0' } },
    )
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('a')
  })

  test('images, thumbnails included, may be kept by the CDN; video may not', async () => {
    await putLocal()
    const app = mediaRoutes(store, signer, { sharedCache: true })
    const image = await app.request(
      store.url(KEY, { contentType: 'image/webp' }),
    )
    expect(image.headers.get('cache-control')).toBe(IMMUTABLE)
    const video = await app.request(
      store.url(KEY, { contentType: 'video/mp4' }),
    )
    expect(video.headers.get('cache-control')).toMatch(
      /^private, max-age=\d+, immutable$/,
    )
    const local = await mediaRoutes(store, signer).request(
      store.url(KEY, { contentType: 'image/webp' }),
    )
    expect(local.headers.get('cache-control')).toMatch(/^private/)
  })

  test('the local file can go once the bucket has it', async () => {
    await putLocal()
    await store.upload(KEY, 'image/jpeg')
    await store.deleteLocal(KEY)
    expect(await store.local.stat(KEY)).toBeUndefined()
    expect(s3.objects.has(objectPath(KEY))).toBe(true)
    expect(await text(await store.read(KEY))).toBe(BODY.toString())
  })
})

describe('receiving into the bucket', () => {
  async function* chunks(...parts: Buffer[]) {
    for (const part of parts) yield part
  }

  test('holds a small file in memory until kept, then puts it once; the same bytes again write nothing', async () => {
    const incoming = await store.receive(
      chunks(BODY.subarray(0, 5), BODY.subarray(5)),
    )
    expect(incoming).toMatchObject({ hash: KEY, size: BODY.length })
    expect(incoming.head.equals(BODY)).toBe(true)
    expect(s3.requests).toEqual([])
    expect(await incoming.keep('image/jpeg')).toEqual({ remote: true })
    expect(s3.objects.get(objectPath(KEY))!.body.equals(BODY)).toBe(true)
    await incoming.discard()

    s3.requests.length = 0
    const again = await store.receive(chunks(BODY))
    await again.keep('image/jpeg')
    expect(s3.requests.map((r) => r.method)).toEqual(['HEAD', 'HEAD'])
  })

  const staged = () => {
    const tmp = path.join(dir, 'tmp')
    return existsSync(tmp) ? readdirSync(tmp) : []
  }
  const big = Buffer.alloc(SPILL_BYTES * 2 + 1234, 7)
  const bigKey = createHash('sha256').update(big).digest('hex')
  async function* slices(body: Buffer, size = 1 << 20) {
    for (let at = 0; at < body.length; at += size)
      yield body.subarray(at, at + size)
  }

  test('a large file is staged on disk and put once to its hash key: 1 Class A, no copy', async () => {
    const incoming = await store.receive(slices(big))
    expect(incoming).toMatchObject({ hash: bigKey, size: big.length })
    expect(incoming.head.length).toBeGreaterThan(0)
    expect(staged()).toHaveLength(1)
    // Nothing is sent while it downloads.
    expect(s3.requests).toEqual([])
    expect(await incoming.keep('video/mp4')).toEqual({ remote: true })
    const writes = s3.requests.filter((r) => r.method !== 'HEAD')
    expect(writes.map((r) => `${r.method} ${r.key}`)).toEqual([
      `PUT ${objectPath(bigKey)}`,
    ])
    expect(writes[0]!.headers['content-md5']).toBe(
      createHash('md5').update(big).digest('base64'),
    )
    expect(writes[0]!.headers['x-amz-content-sha256']).toBe(bigKey)
    const object = s3.objects.get(objectPath(bigKey))!
    expect(object.body.equals(big)).toBe(true)
    expect([object.contentType, object.cacheControl]).toEqual([
      'video/mp4',
      IMMUTABLE,
    ])
    // The file goes as soon as the upload is confirmed.
    expect(staged()).toEqual([])
    await incoming.discard()
  })

  test('a rejected put is sent again from the file, not downloaded again', async () => {
    let downloads = 0
    const incoming = await store.receive(
      (async function* () {
        downloads++
        yield* slices(big)
      })(),
    )
    s3.failNext = 3
    await incoming.keep('video/mp4')
    expect(downloads).toBe(1)
    // The refusals were used up by requests sent again, the PUT among them.
    expect(s3.failNext).toBe(0)
    expect(s3.objects.get(objectPath(bigKey))!.body.equals(big)).toBe(true)
  })

  test('the same large file again writes nothing and the file goes', async () => {
    await (await store.receive(slices(big))).keep('video/mp4')
    s3.requests.length = 0
    const again = await store.receive(slices(big))
    await again.keep('video/mp4')
    expect(s3.requests.map((r) => r.method)).toEqual(['HEAD', 'HEAD'])
    await again.discard()
    expect(staged()).toEqual([])
  })

  test('a file that is not kept, or whose put fails for good, leaves no file', async () => {
    await (await store.receive(slices(big))).discard()
    expect(staged()).toEqual([])
    const incoming = await store.receive(slices(big))
    s3.failNext = 99
    await expect(incoming.keep('video/mp4')).rejects.toThrow(/failed: 500/)
    await incoming.discard()
    expect(staged()).toEqual([])
    expect(s3.objects.size).toBe(0)
  })

  test('past the limit or on a broken download nothing is left behind', async () => {
    await expect(
      store.receive(slices(big), { maxBytes: SPILL_BYTES + 5 }),
    ).rejects.toBeInstanceOf(TooLargeError)
    expect(staged()).toEqual([])
    await expect(
      store.receive(
        (async function* () {
          yield* slices(big.subarray(0, SPILL_BYTES + 10))
          throw new Error('connection reset')
        })(),
      ),
    ).rejects.toThrow('connection reset')
    expect(staged()).toEqual([])
    expect(s3.requests).toEqual([])
  })

  test('with too little disk left the download is refused and cleaned up', async () => {
    const full = s3.store(
      { dir: path.join(dir, 'media'), signer, logger },
      { reservedBytes: Number.MAX_SAFE_INTEGER },
    )
    await expect(full.receive(slices(big))).rejects.toBeInstanceOf(DiskLowError)
    expect(staged()).toEqual([])
  })
})

describe('a file above the single-request limit', () => {
  test('goes up in parts straight to its hash key, each read from the file', async () => {
    const small = s3.store(
      { dir: path.join(dir, 'media'), signer, logger },
      { singlePutMax: 10 * 2 ** 20, partBytes: 6 * 2 ** 20 },
    )
    const body = Buffer.alloc(13 * 2 ** 20 + 17, 9)
    const key = createHash('sha256').update(body).digest('hex')
    const incoming = await small.receive(
      (async function* () {
        for (let at = 0; at < body.length; at += 2 ** 20)
          yield body.subarray(at, at + 2 ** 20)
      })(),
    )
    await incoming.keep('video/mp4')
    const methods = s3.requests
      .filter((r) => r.method !== 'HEAD')
      .map((r) => r.method)
    // Start, three parts (6 + 6 + 1 MiB), complete.
    expect(methods).toEqual(['POST', 'PUT', 'PUT', 'PUT', 'POST'])
    expect(s3.requests.every((r) => !r.key.startsWith('incoming/'))).toBe(true)
    const object = s3.objects.get(objectPath(key))!
    expect(object.body.equals(body)).toBe(true)
    expect(object).toMatchObject({
      contentType: 'video/mp4',
      cacheControl: IMMUTABLE,
      metadata: { sha256: key },
    })
    expect(s3.uploads.size).toBe(0)
    expect(existsSync(path.join(dir, 'tmp'))).toBe(true)
    expect(readdirSync(path.join(dir, 'tmp'))).toEqual([])
  })
})
