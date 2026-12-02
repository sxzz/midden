import type { Keyboard } from './presentation.ts'
import type { Message } from 'grammy/types'

// A message forwarded to the bot: the channel post it came from, which is
// captured as the post, or why it cannot be (Bot API `forward_origin`).

/** The channel a forwarded post came from. */
export interface ForwardedChannel {
  /** MTProto's id: the Bot API chat id without its `-100`. */
  id: string
  username?: string
  title: string
}

export type Forward =
  { post: string; channel: ForwardedChannel } | { refused: string }

const CHANNEL_CHAT = /^-100(\d{1,18})$/
const USERNAME = /^[a-z]\w{3,31}$/i
const CHANNEL_ID = /^\d{1,18}$/

/** A channel's address: public by its username, private by its id. */
export const channelURL = (channel: { id: string; username?: string }) =>
  channel.username
    ? `https://t.me/${channel.username}`
    : `https://t.me/c/${channel.id}`

/** What a forwarded message is, when it is one. */
export function forwardOf(message: Message): Forward | undefined {
  const origin = message.forward_origin
  if (!origin) return
  switch (origin.type) {
    case 'channel': {
      const id = CHANNEL_CHAT.exec(String(origin.chat.id))?.[1]
      if (!id || !Number.isSafeInteger(origin.message_id))
        return { refused: '看不出这条转发来自哪个频道。' }
      const username =
        origin.chat.username && USERNAME.test(origin.chat.username)
          ? origin.chat.username
          : undefined
      return {
        // A private channel's post is read by its id, through an account
        // that is a member.
        post: `${channelURL({ id, username })}/${origin.message_id}`,
        channel: {
          id,
          ...(username ? { username } : {}),
          title: origin.chat.title ?? '',
        },
      }
    }
    case 'hidden_user':
      return {
        refused: '这条转发隐藏了来源，看不出原帖在哪里。只能采集频道的动态。',
      }
    case 'user':
      return { refused: '这是用户的消息，只能采集频道的动态。' }
    default:
      return { refused: '这是群组的消息，只能采集频道的动态。' }
  }
}

/** The callback data that names a channel to its buttons' commands. */
const channelArg = (channel: ForwardedChannel) =>
  [channel.id, channel.username].filter(Boolean).join(' ')

/** Read a channel back from a button's argument (`channelArg`). */
export function channelOf(arg: string): ForwardedChannel | undefined {
  const [id = '', username, ...rest] = arg.split(' ')
  if (!CHANNEL_ID.test(id) || rest.length) return
  if (username !== undefined && !USERNAME.test(username)) return
  return { id, ...(username ? { username } : {}), title: '' }
}

/** What else to do with the channel of a forwarded post. */
export const channelButtons = (channel: ForwardedChannel): Keyboard => [
  [
    {
      text: '采集整个频道',
      callback_data: `/channel_save ${channelArg(channel)}`,
    },
    {
      text: '每天更新这个频道',
      callback_data: `/channel_watch ${channelArg(channel)}`,
    },
  ],
]
