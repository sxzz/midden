import { readdirSync, readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import {
  captureTargets,
  collections,
  recordSummaries,
  submissions,
  updates,
  updateSkips,
} from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { adminId } from '#users/users.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

/** Run the `x_post_links` migration again on the current schema. */
function migrate(c: CaptureContext) {
  const folder = new URL('../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) => n.endsWith('_x_post_links'))
  for (const statement of readFileSync(
    new URL(`${name}/migration.sql`, folder),
    'utf8',
  ).split('--> statement-breakpoint'))
    c.db.$client.exec(statement)
}

test('the x_post_links migration rewrites old X post links', () => {
  const c = testContext()
  const old = (id: string) => `https://x.com/i/web/status/${id}`
  const saved = submit(c, {
    userId: adminId(c.db),
    url: 'https://x.com/x/status/1',
  })
  const named = submit(c, {
    userId: adminId(c.db),
    url: 'https://x.com/someone/status/2',
  })
  const profile = submit(c, {
    userId: adminId(c.db),
    url: 'https://x.com/i/user/3',
  })
  // Links as the earlier version wrote them.
  c.db
    .update(collections)
    .set({ url: old('1') })
    .where(eq(collections.id, saved.collectionId))
    .run()
  c.db
    .update(submissions)
    .set({ input: old('1') })
    .where(eq(submissions.id, saved.submissionId))
    .run()
  c.db
    .insert(captureTargets)
    .values({
      captureId: profile.id,
      targets: [
        { url: old('1'), refreshAfterSeconds: 0 },
        { url: 'https://x.com/someone/status/2', refreshAfterSeconds: 0 },
        { url: 'https://x.com/i/user/3', refreshAfterSeconds: 0 },
      ] as never,
    })
    .run()
  c.db
    .insert(updates)
    .values({
      id: 'u',
      target: 'many',
      collectionIds: [],
      options: {} as never,
    })
    .run()
  c.db
    .insert(updateSkips)
    .values([
      {
        updateId: 'u',
        position: 0,
        collectionId: 'a',
        url: old('4'),
        reason: 'removed',
      },
      {
        updateId: 'u',
        position: 1,
        collectionId: 'b',
        url: 'https://x.com/i/user/5',
        reason: 'removed',
      },
    ])
    .run()
  c.db
    .insert(recordSummaries)
    .values([
      { id: 'r1', stamp: 's', summary: { url: old('1'), input: old('1') } },
      { id: 'r2', stamp: 's', summary: { url: 'https://x.com/x/status/2' } },
    ])
    .run()

  migrate(c)

  const urls = Object.fromEntries(
    c.db
      .select({ id: collections.id, url: collections.url })
      .from(collections)
      .all()
      .map((row) => [row.id, row.url]),
  )
  expect(urls).toEqual({
    [saved.collectionId]: 'https://x.com/x/status/1',
    [named.collectionId]: 'https://x.com/someone/status/2',
    [profile.collectionId]: 'https://x.com/i/user/3',
  })
  expect(
    c.db
      .select({ url: updateSkips.url })
      .from(updateSkips)
      .all()
      .map((row) => row.url),
  ).toEqual(['https://x.com/x/status/4', 'https://x.com/i/user/5'])
  expect(
    c.db
      .select({ input: submissions.input })
      .from(submissions)
      .all()
      .map((row) => row.input),
  ).toEqual([
    'https://x.com/x/status/1',
    'https://x.com/someone/status/2',
    'https://x.com/i/user/3',
  ])
  expect(
    c.db
      .select({ targets: captureTargets.targets })
      .from(captureTargets)
      .get()!
      .targets.map((target) => target.url),
  ).toEqual([
    'https://x.com/x/status/1',
    'https://x.com/someone/status/2',
    'https://x.com/i/user/3',
  ])
  // The summary that kept the old link is counted again.
  expect(
    c.db
      .select({ id: recordSummaries.id })
      .from(recordSummaries)
      .all()
      .map((row) => row.id),
  ).toEqual(['r2'])
  // An old link submitted afterwards is the same post, its link kept.
  expect(submit(c, { userId: adminId(c.db), url: old('1') }).collectionId).toBe(
    saved.collectionId,
  )
  expect(
    c.db
      .select({ url: collections.url })
      .from(collections)
      .where(eq(collections.id, saved.collectionId))
      .get(),
  ).toEqual({ url: 'https://x.com/x/status/1' })
})
