import {
  Bot,
  GrammyError,
  HttpError,
  type ApiClientOptions,
  type Context,
} from 'grammy'
import { postLink, postLinks } from '#capture/article-links.ts'
import { loadPreview, type LinkPreview } from '#capture/preview.ts'
import { isLink, middenLink } from '#library/link-lookup.ts'
import { PUBLIC } from '#users/principal.ts'
import { boundAccounts, telegramPrincipal } from '#users/telegram.ts'
import { telegramClient } from './api-client.ts'
import {
  BIND_FIRST,
  handle,
  previewLinks,
  principalOf,
  type Reply,
  type Request,
  type Sender,
} from './commands.ts'
import { DeliveryWorker, PREVIEW_TIMEOUT } from './delivery.ts'
import { forwardOf } from './forwards.ts'
import { GroupLimits } from './group-limits.ts'
import {
  CHOSEN_PREVIEW_WAIT,
  chosenPreview,
  inlinePreview,
  InlinePreviewLimits,
  PREVIEW_GONE,
  previewEntry,
  settledPreview,
} from './inline-preview.ts'
import {
  BIND_BUTTON,
  chosenResult,
  entryMedia,
  INLINE_ARTICLE,
  INLINE_CACHE,
  INLINE_PLACEHOLDER,
  inlineCollections,
  inlineEntries,
  inlineKeyboard,
  inlineResults,
  lackingVideos,
  richEntryMedia,
  withInlineMedia,
  type InlineEntry,
} from './inline.ts'
import { isInvalidFileId, Media } from './media.ts'
import { COMMANDS, commandsFor, type BotRole } from './presentation.ts'
import {
  previewChatMember,
  PreviewChats,
  previewCommand,
} from './preview-chats.ts'
import {
  middenOrigins,
  previewInGroup,
  previewKeyboard,
  previewView,
  SAVE_PREVIEW,
  withCovers,
} from './previews.ts'
import {
  description,
  isRefused,
  sendText,
  type Ephemeral,
  type TextTarget,
} from './send.ts'
import { chatMemberChanged, type StorageChat } from './storage-chat.ts'
import { checkStorageChat } from './storage-check.ts'
import { StorageUploads } from './storage-uploads.ts'
import {
  addressedText,
  chunks,
  clipEntities,
  messageLinks,
  threadLinks,
} from './text.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type {
  BotCommand,
  BotCommandScope,
  ChosenInlineResult,
  InlineQuery,
  Message,
} from 'grammy/types'

export interface BotOptions {
  ctx: AccountsContext
  token: string
  owner: string
  webAppUrl?: string
  version: string
  /** grammY's API client options; tests point `apiRoot` at a fake. */
  client?: ApiClientOptions
  /** How long a connection to Telegram may idle in the pool (`IDLE_SOCKET`). */
  idleSocketMs?: number
  /** After each message or button handled, which may have written. */
  onWrite?: () => void
}

// grammY types its signals with an AbortSignal shim of its own.
type ApiSignal = Parameters<Bot['api']['getMe']>[0]

const TEXT_LIMIT = 3500
const FIELDS = /\s+/
/**
 * The buttons that act: stop, and those under a forwarded channel post;
 * the rest are links.
 */
const STOP = '/collection_stop'
const ACTIONS = new Set([STOP, '/channel_save', SAVE_PREVIEW])
/** The commands it has in groups: asked bare there, they are its. */
const GROUP_COMMANDS: ReadonlySet<string> = new Set(
  COMMANDS.filter((c) => c.groups).map((c) => c.name),
)

/**
 * The kind of chat an update comes from when the bot may answer it: a
 * person's private chat with the bot, or a group; none for channels,
 * anonymous admins and bots.
 */
export function usableChat(
  message: Message | undefined,
  from: { id: number; is_bot: boolean } | undefined,
): 'private' | 'group' | undefined {
  if (!message || !from || from.is_bot || from.id <= 0) return undefined
  if (message.sender_chat) return undefined
  const { chat } = message
  if (chat.type === 'private')
    return chat.id === from.id ? 'private' : undefined
  return (chat.type === 'group' || chat.type === 'supergroup') && chat.id < 0
    ? 'group'
    : undefined
}

/** Who a Telegram account is to the bot: the admin, a bound user, nobody. */
function senderOf(
  ctx: AccountsContext,
  telegramId: number,
  owner: string,
): Sender | undefined {
  const principal = telegramPrincipal(ctx.db, String(telegramId), owner)
  if (!principal) return undefined
  return {
    role: principal.role,
    userId: principal.userId,
  }
}

/**
 * A failed update as the log may keep it. Never the error itself: a
 * `GrammyError` carries the request it was for (`payload`), which for
 * /login and /passkey is the links with their tokens.
 */
export function loggedFailure(error: unknown): Record<string, unknown> {
  if (error instanceof GrammyError)
    return {
      method: error.method,
      error_code: error.error_code,
      description: error.description,
    }
  // A request that got no answer: grammY's own words, which name the method.
  if (error instanceof HttpError) return { description: error.message }
  return { err: error }
}

function validLink(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      ['http:', 'https:'].includes(url.protocol) && !!url.host && !url.username
    )
  } catch {
    return false
  }
}

// In a group, a command whose answer is the asker's alone is sent as an
// ephemeral message too, which only the bot sees.
const botCommands = (role: BotRole, group: boolean): BotCommand[] =>
  commandsFor(role, group).map((c) => ({
    command: c.name,
    description: c.description,
    ...(group && c.ephemeral ? { is_ephemeral: true } : {}),
  }))

/** What asked for a reply: a message or a button press, and by whom. */
interface Trigger {
  chatId: string
  group: boolean
  /** The message that asked, or the one whose button was pressed. */
  messageId: number
  /** The asker's own ephemeral message (an ephemeral command). */
  ephemeralId?: number
  from: number
  callbackQueryId?: string
}

export interface RunningBot {
  stop: () => Promise<void>
  /** A short message to the owner; failures are only logged. */
  notify: (text: string) => void
  /** The bot's @username. */
  username: string
  /** A Telegram account was bound or unbound: its commands follow it. */
  accountChanged: (telegramId: string) => void
  /** The chat the admin names, once the bot can store media there. */
  checkStorageChat: (input: string) => Promise<StorageChat>
}

/**
 * One attempt to set the bot up and start polling. Every setup request is
 * cut off after `timeoutMs`, and all of them when `signal` aborts; polling
 * and the delivery worker start only once all of them succeeded, so a
 * failed attempt leaves nothing running.
 */
export async function startBot(
  options: BotOptions,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RunningBot> {
  const { ctx, owner } = options
  const { logger } = ctx
  const bot = new Bot(options.token, {
    client: telegramClient(options.client, options.idleSocketMs),
  })
  bot.use(async (_update, next) => {
    try {
      await next()
    } finally {
      options.onWrite?.()
    }
  })
  async function request<T>(
    method: string,
    send: (signal: ApiSignal) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      return await send(AbortSignal.any([signal, timeout]) as ApiSignal)
    } catch (error) {
      if (timeout.aborted && !signal.aborted)
        throw new Error(`Telegram ${method} timed out after ${timeoutMs} ms`, {
          cause: error,
        })
      throw error
    }
  }

  // Not bot.init(): that retries by itself, with no timeout of its own.
  bot.botInfo = await request('getMe', (s) => bot.api.getMe(s))
  const username = bot.botInfo.username ?? ''
  // Its buttons open the Main Mini App, which signs in only with the web
  // app set up.
  const miniApp = options.webAppUrl && username ? username : undefined
  const botId = String(bot.botInfo.id)
  const media = new Media({
    api: bot.api,
    db: ctx.db,
    blobs: ctx.blobs,
    botId,
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
  })
  const uploads = new StorageUploads({ db: ctx.db, logger, media })
  let stopping = false
  const worker = new DeliveryWorker({
    ctx,
    api: bot.api,
    media,
    miniApp,
    webAppUrl: options.webAppUrl,
  })

  // Each person sees the commands they may use (commandsFor): the admin and
  // each bound user in their chat and, once they write there, in each
  // group; nobody else any. So the wider scopes have none.
  await request('setMyCommands', (s) =>
    bot.api.setMyCommands(
      botCommands('admin', false),
      { scope: { type: 'chat', chat_id: Number(owner) } },
      s,
    ),
  )
  for (const type of [
    'default',
    'all_private_chats',
    'all_group_chats',
  ] as const)
    await request('deleteMyCommands', (s) =>
      bot.api.deleteMyCommands({ scope: { type } }, s),
    )
  // The menu button sits beside the input, where a short label leaves
  // room to type.
  const menuButton = options.webAppUrl
    ? ({
        type: 'web_app',
        text: 'App',
        web_app: { url: options.webAppUrl },
      } as const)
    : ({ type: 'commands' } as const)
  await request('setChatMenuButton', (s) =>
    bot.api.setChatMenuButton({ menu_button: menuButton }, s),
  )
  // A menu button set in BotFather outranks the default one; the owner's own
  // chat setting outranks both.
  await request('setChatMenuButton', (s) =>
    bot.api.setChatMenuButton(
      { chat_id: Number(owner), menu_button: menuButton },
      s,
    ),
  )

  // Inline mode, which BotFather's /setinline also turns on, and every
  // chosen result reported (BotFather's /setinlinefeedback 100%), for those
  // sent without their media to get them. Best effort: the bot works
  // without it.
  await request('setMySettings', (s) =>
    bot.api.setMySettings(
      {
        supports_inline_queries: true,
        inline_query_placeholder: INLINE_PLACEHOLDER,
        inline_feedback_share_denominator: 1,
      },
      s,
    ),
  ).catch((error: unknown) => {
    if (signal.aborted) throw error
    logger.warn(loggedFailure(error), 'telegram inline mode not set')
  })

  // Scopes whose commands this process has set: a person's chat, or the
  // admin in a group. Telegram keeps them; setting them again on each
  // message would only cost requests.
  const scoped = new Set<string>()
  /**
   * Best effort: a chat the person never opened with the bot has no scope
   * yet (`chat not found`), so it is set again once they write.
   */
  function scope(
    key: string,
    target: BotCommandScope,
    commands: BotCommand[] | undefined,
  ) {
    scoped.add(key)
    const done = commands
      ? bot.api.setMyCommands(commands, { scope: target })
      : bot.api.deleteMyCommands({ scope: target })
    done.catch((error: unknown) => {
      scoped.delete(key)
      logger.debug({ err: error, scope: key }, 'telegram commands not set')
    })
  }
  const chatScope = (id: string) =>
    ({ type: 'chat', chat_id: Number(id) }) as const
  function accountChanged(telegramId: string) {
    if (telegramId === owner) return
    const sender = senderOf(ctx, Number(telegramId), owner)
    scope(
      `chat:${telegramId}`,
      chatScope(telegramId),
      sender ? botCommands(sender.role, false) : undefined,
    )
  }

  const previews = {
    ctx,
    webAppUrl: options.webAppUrl,
    miniApp,
    bot: username,
  }

  const previewChats = new PreviewChats(ctx.db)
  const limits = new GroupLimits(ctx.now)
  const inlineLimits = new InlinePreviewLimits(ctx.now)
  const botSelf = {
    id: bot.botInfo.id,
    readsAll: bot.botInfo.can_read_all_group_messages === true,
  }

  const commandContext = {
    limits,
    ctx,
    webAppUrl: options.webAppUrl,
    miniApp,
    version: options.version,
  }

  async function send(target: TextTarget, result: Reply) {
    let offset = 0
    for (const [index, part] of chunks(result.text!, TEXT_LIMIT).entries()) {
      await sendText(
        bot.api,
        target,
        {
          text: part,
          entities: clipEntities(result.entities ?? [], offset, part.length),
          keyboard: index === 0 ? result.keyboard : undefined,
        },
        { logger },
      )
      offset += part.length
    }
  }

  /**
   * Answer in the chat that asked. In a group, a reply that is not a result
   * is for the asker alone: an ephemeral answer to their button press or
   * ephemeral command, or, to a plain message, one Telegram takes only from
   * a bot that is the group's admin; refused, nobody sees it.
   */
  async function reply(trigger: Trigger, result: Reply) {
    if (!result.text) return
    const { group } = trigger
    const shared: TextTarget = {
      chatId: trigger.chatId,
      // Nobody else sees an ephemeral message, so it is no reply's target.
      replyTo:
        group && !trigger.ephemeralId && trigger.messageId
          ? trigger.messageId
          : undefined,
    }
    let ephemeral: Ephemeral | undefined
    if (group && !result.public)
      ephemeral = trigger.callbackQueryId
        ? { callbackQueryId: trigger.callbackQueryId }
        : {
            receiverId: trigger.from,
            ...(trigger.ephemeralId
              ? { replyToEphemeral: trigger.ephemeralId }
              : {}),
          }
    try {
      await send(ephemeral ? { ...shared, ephemeral } : shared, result)
    } catch (error) {
      // Links nobody received are good to nobody but whoever reads an
      // error: gone at once, not in ten minutes.
      try {
        result.unsent?.()
      } catch {
        logger.warn('links of an unsent reply were left to expire')
      }
      // The asker's alone is never shown to the group instead: sent to
      // them in private when it says how, otherwise dropped.
      if (ephemeral && isRefused(error) && result.privately) {
        await send({ chatId: String(trigger.from) }, { text: result.privately })
        return
      }
      if (ephemeral && isRefused(error)) {
        logger.debug(
          { error_code: 400 },
          'telegram refused an ephemeral reply; it is dropped',
        )
        return
      }
      throw error
    }
  }

  bot.on('message', async (update: Context) => {
    const message = update.message!
    // A group become a supergroup: its previews go on there.
    if (message.migrate_to_chat_id) {
      const from = String(message.chat.id)
      const to = String(message.migrate_to_chat_id)
      previewChats.move(from, to)
      limits.move(from, to)
      return
    }
    const chat = usableChat(message, update.from)
    if (!chat) return
    const sender = senderOf(ctx, update.from!.id, owner)
    const group = chat === 'group'
    const chatId = String(message.chat.id)
    // In groups the bot answers the admin and bound users, each as
    // themselves (Q142), when addressed; in a group whose links it
    // previews (`/preview on`), everyone's links.
    const listed = group && previewChats.has(chatId)
    if (group && !sender && !listed) return
    const member = `member:${message.chat.id}:${update.from!.id}`
    if (group && sender && !scoped.has(member))
      scope(
        member,
        {
          type: 'chat_member',
          chat_id: message.chat.id,
          user_id: update.from!.id,
        },
        botCommands(sender.role, true),
      )
    else if (
      !group &&
      sender?.role === 'user' &&
      !scoped.has(`chat:${update.from!.id}`)
    )
      accountChanged(String(update.from!.id))
    let text = message.text ?? ''
    // Only the bot sees an ephemeral message (an ephemeral command): it is
    // addressed to it.
    const ephemeralId = message.ephemeral_message_id
    // Links to midden are shown, not captured.
    const origins = middenOrigins(previews)
    const isMidden = (link: string) => !!middenLink(link, origins, username)
    // An article's own link, as its post: asked of the platform with the
    // admin's account only for the admin and bound users, so that anyone
    // in a group does not spend it.
    const postsOf = (links: string[]) =>
      postLinks(ctx, links, { ask: !!sender })
    if (group && !ephemeralId && !text.trimStart().startsWith('/')) {
      // A post in a group, addressed or not: each of its midden links,
      // previewed for everyone; someone bound to nobody sees only shares.
      const midden = messageLinks(message)
        .filter(validLink)
        .flatMap((link) => middenLink(link, origins, username) ?? [])
      if (midden.length)
        await previewInGroup(
          previews,
          {
            api: bot.api,
            media,
            chatId,
            messageId: message.message_id,
            from: update.from!.id,
            principal: sender ? principalOf(sender) : PUBLIC,
          },
          midden,
        )
    }
    // Asked aloud in a group: @Bot, `/command@Bot`, a bare command it has
    // in groups, a reply to the bot, or an ephemeral command; any other
    // post is passive.
    let toBot = false
    if (group) {
      const addressed = addressedText(message, username, GROUP_COMMANDS)
      toBot =
        !addressed.addressed &&
        message.reply_to_message?.from?.id === botSelf.id
      if (!addressed.addressed && !toBot && !ephemeralId) {
        if (listed)
          await reply(
            {
              chatId,
              group,
              messageId: message.message_id,
              from: update.from!.id,
            },
            previewLinks(
              commandContext,
              {
                command: 'p',
                arg: '',
                group,
                chatId,
                messageId: message.message_id,
                from: update.from!.id,
                updateId: update.update.update_id,
                links: await postsOf(
                  messageLinks(message).filter(
                    (link) => validLink(link) && !isMidden(link),
                  ),
                ),
                sender,
              },
              false,
            ),
          )
        return
      }
      text = addressed.text
    }
    const [first = '', ...rest] = text.trim().split(FIELDS)
    let command = 'save'
    let arg = ''
    if (first.startsWith('/')) {
      const [name = '', suffix] = first.slice(1).split('@', 2)
      if (group && suffix && suffix.toLowerCase() !== username.toLowerCase())
        return
      command = name
      arg = rest.join(' ').trim()
    }
    // A reply to the bot is about its own message, not the links in what
    // the bot said.
    const links = await postsOf(
      (toBot ? messageLinks(message) : threadLinks(message)).filter(
        (link) => validLink(link) && !isMidden(link),
      ),
    )
    // A message forwarded in private is about where it came from.
    const forward = group ? undefined : forwardOf(message)
    if (
      group &&
      command === 'save' &&
      !first.startsWith('/') &&
      links.length === 0
    )
      return
    if (
      group &&
      first.startsWith('/') &&
      COMMANDS.every((c) => c.name !== command)
    )
      return
    // In a group, a link is previewed, never saved (Q18).
    if (group && !first.startsWith('/')) command = 'p'
    const request: Request = {
      command,
      arg,
      group,
      chatId,
      messageId: message.message_id,
      ...(ephemeralId ? { ephemeralId } : {}),
      from: update.from!.id,
      updateId: update.update.update_id,
      // A link to save, or to preview (/p).
      links: command === 'save' || command === 'p' ? links : [],
      ...(forward && command === 'save' ? { forward } : {}),
      sender,
    }
    const trigger = { ...request, from: update.from!.id }
    // Anyone may ask for a preview in a group whose links are previewed.
    if (group && command === 'p') {
      await reply(trigger, previewLinks(commandContext, request))
      return
    }
    if (group && !sender) return
    if (group && command === 'preview' && sender?.role === 'admin') {
      await reply(
        trigger,
        await previewCommand(
          {
            api: bot.api,
            chats: previewChats,
            platforms: ctx.platforms,
            bot: botSelf,
          },
          {
            id: message.chat.id,
            title: ('title' in message.chat && message.chat.title) || '',
            ...('username' in message.chat && message.chat.username
              ? { username: message.chat.username }
              : {}),
          },
          arg,
        ),
      )
      return
    }
    await reply(trigger, handle(commandContext, request))
  })

  bot.on('callback_query:data', async (update) => {
    const query = update.callbackQuery
    const message = query.message as Message | undefined
    const chat = usableChat(message, query.from)
    const [first = '', ...rest] = query.data.trim().split(FIELDS)
    // Only the actions act, for the admin and bound users, each on their
    // own; buttons of earlier versions (list, update, delete…) do nothing
    // now.
    const sender = senderOf(ctx, query.from.id, owner)
    // A preview sent in inline mode, in any chat: no message, only its
    // own id. Saved for whoever presses, as anywhere; anything said is
    // theirs, in the press's answer.
    if (!message && query.inline_message_id && first === SAVE_PREVIEW) {
      const result =
        sender && query.data.length <= 64
          ? handle(commandContext, {
              command: first.slice(1),
              arg: rest.join(' ').trim(),
              group: false,
              // A failure later goes to their private chat.
              chatId: String(query.from.id),
              messageId: 0,
              inlineMessageId: query.inline_message_id,
              from: query.from.id,
              updateId: update.update.update_id,
              links: [],
              sender,
            }).text
          : BIND_FIRST
      await update
        .answerCallbackQuery(result ? { text: result } : undefined)
        .catch(() => {})
      return
    }
    // Anyone in a group may see a preview's 「收藏」; only the admin and
    // bound users save, each as themselves.
    if (chat && !sender && first === SAVE_PREVIEW) {
      await update.answerCallbackQuery({ text: BIND_FIRST }).catch(() => {})
      return
    }
    if (!chat || !sender || !ACTIONS.has(first) || query.data.length > 64) {
      await update.answerCallbackQuery().catch(() => {})
      return
    }
    const group = chat === 'group'
    const request: Request = {
      command: first.slice(1),
      arg: rest.join(' ').trim(),
      group,
      chatId: String(message!.chat.id),
      // An ephemeral message's buttons (the asker's progress) have no id
      // everyone knows: 0.
      messageId: message!.message_id,
      from: query.from.id,
      updateId: update.update.update_id,
      links: [],
      sender,
    }
    try {
      // The answer to a press is the presser's alone: before answering the
      // query, while its id is good for an ephemeral reply.
      await reply(
        { ...request, from: query.from.id, callbackQueryId: query.id },
        handle(commandContext, request),
      )
    } finally {
      await update.answerCallbackQuery().catch(() => {})
    }
  })

  // Inline mode: a bound person's library, in any chat. Anyone else is
  // pointed to their chat with the bot, where it says how to bind.
  async function answerInline(query: InlineQuery) {
    const sender = senderOf(ctx, query.from.id, owner)
    if (!sender) {
      await bot.api.answerInlineQuery(query.id, [], {
        cache_time: 0,
        is_personal: true,
        button: BIND_BUTTON,
      })
      return
    }
    // An article's own link, as its post (`postLink`), within a moment:
    // the answer waits for it.
    const text = (
      await postLink(ctx, query.query, {
        signal: AbortSignal.timeout(INLINE_ARTICLE),
      })
    ).trim()
    const ids = inlineCollections(previews, principalOf(sender), text)
    let entries: InlineEntry[] = inlineEntries(previews, ids)
    // A platform's link not in the library: its preview, as /p shows it.
    const preview =
      !ids.length && isLink(text)
        ? await inlinePreview(previews, {
            url: text,
            sender,
            limits: inlineLimits,
          })
        : undefined
    if (preview && !('entry' in preview)) {
      // Why there is none, above the (empty) results; a placeholder, asked
      // again as typing goes on, until the preview is there.
      await bot.api.answerInlineQuery(
        query.id,
        'placeholder' in preview ? [preview.placeholder] : [],
        {
          cache_time: 0,
          is_personal: true,
          ...('refused' in preview
            ? {
                button: {
                  text: preview.refused || '无法预览这个链接。',
                  start_parameter: 'preview',
                },
              }
            : {}),
        },
      )
      return
    }
    if (preview) entries = [preview.entry]
    // No upload here: a result without its media gets them once chosen.
    const answer = (rich: boolean) =>
      bot.api.answerInlineQuery(
        query.id,
        inlineResults(previews, media, entries, rich),
        { cache_time: INLINE_CACHE, is_personal: true },
      )
    try {
      try {
        await answer(true)
      } catch (error) {
        if (!isInvalidFileId(error)) throw error
        // Which file id Telegram no longer takes, it doesn't say: all of
        // the answer's go, and are uploaded again when a result is chosen.
        logger.warn(
          { description: description(error) },
          'telegram refused a file id of inline results; answering without their media',
        )
        for (const list of richEntryMedia(entries)) media.forget(list)
        await answer(true)
      }
    } catch (error) {
      if (!isRefused(error) || !entries.length) throw error
      logger.warn(
        { description: description(error) },
        'telegram refused rich inline results; answering plain',
      )
      await answer(false)
    }
  }
  // Apart from the update loop, which handles one update at a time: a slow
  // answer must not hold up everyone else's messages.
  bot.on('inline_query', (update) => {
    answerInline(update.inlineQuery).catch((error: unknown) =>
      logger.error(loggedFailure(error), 'telegram update failed'),
    )
  })

  // A result sent without its media, now in some chat: they go to the
  // storage chat, then the message is edited to show them by file id (an
  // inline message can't be edited with an upload). Telegram names the
  // message only when it has buttons, which every result has.
  async function addInlineMedia(chosen: ChosenInlineResult) {
    const messageId = chosen.inline_message_id
    if (!messageId || !senderOf(ctx, chosen.from.id, owner)) return
    const preview = chosenPreview(chosen.result_id)
    if (preview?.fill) {
      await fillInlinePreview(messageId, preview.previewId)
      return
    }
    const { id, addMedia } = chosenResult(chosen.result_id)
    if (!addMedia) return
    const row = preview && loadPreview(ctx.db, preview.previewId)
    const entry = preview
      ? row && (await measuredPreview(row))
      : inlineEntries(previews, [id])[0]
    if (!entry) return
    await withMedia(messageId, entry)
  }

  /**
   * A preview's entry, its media measured: too large ones are left out, a
   * platform's video with its cover in its place (`withCovers`).
   */
  async function measuredPreview(row: LinkPreview) {
    const view = previewView(previews, row)
    if (!view) return
    await media.measure(view.assets)
    return previewEntry(previews, row, withCovers(view))
  }

  /**
   * An inline message edited to show its media, once uploaded. One whose
   * videos did not come (no storage chat, an upload failed, logged, or
   * one too large) says so instead; a `fill`ed placeholder is the preview
   * in any case, saying its videos are on their way while they are
   * uploaded.
   */
  async function withMedia(
    messageId: string,
    entry: InlineEntry,
    fill = false,
  ) {
    const waiting = lackingVideos(media, entry).length > 0
    if (fill && waiting) await settleInline(messageId, entry, false)
    for (let attempt = 0; ; attempt++) {
      await uploads.upload(entryMedia(entry))
      if (stopping) return
      const rich = withInlineMedia(media, entry)
      if (!rich) {
        // Lacking only photos, a result as answered stays as it is; one
        // with media found too large since says so.
        if (fill || waiting || entry.oversized)
          await settleInline(messageId, entry, true)
        return
      }
      try {
        // Its buttons again: an edit without them drops them.
        await bot.api.editMessageTextInline(messageId, rich, {
          reply_markup: inlineKeyboard(entry),
        })
        return
      } catch (error) {
        // A file id learnt earlier and no longer good: uploaded once more.
        if (attempt > 0 || !isInvalidFileId(error)) throw error
        media.forget(entryMedia(entry))
      }
    }
  }

  /**
   * A placeholder sent: once its preview is fetched, the message is the
   * preview, with its media where they can be uploaded (else without);
   * failed, why, with the link's own button.
   */
  async function fillInlinePreview(messageId: string, previewId: string) {
    const row = await settledPreview(ctx.db, previewId, CHOSEN_PREVIEW_WAIT)
    if (!row || stopping) return
    const entry = row.state === 'done' ? await measuredPreview(row) : undefined
    if (!entry) {
      const why =
        row.state === 'queued'
          ? PREVIEW_TIMEOUT
          : row.state === 'failed'
            ? (row.error ?? '')
            : PREVIEW_GONE
      const keyboard = previewKeyboard(previews, row)
      await bot.api.editMessageTextInline(
        messageId,
        `预览失败\n输入：${row.input}\n${why}`,
        {
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: [[keyboard[0]![0]!]] },
        },
      )
      return
    }
    await withMedia(messageId, entry, true)
  }

  /**
   * An inline message edited to the result as answered (`inlineResults`),
   * or once `settled`, with the media Telegram has and why others are left
   * out; plain where too long for a rich message.
   */
  async function settleInline(
    messageId: string,
    entry: InlineEntry,
    settled: boolean,
  ) {
    const [result] = inlineResults(previews, media, [entry], true, settled)
    const content =
      result?.type === 'article' ? result.input_message_content : undefined
    const reply_markup = inlineKeyboard(entry)
    if (content && 'rich_message' in content)
      await bot.api.editMessageTextInline(messageId, content.rich_message, {
        reply_markup,
      })
    else if (content && 'message_text' in content)
      await bot.api.editMessageTextInline(messageId, content.message_text, {
        ...(content.entities ? { entities: content.entities } : {}),
        link_preview_options: { is_disabled: true },
        reply_markup,
      })
  }
  // Apart from the update loop too: uploads take a while.
  bot.on('chosen_inline_result', (update) => {
    addInlineMedia(update.chosenInlineResult).catch((error: unknown) =>
      logger.warn(
        loggedFailure(error),
        'telegram inline result not given its media',
      ),
    )
  })

  // The bot made an administrator of a channel or group, or removed: what
  // the admin panel offers as the storage chat, and whether the one chosen
  // still works.
  bot.on('my_chat_member', (update) => {
    const change = update.myChatMember
    logger.debug(
      { type: change.chat.type, status: change.new_chat_member.status },
      'telegram bot membership changed',
    )
    chatMemberChanged(ctx.db, botId, owner, change)
    const notice = previewChatMember(previewChats, change, {
      owner,
      readsAll: botSelf.readsAll,
    })
    if (notice)
      bot.api
        .sendMessage(Number(owner), notice)
        .catch((error: unknown) =>
          logger.warn({ err: error }, 'telegram preview chat notice failed'),
        )
  })

  bot.catch((error) =>
    logger.error(loggedFailure(error.error), 'telegram update failed'),
  )
  bot
    .start({
      allowed_updates: [
        'message',
        'callback_query',
        'inline_query',
        'chosen_inline_result',
        'my_chat_member',
      ],
    })
    .catch((error) => logger.error({ err: error }, 'telegram polling stopped'))
  worker.start()
  for (const account of boundAccounts(ctx.db)) accountChanged(account)
  return {
    stop: async () => {
      stopping = true
      worker.stop()
      uploads.close()
      await bot.stop()
    },
    notify: (text) => {
      bot.api
        .sendMessage(Number(owner), text)
        .catch((error) =>
          logger.error({ err: error }, 'telegram notice failed'),
        )
    },
    username,
    accountChanged,
    checkStorageChat: (input) => checkStorageChat(bot.api, botId, input),
  }
}
