import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import { captureURL, recapture, selectedConnection } from '#capture/records.ts'
import { startUpdate } from '#capture/update-start.ts'
import { accountCredentials, captures, connections } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { hasPublicSource } from '#platforms/registry.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform } from '#testing/fake-platform.ts'
import { addUser } from '#testing/users.ts'
import { adminId, deleteUser } from '#users/users.ts'
import {
  addAccount,
  addScope,
  checkAccount,
  listAccounts,
  revokeAccount,
  selectAccount,
  type AccountsContext,
} from './accounts.ts'
import { Vault } from './vault.ts'
import type { FetchRequest } from '#platforms/protocol.ts'

/** What a user's captures of the fake platform go through. */
const chosen = (context: AccountsContext, userId: string) =>
  selectedConnection(
    context.db,
    'fake',
    userId,
    hasPublicSource(context.platforms.byId('fake')),
  )

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup() {
  const requests: FetchRequest[] = []
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req) => {
          requests.push(req)
          // Needs the account, and says so when it was withheld.
          if (req.credentialDeferred && !req.credential)
            throw new FakeFailure(status.FAILED_PRECONDITION, '需要采集账号', {
              'credential-required': '1',
            })
          return { text: Buffer.from(req.credential?.data ?? []).toString() }
        },
      }),
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  return { ctx, requests }
}

const credential = (value: string) => ({ credential: Buffer.from(value) })

describe('accounts', () => {
  test('a platform read only through its public source has nothing to list', () => {
    const base = fakePlatform({ current: () => ({}) })
    ctx = testContext({
      platforms: [
        {
          ...base,
          description: {
            ...base.description,
            providers: base.description.providers.filter(
              (p) => p.authentication === 'none',
            ),
          },
        },
      ],
    })
    expect(listAccounts(ctx).platforms).toEqual([])
  })

  test('an imported account is selected and lent only when needed', async () => {
    const { ctx, requests } = setup()
    const { id } = await addAccount(ctx, 'fake', credential('alice'))
    expect(listAccounts(ctx).platforms[0]).toMatchObject({
      id: 'fake',
      public: true,
      canAdd: true,
      selected: id,
    })
    const job = captureURL(ctx, 'https://fake.test/p/1', adminId(ctx.db))
    expect(job.accessScope).toBe(`connection:${id}`)
    await ctx.queue.drain()
    expect(
      requests.map((r) => [r.credentialDeferred, Boolean(r.credential)]),
    ).toEqual([
      [true, false],
      [false, true],
    ])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'complete' })
  })

  test('importing the same account again updates it', async () => {
    const { ctx } = setup()
    const first = await addAccount(ctx, 'fake', credential('alice'))
    const again = await addAccount(ctx, 'fake', {
      ...credential('alice'),
      name: 'Main',
    })
    expect(again.id).toBe(first.id)
    expect(ctx.db.select().from(connections).get()).toMatchObject({
      name: 'Main',
      revision: 2,
    })
    // The replaced credential is gone.
    expect(ctx.db.select().from(accountCredentials).all()).toHaveLength(1)
  })

  test('a revoked account fails the captures still waiting for it', async () => {
    const { ctx } = setup()
    const { id } = await addAccount(ctx, 'fake', credential('alice'))
    const job = captureURL(ctx, 'https://fake.test/p/1', adminId(ctx.db))
    revokeAccount(ctx, id)
    await ctx.queue.drain()
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({
      state: 'failed',
      error: '账号不可用，请在采集账号中选择可用账号或重新授权。',
    })
    expect(listAccounts(ctx).platforms[0]!.selected).toBe('')
    expect(() => selectAccount(ctx, 'fake', id)).toThrow('内容不存在或已删除')
    expect(() => selectAccount(ctx, 'fake', '')).not.toThrow()
  })

  test("a user's own account is theirs alone, and comes first for their captures", async () => {
    const { ctx } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    const shared = await addAccount(ctx, 'fake', credential('alice'))
    // The same platform account again, as the admin's own: another row.
    const own = await addAccount(ctx, 'fake', credential('alice'), {
      userId: admin,
      scope: 'personal',
    })
    expect(own.id).not.toBe(shared.id)
    expect(
      listAccounts(ctx).accounts.map((a) => [a.id, a.scope, a.selected]),
    ).toEqual(
      expect.arrayContaining([
        [shared.id, 'shared', false],
        [own.id, 'personal', true],
      ]),
    )
    expect(chosen(ctx, adminId(ctx.db))).toBe(own.id)
    expect(
      captureURL(ctx, 'https://fake.test/p/1', adminId(ctx.db)).connectionId,
    ).toBe(own.id)
    // Anyone else, having chosen nothing, goes through the public source,
    // the first the panel lists, and sees no other's.
    expect(chosen(ctx, friend)).toBe('')
    expect(listAccounts(ctx, friend).accounts.map((a) => a.id)).toEqual([
      shared.id,
    ])
    expect(() => selectAccount(ctx, 'fake', own.id, friend)).toThrow(
      '内容不存在或已删除',
    )
    expect(() => revokeAccount(ctx, own.id, friend)).toThrow(
      '内容不存在或已删除',
    )

    // Each choice is its chooser's alone.
    selectAccount(ctx, 'fake', shared.id)
    expect(chosen(ctx, adminId(ctx.db))).toBe(shared.id)
    expect(chosen(ctx, friend)).toBe('')
    selectAccount(ctx, 'fake', own.id)
    expect(chosen(ctx, adminId(ctx.db))).toBe(own.id)
    // Without the chosen account, the first again.
    revokeAccount(ctx, own.id)
    expect(chosen(ctx, adminId(ctx.db))).toBe('')
  })

  test("a user's own accounts go with their access", async () => {
    const { ctx } = setup()
    const friend = addUser(ctx.db)
    const { id } = await addAccount(ctx, 'fake', credential('bob'), {
      userId: friend,
      scope: 'personal',
    })
    expect(chosen(ctx, friend)).toBe(id)
    // Not the admin's to see or use.
    expect(listAccounts(ctx).accounts).toEqual([])
    expect(chosen(ctx, adminId(ctx.db))).toBe('')
    deleteUser(ctx.db, friend)
    expect(
      ctx.db.select().from(connections).where(eq(connections.id, id)).get(),
    ).toMatchObject({ state: 'revoked', credentialRef: null })
    expect(ctx.db.select().from(accountCredentials).all()).toEqual([])
    expect(chosen(ctx, friend)).toBe('')
  })

  test('a user adds, checks and removes their own accounts; shared ones are the admin’s to manage, anyone’s to choose', async () => {
    const { ctx } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    const shared = await addAccount(ctx, 'fake', credential('alice'))
    // The admin's too is their own unless they ask for a shared one.
    expect(addScope(ctx.db, admin, undefined)).toBe('personal')
    expect(addScope(ctx.db, admin, 'shared')).toBe('shared')
    expect(addScope(ctx.db, friend, undefined)).toBe('personal')
    expect(() => addScope(ctx.db, friend, 'shared')).toThrow(
      '只有管理员能添加公共账号',
    )
    const own = await addAccount(ctx, 'fake', credential('bob'), {
      userId: friend,
      scope: addScope(ctx.db, friend, undefined),
    })
    // They see the shared one by name, and use it; they cannot remove it.
    expect(
      listAccounts(ctx, friend).accounts.map((a) => [a.name, a.scope]),
    ).toEqual([
      ['采集账号', 'shared'],
      ['采集账号', 'personal'],
    ])
    expect(() => revokeAccount(ctx, shared.id, friend)).toThrow(
      '公共账号由管理员管理',
    )
    await expect(checkAccount(ctx, shared.id, friend)).rejects.toThrow(
      '公共账号由管理员管理',
    )
    await checkAccount(ctx, own.id, friend)
    const other = await addAccount(ctx, 'fake', credential('carol'))
    const admins = await addAccount(ctx, 'fake', credential('dave'), {
      userId: admin,
      scope: 'personal',
    })
    // Anonymous, any shared account and their own are theirs to choose,
    // for themselves alone; another's own account is not.
    for (const id of ['', shared.id, other.id]) {
      selectAccount(ctx, 'fake', id, friend)
      expect(chosen(ctx, friend)).toBe(id)
      expect(chosen(ctx, admin)).toBe(admins.id)
    }
    expect(() => selectAccount(ctx, 'fake', admins.id, friend)).toThrow(
      AppError,
    )
    revokeAccount(ctx, other.id, admin)
    expect(chosen(ctx, friend)).toBe('')
  })

  test('without a usable choice, the first entry listed: the public source, else the first ready account', async () => {
    const { ctx } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    const add = (key: string, name: string, userId?: string) =>
      addAccount(
        ctx,
        'fake',
        { ...credential(key), name },
        userId ? { userId, scope: 'personal' } : undefined,
      )
    // Listed by name, whoever's they are.
    const second = await add('alice', 'b')
    const admins = await add('bob', 'a', admin)
    const own = await add('carol', 'c', friend)
    const first = (userId: string | null) =>
      selectedConnection(ctx.db, 'fake', userId, false)
    expect(selectedConnection(ctx.db, 'fake', null, true)).toBe('')
    // Having chosen nothing: never another's own account.
    expect(first(null)).toBe(second.id)
    const other = addUser(ctx.db)
    expect(first(other)).toBe(second.id)
    // Their own choice comes first, while it is ready.
    expect(first(friend)).toBe(own.id)
    expect(first(admin)).toBe(admins.id)
    const state = (id: string, value: 'ready' | 'reauth_required') =>
      ctx.db
        .update(connections)
        .set({ state: value })
        .where(eq(connections.id, id))
        .run()
    state(own.id, 'reauth_required')
    expect(first(friend)).toBe(second.id)
    state(own.id, 'ready')
    expect(first(friend)).toBe(own.id)
    // Made someone else's, it is no longer theirs to use.
    ctx.db
      .update(connections)
      .set({ userId: admin })
      .where(eq(connections.id, own.id))
      .run()
    expect(first(friend)).toBe(second.id)
    state(second.id, 'reauth_required')
    expect(first(friend)).toBe('')
  })

  test('a refresh never borrows another user’s own account; protected content without one is not fetched anonymously', async () => {
    const { ctx, requests } = setup()
    const admin = adminId(ctx.db)
    const friend = addUser(ctx.db)
    await addAccount(ctx, 'fake', credential('admins-own'), {
      userId: admin,
      scope: 'personal',
    })
    const job = captureURL(ctx, 'https://fake.test/p/1', admin)
    await ctx.queue.drain()
    const id = job.collectionId
    const used = () => {
      const last = requests.at(-1)!
      return last.credential ? Buffer.from(last.credential.data).toString() : ''
    }
    expect(used()).toBe('admins-own')
    // Refreshed by the friend: anonymously, as they have no account.
    recapture(ctx, id, { userId: friend })
    await ctx.queue.drain()
    expect(used()).toBe('')
    // With an account of their own, through it.
    await addAccount(ctx, 'fake', credential('friends-own'), {
      userId: friend,
      scope: 'personal',
    })
    recapture(ctx, id, { userId: friend })
    await ctx.queue.drain()
    expect(used()).toBe('friends-own')
    // The admin's own refresh still goes through the admin's.
    recapture(ctx, id, { userId: admin })
    await ctx.queue.drain()
    expect(used()).toBe('admins-own')
    // Its account protected, and the friend without an account: not
    // fetched; an update of theirs skips it.
    revokeAccount(ctx, chosen(ctx, friend), friend)
    ctx.db.$client
      .prepare(
        'UPDATE catalog SET subject_protected = 1 WHERE collection_id = ?',
      )
      .run(id)
    const before = requests.length
    expect(() => recapture(ctx, id, { userId: friend })).toThrow(
      '此平台需要账号',
    )
    startUpdate(ctx, { target: 'many', ids: [id] }, { userId: friend })
    await ctx.queue.drain()
    expect(requests.length).toBe(before)
    expect(
      ctx.db.$client.prepare('SELECT reason FROM update_skips').all(),
    ).toEqual([{ reason: 'account' }])
  })

  test('the vault refuses tampered or moved ciphertext', () => {
    const vault = new Vault(new Uint8Array(32).fill(1))
    const sealed = vault.seal('a', Buffer.from('secret'))
    expect(vault.unseal('a', sealed).toString()).toBe('secret')
    expect(() => vault.unseal('b', sealed)).toThrow()
    sealed[20]! ^= 1
    expect(() => vault.unseal('a', sealed)).toThrow()
  })
})
