import { Buffer } from 'node:buffer'
import { afterEach, expect, test } from 'vitest'
import { listCounts, listHistory } from '#library/read.ts'
import { Visibility } from '#platforms/protocol.ts'
import { createXPlatform } from '#platforms/x/index.ts'
import { normalizeProfile } from '#platforms/x/profile.ts'
import { publicPost } from '#platforms/x/provider.ts'
import { CaptureStrategy } from '#platforms/x/strategy.ts'
import { testContext } from '#testing/context.ts'
import { capture } from '#testing/library.ts'
import { captureHandlers } from './handlers.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

test('an X post’s views alone make no history point, but stay in the trends', async () => {
  const id = '900000000000000401'
  const counts = { likes: 3, views: 100 }
  const author = {
    type: 'profile',
    id: '900000000000000402',
    screen_name: 'tide_notes',
    name: 'Tide Notes',
    protected: false,
  }
  const strategy = new CaptureStrategy(
    async () =>
      publicPost(
        {
          type: 'status',
          id,
          text: 'Tide table',
          media: { all: [] },
          author,
          ...counts,
        },
        id,
        {
          body: Buffer.from('{}'),
          contentType: 'application/json',
          sourceUrl: `https://api.fxtwitter.com/2/status/${id}`,
          visibility: Visibility.VISIBILITY_PUBLIC,
        },
      ),
    // The author's profile, so nothing asks the network.
    async () => normalizeProfile(author, author.id, 'fxtwitter'),
  )
  const made = testContext({
    platforms: [createXPlatform(strategy)],
    handlers: captureHandlers,
  })
  ctx = made
  made.queue.start()

  const first = await capture(made, `https://x.com/i/status/${id}`)
  const refresh = () => capture(made, { refreshId: first.collectionId })
  const points = () =>
    listHistory(made, first.collectionId).items.map((p) => p.capture_id)

  counts.views = 250
  const seen = await refresh()
  expect(seen.revisionId).toBe(first.revisionId)
  expect(points()).toEqual([first.id])

  counts.likes = 4
  counts.views = 300
  const liked = await refresh()
  expect(points()).toEqual([liked.id, first.id])
  expect(
    listCounts(made, first.collectionId).points.map((p) => p.counts['/views']),
  ).toEqual([100, 250, 300])
})
