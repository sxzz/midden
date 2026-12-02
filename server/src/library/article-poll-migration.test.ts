import { readdirSync, readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { catalog } from '#db/schema.ts'
import { agentFixture, post, type AgentFixture } from '#testing/agent.ts'
import { capture } from '#testing/library.ts'

/** Run the `catalog_article_poll_backfill` migration again. */
function migrate(f: AgentFixture) {
  const folder = new URL('../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) =>
    n.endsWith('_catalog_article_poll_backfill'),
  )
  for (const statement of readFileSync(
    new URL(`${name}/migration.sql`, folder),
    'utf8',
  ).split('--> statement-breakpoint'))
    f.ctx.db.$client.exec(statement)
}

let fixture: AgentFixture | undefined
afterEach(async () => {
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

test('the catalog_article_poll_backfill migration marks stored articles and polls', async () => {
  const f = (fixture = await agentFixture())
  for (const id of ['p5', 'p6', 'p7'])
    f.ids[id] = (await capture(f.ctx, post(id))).collectionId
  const flags = () =>
    Object.fromEntries(
      Object.entries(f.ids).map(([name, id]) => {
        const row = f.ctx.db
          .select({ article: catalog.hasArticle, poll: catalog.hasPoll })
          .from(catalog)
          .where(eq(catalog.collectionId, id))
          .get()!
        return [name, [row.article, row.poll]]
      }),
    )
  const now = flags()
  expect(now).toEqual({
    '7': [false, false],
    '8': [false, false],
    p1: [false, false],
    p2: [false, false],
    p3: [false, false],
    p4: [false, false],
    p5: [true, false],
    p6: [false, true],
    p7: [false, true],
  })
  // As catalogued before the columns: 0 everywhere.
  f.ctx.db.update(catalog).set({ hasArticle: false, hasPoll: false }).run()
  migrate(f)
  expect(flags()).toEqual(now)
  // Once is enough: a second run changes nothing.
  migrate(f)
  expect(flags()).toEqual(now)
})
