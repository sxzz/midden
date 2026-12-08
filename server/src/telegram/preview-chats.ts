// Groups whose members' links the bot previews (`telegram_preview_chats`):
// the admin turns one on in the group itself, which shows they are there;
// the bot leaving turns it off.
import { eq } from 'drizzle-orm'
import { telegramPreviewChats } from '#db/schema.ts'
import type { Database } from '#db/client.ts'
import type { Platforms } from '#platforms/registry.ts'
import type { Reply } from './commands.ts'
import type { Api } from 'grammy'
import type { Chat, ChatMemberUpdated } from 'grammy/types'

/**
 * What the admin is told when the bot cannot read members' messages, about
 * `where`: 本群 in the group, its name in private.
 */
export const hiddenHint = (where: string): string =>
  `Bot 看不到成员的消息：把 Bot 设为${where}管理员（不需要任何权限）；或在 BotFather 中 /setprivacy → Disable，再把 Bot 移出、重新加入${where}。`

type Group = Pick<Chat.GroupChat | Chat.SupergroupChat, 'id' | 'title'> & {
  username?: string
}

/**
 * Each database's chat ids, read once (every group message asks), shared
 * by the bot's and the web app's: a group removed on the web is off at
 * once.
 */
const known = new WeakMap<Database, Set<string>>()

export interface PreviewChat {
  id: string
  title: string
  username: string | null
  /** What keeps the bot from reading members' messages there, if known. */
  problem: string | null
  added_at: string
}

export class PreviewChats {
  readonly #db: Database

  constructor(db: Database) {
    this.#db = db
  }

  set #ids(ids: Set<string> | undefined) {
    if (ids) known.set(this.#db, ids)
    else known.delete(this.#db)
  }

  get #ids(): Set<string> | undefined {
    return known.get(this.#db)
  }

  has(chatId: string): boolean {
    this.#ids ??= new Set(
      this.#db
        .select({ id: telegramPreviewChats.chatId })
        .from(telegramPreviewChats)
        .all()
        .map((row) => row.id),
    )
    return this.#ids.has(chatId)
  }

  /** For the admin panel, first turned on first. */
  list(): PreviewChat[] {
    return this.#db
      .select()
      .from(telegramPreviewChats)
      .orderBy(telegramPreviewChats.addedAt, telegramPreviewChats.chatId)
      .all()
      .map((row) => ({
        id: row.chatId,
        title: row.title,
        username: row.username,
        problem: row.hidden ? hiddenHint('该群') : null,
        added_at: row.addedAt.toISOString(),
      }))
  }

  turnOn(chat: Group, hidden: boolean, now = new Date()): void {
    const values = {
      title: chat.title,
      username: chat.username ?? null,
      hidden,
    }
    this.#db
      .insert(telegramPreviewChats)
      .values({ chatId: String(chat.id), addedAt: now, ...values })
      .onConflictDoUpdate({ target: telegramPreviewChats.chatId, set: values })
      .run()
    this.#ids = undefined
  }

  /** Whether it was on. */
  turnOff(chatId: string): boolean {
    const gone = this.#db
      .delete(telegramPreviewChats)
      .where(eq(telegramPreviewChats.chatId, chatId))
      .run().changes
    this.#ids = undefined
    return gone > 0
  }

  /** A group that became a supergroup (`migrate_to_chat_id`) stays on. */
  move(from: string, to: string): void {
    if (!this.has(from)) return
    if (this.has(to)) this.turnOff(from)
    else
      this.#db
        .update(telegramPreviewChats)
        .set({ chatId: to })
        .where(eq(telegramPreviewChats.chatId, from))
        .run()
    this.#ids = undefined
  }

  setHidden(chatId: string, hidden: boolean): void {
    this.#db
      .update(telegramPreviewChats)
      .set({ hidden })
      .where(eq(telegramPreviewChats.chatId, chatId))
      .run()
  }

  hidden(chatId: string): boolean {
    return (
      this.#db
        .select({ hidden: telegramPreviewChats.hidden })
        .from(telegramPreviewChats)
        .where(eq(telegramPreviewChats.chatId, chatId))
        .get()?.hidden ?? false
    )
  }
}

/**
 * Whether the bot reads every message of a group: with privacy mode off
 * (`can_read_all_group_messages`, for groups it joined since), or as the
 * group's admin. Otherwise it gets only those addressed to it.
 */
export async function seesMembers(
  api: Api,
  chatId: number,
  bot: { id: number; readsAll: boolean },
): Promise<boolean> {
  if (bot.readsAll) return true
  const member = await api.getChatMember(chatId, bot.id)
  return member.status === 'administrator'
}

/**
 * `/preview [on|off]`, the admin's, in a group: every answer is theirs
 * alone, so the group sees nothing of it (Q21); Telegram refusing that, it
 * goes to their private chat, naming the group. With the bot unable to read
 * members' messages, how to let it.
 */
export async function previewCommand(
  input: {
    api: Api
    chats: PreviewChats
    platforms: Platforms
    bot: { id: number; readsAll: boolean }
  },
  chat: Group,
  arg: string,
): Promise<Reply> {
  const { chats } = input
  const chatId = String(chat.id)
  const answer = (say: (where: string) => string): Reply => ({
    text: say('本群'),
    privately: say(`「${chat.title}」`),
  })
  const hint = (hidden: boolean) => (where: string) =>
    hidden ? `\n\n${hiddenHint(where)}` : ''
  if (arg === 'on') {
    // Not known (Telegram did not say): turned on all the same, no hint.
    const hidden = !(await seesMembers(input.api, chat.id, input.bot).catch(
      () => true,
    ))
    chats.turnOn(chat, hidden)
    const names = input.platforms
      .all()
      .map((p) => p.description.displayName)
      .join('/')
    return answer(
      (where) =>
        `${where}已开启链接预览：${names} 链接会得到预览，不会保存。${hint(hidden)(where)}`,
    )
  }
  if (arg === 'off') {
    const was = chats.turnOff(chatId) ? '已关闭' : '未开启'
    return answer((where) => `${where}${was}链接预览。`)
  }
  if (arg) return answer(() => '用法：/preview on 或 /preview off。')
  if (!chats.has(chatId))
    return answer((where) => `${where}未开启链接预览，发送 /preview on 开启。`)
  const hidden = chats.hidden(chatId)
  return answer((where) => `${where}已开启链接预览。${hint(hidden)(where)}`)
}

/**
 * The bot's membership of a group changed: gone, the group's previews are
 * off; added by the admin, how to turn them on; made or no longer admin,
 * whether it still reads members' messages. What the admin is told, if
 * anything.
 */
export function previewChatMember(
  chats: PreviewChats,
  update: ChatMemberUpdated,
  input: { owner: string; readsAll: boolean },
): string | undefined {
  const { chat } = update
  if (chat.type !== 'group' && chat.type !== 'supergroup') return
  const chatId = String(chat.id)
  const status = update.new_chat_member.status
  const was = update.old_chat_member.status
  const out = (s: string) => s === 'left' || s === 'kicked'
  if (out(status))
    return chats.turnOff(chatId)
      ? `Bot 已离开「${chat.title}」，这个群的链接预览已关闭。`
      : undefined
  if (chats.has(chatId)) {
    chats.setHidden(chatId, !input.readsAll && status !== 'administrator')
    return
  }
  if (out(was) && String(update.from.id) === input.owner)
    return `Bot 已加入「${chat.title}」：在群里发送 /preview on 开启链接预览。`
}
