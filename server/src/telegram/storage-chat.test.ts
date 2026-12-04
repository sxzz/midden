import { GrammyError, type Api } from 'grammy'
import { afterEach, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import {
  chatMemberChanged,
  chatRef,
  setStorageChat,
  STORAGE_PROBLEM,
  storageChat,
  StorageChatError,
  trackedChats,
} from './storage-chat.ts'
import { checkStorageChat, isUnusableChat } from './storage-check.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Chat, ChatMember, ChatMemberUpdated } from 'grammy/types'

// Made-up ids throughout.
const BOT = '42'
const OWNER = '7'
const CHANNEL = {
  id: -1001234567890,
  type: 'channel',
  title: '存图',
} as const satisfies Chat

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const bot = { id: Number(BOT), is_bot: true, first_name: 'Midden' }
const admin = (extra: Partial<ChatMember> = {}) =>
  ({
    status: 'administrator',
    user: bot,
    can_be_edited: false,
    is_anonymous: false,
    can_manage_chat: true,
    can_delete_messages: false,
    can_manage_video_chats: false,
    can_restrict_members: false,
    can_promote_members: false,
    can_change_info: false,
    can_invite_users: false,
    can_post_stories: false,
    can_edit_stories: false,
    can_delete_stories: false,
    can_post_messages: true,
    ...extra,
  }) as ChatMember
const left = { status: 'left', user: bot } as ChatMember

function change(
  member: ChatMember,
  from = OWNER,
  chat: Chat = CHANNEL,
): ChatMemberUpdated {
  return {
    chat,
    from: { id: Number(from), is_bot: false, first_name: 'K' },
    date: 0,
    old_chat_member: left,
    new_chat_member: member,
  } as ChatMemberUpdated
}

test('what the admin types names a chat as getChat takes it', () => {
  expect(chatRef('-1001234567890')).toBe('-1001234567890')
  expect(chatRef(' @photo_store ')).toBe('@photo_store')
  expect(chatRef('https://t.me/photo_store')).toBe('@photo_store')
  // A private channel's message link carries its id.
  expect(chatRef('https://t.me/c/1234567890/15')).toBe('-1001234567890')
  expect(chatRef('t.me/c/1234567890/15?single')).toBe('-1001234567890')
  for (const value of ['', 'photo store', '@ab', 'https://example.com/x'])
    expect(chatRef(value)).toBeUndefined()
})

test('chats the admin made the bot an administrator of are offered; others are not', () => {
  ctx = testContext()
  const { db } = ctx
  chatMemberChanged(db, BOT, OWNER, change(admin()))
  // Someone else's channel: not offered.
  chatMemberChanged(
    db,
    BOT,
    OWNER,
    change(admin(), '99', { id: -1009, type: 'channel', title: '别人的' }),
  )
  // A group, where posting needs no special right.
  chatMemberChanged(
    db,
    BOT,
    OWNER,
    change(admin({ can_post_messages: undefined }), OWNER, {
      id: -55,
      type: 'supergroup',
      title: '备份群',
      username: 'backup_group',
    }),
  )
  expect(trackedChats(db, BOT)).toEqual([
    {
      id: '-55',
      type: 'supergroup',
      title: '备份群',
      username: 'backup_group',
      can_post: true,
    },
    { id: String(CHANNEL.id), type: 'channel', title: '存图', can_post: true },
  ])
  // Another bot's chats are its own.
  expect(trackedChats(db, '43')).toEqual([])
  // An administrator who may not post: offered, marked.
  chatMemberChanged(
    db,
    BOT,
    OWNER,
    change(admin({ can_post_messages: false }), '99'),
  )
  expect(trackedChats(db, BOT).at(-1)).toMatchObject({ can_post: false })
  // Removed: gone, whoever removed it.
  chatMemberChanged(db, BOT, OWNER, change(left, '99'))
  expect(trackedChats(db, BOT).map((c) => c.title)).toEqual(['备份群'])
})

test('the storage chat says when the bot was removed, and works again once it is back', () => {
  ctx = testContext()
  const { db } = ctx
  setStorageChat(db, { id: String(CHANNEL.id), type: 'channel', title: '存图' })
  chatMemberChanged(db, BOT, OWNER, change(left))
  expect(storageChat(db)).toMatchObject({ problem: STORAGE_PROBLEM.gone })
  chatMemberChanged(db, BOT, OWNER, change(admin({ can_post_messages: false })))
  expect(storageChat(db)).toMatchObject({ problem: STORAGE_PROBLEM.post })
  // Back, under a new title.
  chatMemberChanged(
    db,
    BOT,
    OWNER,
    change(admin(), OWNER, { ...CHANNEL, title: '新名字' }),
  )
  expect(storageChat(db)).toEqual({
    id: String(CHANNEL.id),
    type: 'channel',
    title: '新名字',
  })
  // Another chat changes nothing of it.
  chatMemberChanged(
    db,
    BOT,
    OWNER,
    change(left, OWNER, { id: -1, type: 'group', title: 'g' }),
  )
  expect(storageChat(db)).not.toHaveProperty('problem')
  setStorageChat(db, null)
  expect(storageChat(db)).toBeUndefined()
})

const refusal = (code: number, description: string) =>
  new GrammyError(
    'Call failed',
    { ok: false, error_code: code, description },
    'getChat',
    {},
  )

test('a chat is the storage chat only once the bot can post there', async () => {
  let member = admin()
  let chat: Chat = CHANNEL
  const asked: unknown[][] = []
  const api = {
    getChat: async (...args: unknown[]) => {
      asked.push(['getChat', ...args])
      if (args[0] === '@missing')
        throw refusal(400, 'Bad Request: chat not found')
      return chat
    },
    getChatMember: async (...args: unknown[]) => {
      asked.push(['getChatMember', ...args])
      return member
    },
  } as unknown as Api
  expect(
    await checkStorageChat(api, BOT, 'https://t.me/c/1234567890/3'),
  ).toEqual({ id: String(CHANNEL.id), type: 'channel', title: '存图' })
  expect(asked).toEqual([
    ['getChat', '-1001234567890'],
    ['getChatMember', String(CHANNEL.id), 42],
  ])
  const fails = (input: string) =>
    expect(checkStorageChat(api, BOT, input)).rejects.toThrow(StorageChatError)
  await fails('photo store')
  await fails('@missing')
  member = admin({ can_post_messages: false })
  await expect(checkStorageChat(api, BOT, '@store')).rejects.toThrow(
    '机器人需要是这个频道的管理员，并有发布消息的权限',
  )
  member = left
  await fails('@store')
  // A group takes a plain member; not someone's private chat.
  chat = { id: -5, type: 'group', title: 'g' }
  member = { status: 'member', user: bot } as ChatMember
  expect(await checkStorageChat(api, BOT, '-5')).toMatchObject({ id: '-5' })
  chat = { id: 5, type: 'private', first_name: 'p' }
  await expect(checkStorageChat(api, BOT, '5')).rejects.toThrow(
    '只能使用频道或群组',
  )
})

test('refusals that mean the bot can no longer post there', () => {
  expect(isUnusableChat(refusal(403, 'Forbidden: bot was kicked'))).toBe(true)
  expect(isUnusableChat(refusal(400, 'Bad Request: chat not found'))).toBe(true)
  expect(
    isUnusableChat(
      refusal(400, 'Bad Request: not enough rights to send photos'),
    ),
  ).toBe(true)
  expect(
    isUnusableChat(refusal(400, 'Bad Request: PHOTO_INVALID_DIMENSIONS')),
  ).toBe(false)
  expect(isUnusableChat(new Error('network'))).toBe(false)
})
