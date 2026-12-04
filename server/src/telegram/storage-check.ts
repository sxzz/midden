import { GrammyError, type Api } from 'grammy'
import {
  canPost,
  chatOf,
  chatRef,
  StorageChatError,
  type StorageChat,
} from './storage-chat.ts'
import type { ChatMember } from 'grammy/types'

// What asks Telegram about the storage chat: apart from storage-chat.ts,
// which the HTTP API reads on its threads without grammY.

/**
 * The chat `input` names, once Telegram says the bot can post photos and
 * videos there; a `StorageChatError` saying why not otherwise. Other
 * failures (network, Telegram down) are thrown as they are.
 */
export async function checkStorageChat(
  api: Api,
  botId: string,
  input: string,
): Promise<StorageChat> {
  const ref = chatRef(input)
  if (!ref)
    throw new StorageChatError(
      '请填写频道或群组的ID（-100开头）、@用户名或链接',
    )
  let chat: StorageChat | undefined
  let member: ChatMember
  try {
    chat = chatOf(await api.getChat(ref))
    if (!chat) throw new StorageChatError('只能使用频道或群组')
    member = await api.getChatMember(chat.id, Number(botId))
  } catch (error) {
    if (error instanceof GrammyError && error.error_code < 500)
      throw new StorageChatError(
        '找不到这个频道或群组：请先把机器人添加进去，并设为管理员',
      )
    throw error
  }
  if (!canPost(chat.type, member))
    throw new StorageChatError(
      chat.type === 'channel'
        ? '机器人需要是这个频道的管理员，并有发布消息的权限'
        : '机器人在这个群组中不能发送图片和视频',
    )
  return chat
}

const UNUSABLE =
  /chat not found|not enough rights|have no rights|need administrator rights|chat_write_forbidden|chat_admin_required|channel_private/i

/**
 * An upload refused because the bot can't post in the storage chat any
 * more: removed, no longer an administrator, or the chat is gone.
 */
export function isUnusableChat(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return false
  if (error.error_code === 403) return true
  return error.error_code === 400 && UNUSABLE.test(error.description)
}
