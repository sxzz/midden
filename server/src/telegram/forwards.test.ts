import { Buffer } from 'node:buffer'
import { expect, test } from 'vitest'
import { channelButtons, channelOf, forwardOf } from './forwards.ts'
import type { Message } from 'grammy/types'

// Made-up channels and messages, as the Bot API forwards them.
const forwarded = (origin: unknown) =>
  ({
    message_id: 1,
    date: 0,
    chat: { id: 7, type: 'private', first_name: 'P' },
    forward_origin: origin,
  }) as unknown as Message

const channel = (chat: Record<string, unknown>) =>
  forwarded({
    type: 'channel',
    date: 0,
    message_id: 42,
    chat: { type: 'channel', title: 'Harbor Notes', ...chat },
  })

test('a channel post forwarded is that post: by username, or by id when private', () => {
  expect(
    forwardOf(channel({ id: -1001500000001, username: 'harbor_notes' })),
  ).toEqual({
    post: 'https://t.me/harbor_notes/42',
    channel: {
      id: '1500000001',
      username: 'harbor_notes',
      title: 'Harbor Notes',
    },
  })
  expect(forwardOf(channel({ id: -1001500000002 }))).toEqual({
    post: 'https://t.me/c/1500000002/42',
    channel: { id: '1500000002', title: 'Harbor Notes' },
  })
  // Not a channel's id as the Bot API writes one.
  expect(forwardOf(channel({ id: 12 }))).toEqual({
    refused: '看不出这条转发来自哪个频道。',
  })
})

test('a forward of a person, a hidden sender or a group says what is captured', () => {
  expect(
    forwardOf(
      forwarded({ type: 'hidden_user', date: 0, sender_user_name: 'X' }),
    ),
  ).toEqual({
    refused: '这条转发隐藏了来源，看不出原帖在哪里。只能采集频道的动态。',
  })
  expect(
    forwardOf(
      forwarded({
        type: 'user',
        date: 0,
        sender_user: { id: 5, first_name: 'P' },
      }),
    ),
  ).toEqual({ refused: '这是用户的消息，只能采集频道的动态。' })
  expect(
    forwardOf(
      forwarded({
        type: 'chat',
        date: 0,
        sender_chat: { id: -5, type: 'group' },
      }),
    ),
  ).toEqual({ refused: '这是群组的消息，只能采集频道的动态。' })
  expect(
    forwardOf({ ...forwarded(undefined), forward_origin: undefined }),
  ).toBe(undefined)
})

test('the channel buttons carry the channel, within the 64 bytes Telegram allows', () => {
  const keyboard = channelButtons({
    id: '1500000001',
    username: 'a_name_of_thirty_two_characters_',
    title: '',
  })
  const data = keyboard
    .flat()
    .map((button) => ('callback_data' in button ? button.callback_data : ''))
  expect(data).toEqual([
    '/channel_save 1500000001 a_name_of_thirty_two_characters_',
    '/channel_watch 1500000001 a_name_of_thirty_two_characters_',
  ])
  for (const item of data)
    expect(Buffer.byteLength(item)).toBeLessThanOrEqual(64)
  expect(channelOf('1500000001 harbor_notes')).toEqual({
    id: '1500000001',
    username: 'harbor_notes',
    title: '',
  })
  expect(channelOf('1500000002')).toEqual({ id: '1500000002', title: '' })
  for (const bad of ['x', '1 2 3', '1500000001 a/b', ''])
    expect(channelOf(bad)).toBeUndefined()
})
