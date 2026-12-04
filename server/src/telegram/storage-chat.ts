import { and, asc, eq } from 'drizzle-orm'
import { settings, telegramChats } from '#db/schema.ts'
import { readSetting, writeSetting } from '#settings.ts'
import type { Database } from '#db/client.ts'
import type { Chat, ChatMember, ChatMemberUpdated } from 'grammy/types'

// The storage chat: a channel or group of the admin's where the bot sends
// media nobody sent through it yet, silently, only to learn their file ids.
// An inline result may carry only files Telegram already has, and the Bot
// API has no way to upload one without sending it to some chat. Its
// messages stay: a file id is good as long as the file is, and deleting
// them gains nothing.

export type StorageChatType = 'channel' | 'group' | 'supergroup'

export interface StorageChat {
  id: string
  type: StorageChatType
  title: string
  username?: string
}

/** The storage chat as saved, and why it can't be used, when it can't. */
export interface StorageSetting extends StorageChat {
  problem?: string
}

const KEY = 'telegram_storage_chat'

export const STORAGE_PROBLEM = {
  gone: '机器人已不在这个频道或群组中，或已不是管理员。',
  post: '机器人在这个频道或群组中不能发送图片和视频。',
} as const

/** The bot's id, which its token starts with. */
export function botIdOf(token: string): string {
  return token.split(':', 1)[0]!
}

export function storageChat(db: Database): StorageSetting | undefined {
  const value = readSetting(db, KEY)
  if (!value) return undefined
  try {
    const chat = JSON.parse(value) as StorageSetting
    return typeof chat.id === 'string' ? chat : undefined
  } catch {
    return undefined
  }
}

/** Save the storage chat, usable as it was just checked; null turns it off. */
export function setStorageChat(db: Database, chat: StorageChat | null): void {
  if (chat) {
    writeSetting(db, KEY, JSON.stringify(chat))
  } else {
    db.delete(settings).where(eq(settings.key, KEY)).run()
  }
}

/** Mark the storage chat unusable (or usable again: undefined). */
export function setStorageProblem(
  db: Database,
  chatId: string,
  problem: string | undefined,
  chat?: Partial<StorageChat>,
): void {
  const saved = storageChat(db)
  if (!saved || saved.id !== chatId) return
  const { problem: _, ...rest } = saved
  writeSetting(
    db,
    KEY,
    JSON.stringify({ ...rest, ...chat, ...(problem ? { problem } : {}) }),
  )
}

/** A group or channel, as the bot sees one. */
export function chatOf(chat: Chat): StorageChat | undefined {
  if (chat.type === 'private') return undefined
  return {
    id: String(chat.id),
    type: chat.type,
    title: chat.title,
    ...(chat.username ? { username: chat.username } : {}),
  }
}

/**
 * Whether the bot may post photos and videos in a chat: in a channel only
 * an administrator allowed to post; in a group an administrator or a
 * member, unless restricted from sending them.
 */
export function canPost(type: StorageChatType, member: ChatMember): boolean {
  if (type === 'channel')
    return (
      member.status === 'creator' ||
      (member.status === 'administrator' && !!member.can_post_messages)
    )
  if (member.status === 'restricted')
    return member.is_member && member.can_send_photos && member.can_send_videos
  return ['creator', 'administrator', 'member'].includes(member.status)
}

export interface TrackedChat extends StorageChat {
  can_post: boolean
}

/** The chats the admin made the bot an administrator of, by title. */
export function trackedChats(db: Database, botId: string): TrackedChat[] {
  return db
    .select()
    .from(telegramChats)
    .where(eq(telegramChats.botId, botId))
    .orderBy(asc(telegramChats.title))
    .all()
    .map((row) => ({
      id: row.chatId,
      type: row.type,
      title: row.title,
      ...(row.username ? { username: row.username } : {}),
      can_post: row.canPost,
    }))
}

function track(
  db: Database,
  botId: string,
  chat: StorageChat,
  member: ChatMember,
  now: Date,
) {
  if (member.status !== 'administrator') {
    db.delete(telegramChats)
      .where(
        and(eq(telegramChats.botId, botId), eq(telegramChats.chatId, chat.id)),
      )
      .run()
    return
  }
  const row = {
    type: chat.type,
    title: chat.title,
    username: chat.username ?? null,
    canPost: canPost(chat.type, member),
    updatedAt: now,
  }
  db.insert(telegramChats)
    .values({ botId, chatId: chat.id, ...row })
    .onConflictDoUpdate({
      target: [telegramChats.botId, telegramChats.chatId],
      set: row,
    })
    .run()
}

/**
 * The bot's membership changed in a chat. One the admin made it an
 * administrator of is offered as the storage chat (anyone else's is not:
 * strangers may add the bot to theirs); any change in the storage chat
 * itself says whether it can still be used.
 */
export function chatMemberChanged(
  db: Database,
  botId: string,
  owner: string,
  update: ChatMemberUpdated,
  now = new Date(),
): void {
  const chat = chatOf(update.chat)
  if (!chat) return
  const member = update.new_chat_member
  const known = db
    .select({ chatId: telegramChats.chatId })
    .from(telegramChats)
    .where(
      and(eq(telegramChats.botId, botId), eq(telegramChats.chatId, chat.id)),
    )
    .get()
  if (String(update.from.id) === owner || known)
    track(db, botId, chat, member, now)
  const usable = canPost(chat.type, member)
  const gone = ['left', 'kicked'].includes(member.status)
  setStorageProblem(
    db,
    chat.id,
    usable ? undefined : gone ? STORAGE_PROBLEM.gone : STORAGE_PROBLEM.post,
    {
      title: chat.title,
      ...(chat.username ? { username: chat.username } : {}),
    },
  )
}

const CHAT_ID = /^-?\d{1,20}$/
const USERNAME = /^@[a-z]\w{3,31}$/i
const CHAT_LINK =
  /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(c\/(\d+)|[a-z]\w{3,31})(?:\/.*)?$/i

/**
 * What the admin typed for a chat, as getChat takes it: an id (-100…), an
 * @username or t.me link to a public one, or a private channel's message
 * link (t.me/c/<id>/<message>), which is how one finds its id.
 */
export function chatRef(input: string): string | undefined {
  const value = input.trim()
  if (CHAT_ID.test(value)) return value
  const link = CHAT_LINK.exec(value)
  if (link) return link[2] ? `-100${link[2]}` : `@${link[1]}`
  if (USERNAME.test(value)) return value
  return undefined
}

/** Why a chat can't be the storage chat, in words for the admin. */
export class StorageChatError extends Error {}
