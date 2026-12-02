import { readdirSync, readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { storeAccount, type AccountsContext } from '#accounts/accounts.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { captureURL } from '#capture/records.ts'
import { catalog, collections } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { encodeCredential } from './credential.ts'
import { memoryPeers } from './peers.ts'
import {
  CREDENTIAL,
  FakeTelegram,
  messageFixture,
  SELF,
} from './test-fixtures.ts'
import { createTelegramPlatform, TELEGRAM_PROVIDER } from './index.ts'

/** Run the `telegram_forwards_reposted` migration again on the current schema. */
function migrate(c: AccountsContext) {
  const folder = new URL('../../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) =>
    n.endsWith('_telegram_forwards_reposted'),
  )
  for (const statement of readFileSync(
    new URL(`${name}/migration.sql`, folder),
    'utf8',
  ).split('--> statement-breakpoint'))
    c.db.$client.exec(statement)
}

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

test('the telegram_forwards_reposted migration makes stored forwards reposts', async () => {
  const telegram = new FakeTelegram()
  ctx = testContext({
    platforms: [
      createTelegramPlatform({ connector: telegram, peers: memoryPeers() }),
    ],
    handlers: captureHandlers,
  })
  storeAccount(
    ctx,
    'telegram',
    TELEGRAM_PROVIDER,
    encodeCredential(CREDENTIAL),
    { accountId: SELF.id, username: SELF.username },
  )
  ctx.queue.start()
  telegram.add({}, [
    messageFixture('1500000001', 1, { message: 'Our own' }),
    messageFixture('1500000001', 2, {
      fwdFrom: { className: 'MessageFwdHeader', fromName: 'Someone' },
    }),
  ])
  captureURL(ctx, 'https://t.me/harbor_notes')
  await ctx.queue.drain()
  const flags = () =>
    Object.fromEntries(
      ctx!.db
        .select({ id: collections.externalId, reposted: catalog.reposted })
        .from(catalog)
        .innerJoin(collections, eq(collections.id, catalog.collectionId))
        .all()
        .map((row) => [row.id, row.reposted]),
    )
  const now = {
    '1500000001': false,
    '1500000001:1': false,
    '1500000001:2': true,
  }
  expect(flags()).toEqual(now)
  // As captured before forwards were reposts.
  ctx.db.update(catalog).set({ reposted: false }).run()
  migrate(ctx)
  expect(flags()).toEqual(now)
  // Once is enough: a second run changes nothing.
  migrate(ctx)
  expect(flags()).toEqual(now)
})
