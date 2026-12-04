import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { resolveOptions } from './options.ts'
import { submit } from './submit.ts'
import type { FetchRequest, RelatedTarget } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const target = (url: string, extra: Partial<RelatedTarget> = {}) => ({
  url,
  refreshAfterSeconds: 60,
  updatedAt: '',
  publishedAt: '',
  mediaTypes: [] as string[],
  postType: '',
  prefetch: Buffer.alloc(0),
  listedAt: '',
  pinned: false,
  ...extra,
})

/**
 * Posts 1, 2 and 3 are one author's thread: each lists the others as its
 * thread (`postType: 'thread'`, as Threads does), its author, and post 9,
 * which it quotes.
 */
function setup() {
  const fetched: string[] = []
  const thread = ['1', '2', '3']
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req: FetchRequest) => {
          fetched.push(req.url.replace('https://fake.test/', ''))
          if (req.kind === 'profile') return { text: 'account' }
          const id = req.externalId
          if (!thread.includes(id)) return { text: `post ${id}` }
          const graph = postGraph(id, { text: `post ${id}` })
          const relatedTargets = [
            target('https://fake.test/u/a'),
            target('https://fake.test/p/9'),
          ]
          for (const other of thread.filter((n) => n !== id)) {
            graph.entities.push({
              key: `thread_${other}`,
              type: 'fake.post',
              externalId: other,
              dataJson: Buffer.from('{"text":""}'),
              resourceIndices: [],
              contextOnly: true,
            })
            graph.relations.push({
              source: 'post',
              target: `thread_${other}`,
              type: 'thread',
            })
            relatedTargets.push(
              target(`https://fake.test/p/${other}`, { postType: 'thread' }),
            )
          }
          return { text: `post ${id}`, graph, relatedTargets }
        },
      }),
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  return { c: ctx, fetched }
}

describe('an author’s own thread', () => {
  test('is captured with the post, each post once', async () => {
    const { c, fetched } = setup()
    submit(c, { userId: adminId(c.db), url: 'https://fake.test/p/2' })
    await c.queue.drain()
    const posts = fetched.filter((url) => url.startsWith('p/'))
    expect(posts.toSorted()).toEqual(['p/1', 'p/2', 'p/3', 'p/9'])
  })

  test('is captured even without 「采集引用、转发的原帖」, unlike the quote', async () => {
    const { c, fetched } = setup()
    submit(c, {
      userId: adminId(c.db),
      url: 'https://fake.test/p/2',
      options: resolveOptions({ capture_references: false }),
    })
    await c.queue.drain()
    // The author is captured either way; the option concerns quoted posts.
    expect(fetched.toSorted()).toEqual(['p/1', 'p/2', 'p/3', 'u/a'])
  })
})
