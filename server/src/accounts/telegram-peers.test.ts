import { afterEach, expect, test } from 'vitest'
import { telegramPeers } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { databasePeers } from './telegram-peers.ts'
import type { AccountsContext } from './accounts.ts'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

test('keeps what each account learned of a channel, by id and by username', () => {
  ctx = testContext({ platforms: [] })
  const peers = databasePeers(ctx.db)
  expect(peers.get('one', '1500000001')).toBeUndefined()
  peers.put('one', {
    id: '1500000001',
    accessHash: '7700',
    username: 'Harbor_Notes',
  })
  peers.put('two', { id: '1500000001', accessHash: '8800', username: '' })
  // A hash is the account's own.
  expect(peers.get('one', '1500000001')).toEqual({
    id: '1500000001',
    accessHash: '7700',
  })
  expect(peers.get('two', '1500000001')?.accessHash).toBe('8800')
  expect(peers.byUsername('one', 'harbor_notes')?.id).toBe('1500000001')
  expect(peers.byUsername('two', 'harbor_notes')).toBeUndefined()

  // Saying the same again writes nothing.
  const before = ctx.db.select().from(telegramPeers).all()
  peers.put('one', {
    id: '1500000001',
    accessHash: '7700',
    username: 'harbor_notes',
  })
  expect(ctx.db.select().from(telegramPeers).all()).toEqual(before)

  // A username that moves to another channel leaves the first.
  peers.put('one', {
    id: '1500000002',
    accessHash: '7701',
    username: 'harbor_notes',
  })
  expect(peers.byUsername('one', 'harbor_notes')?.id).toBe('1500000002')
  expect(peers.get('one', '1500000001')?.accessHash).toBe('7700')

  peers.forget('one', '1500000002')
  expect(peers.get('one', '1500000002')).toBeUndefined()
  expect(peers.byUsername('one', 'harbor_notes')).toBeUndefined()
})
