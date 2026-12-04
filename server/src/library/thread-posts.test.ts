import { afterEach, describe, expect, test } from 'vitest'
import { capture, entity, graph, libraryContext } from '#testing/library.ts'
import { getCollection } from './read.ts'
import type { CaptureContext } from '#capture/context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const post = (id: string) => `https://fake.test/p/${id}`

/** Posts 1, 2 and 3 are one author's thread; each names the others. */
function setup() {
  const thread = ['1', '2', '3']
  const made = libraryContext((req) => {
    const id = req.externalId
    const others = thread.filter((n) => n !== id)
    return {
      text: `text of ${id}`,
      summary: `summary of ${id}`,
      graph: graph(
        [
          entity('root', 'fake.post', id),
          entity('author', 'fake.profile', 'a', { name: 'Author' }),
          ...others.map((n) => entity(`thread_${n}`, 'fake.post', n)),
        ],
        ['root', 'authored_by', 'author'],
        ...others.map(
          (n) => ['root', 'thread', `thread_${n}`] as [string, string, string],
        ),
      ),
    }
  })
  ctx = made.ctx
  return made.ctx
}

describe('a post’s own thread', () => {
  test('shows the saved text of each post in it', async () => {
    const c = setup()
    const saved: Record<string, string> = {}
    for (const id of ['1', '3', '2'])
      saved[id] = (await capture(c, post(id))).collectionId
    const view = getCollection(c, saved[2]!)
    for (const id of ['1', '3'])
      expect(
        view.graph!.entities.find((e) => e.key === `thread_${id}`),
      ).toMatchObject({
        saved_collection_id: saved[id],
        saved_text: `text of ${id}`,
      })
  })
})
