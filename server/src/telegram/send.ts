import { GrammyError, type Api } from 'grammy'
import { richMessage, sectionsOf } from './rich.ts'
import { validEntities } from './text.ts'
import type { Logger } from '#log.ts'
import type { Rendered } from './presentation.ts'
import type { Message } from 'grammy/types'

// Sending and editing the bot's text messages: as rich messages (Bot API
// 10.x), falling back to a plain message when Telegram refuses the rich
// one; their buttons an inline keyboard under either. In groups, as
// ephemeral messages when only the person who asked should see them.

/** Who alone sees a message: the asker, or whoever pressed a button. */
export type Ephemeral =
  | {
      receiverId: number
      /** Their own ephemeral message this answers (an ephemeral command). */
      replyToEphemeral?: number
    }
  | { callbackQueryId: string }

export interface TextTarget {
  chatId: string
  /** In groups, the message that asked; not one of ephemeral asks. */
  replyTo?: number
  /** Shown to one person alone; everyone in the chat sees it otherwise. */
  ephemeral?: Ephemeral
}

/** A message sent: its id, an ephemeral message's own if it is one. */
export interface Sent {
  id: number
  ephemeral: boolean
}

export interface SendOptions {
  /** False once Telegram refused a rich message for this delivery. */
  rich?: boolean
  /**
   * False: no plain message when Telegram refuses the rich one; the refusal
   * is thrown (the caller splits a text too long for one plain message).
   */
  plain?: boolean
  logger?: Logger
}

/** Rich messages take 32768 characters; plain ones are split before. */
export const RICH_TEXT = 30_000

export const description = (error: unknown): string =>
  error instanceof GrammyError ? error.description.toLowerCase() : ''

/** Telegram refused the request itself (not a limit, nor an outage). */
export const isRefused = (error: unknown): boolean =>
  error instanceof GrammyError && error.error_code === 400

function richOf(rendered: Rendered) {
  return richMessage(
    rendered.sections ?? sectionsOf(rendered.text, rendered.entities),
  )
}

const fitsRich = (rendered: Rendered, options: SendOptions) =>
  options.rich !== false && rendered.text.length <= RICH_TEXT

function ephemeralParameters(ephemeral: Ephemeral | undefined) {
  if (!ephemeral) return {}
  return {
    ephemeral_message_parameters:
      'callbackQueryId' in ephemeral
        ? { callback_query_id: ephemeral.callbackQueryId }
        : { receiver_user_id: ephemeral.receiverId },
  }
}

export function replyParameters(target: TextTarget) {
  const { ephemeral } = target
  if (
    ephemeral &&
    'replyToEphemeral' in ephemeral &&
    ephemeral.replyToEphemeral
  )
    return {
      reply_parameters: { ephemeral_message_id: ephemeral.replyToEphemeral },
    }
  return target.replyTo
    ? { reply_parameters: { message_id: target.replyTo } }
    : {}
}

const sentOf = (message: Message): Sent =>
  message.ephemeral_message_id
    ? { id: message.ephemeral_message_id, ephemeral: true }
    : { id: message.message_id, ephemeral: false }

function richRefused(options: SendOptions, method: string, error: unknown) {
  options.logger?.warn(
    { method, description: description(error) },
    'telegram refused a rich message; sending it plain',
  )
}

const keyboardOf = (rendered: Rendered) =>
  rendered.keyboard?.length ? { inline_keyboard: rendered.keyboard } : undefined

/**
 * Send text as a rich message, or plain when Telegram refuses that, its
 * buttons an inline keyboard under it; link previews are always off.
 */
export async function sendText(
  api: Api,
  target: TextTarget,
  rendered: Rendered,
  options: SendOptions = {},
): Promise<Sent> {
  const common = {
    ...ephemeralParameters(target.ephemeral),
    ...replyParameters(target),
    reply_markup: keyboardOf(rendered),
  }
  if (fitsRich(rendered, options))
    try {
      return sentOf(
        await api.sendRichMessage(target.chatId, richOf(rendered), common),
      )
    } catch (error) {
      if (!isRefused(error) || options.plain === false) throw error
      richRefused(options, 'sendRichMessage', error)
    }
  return sentOf(
    await api.sendMessage(target.chatId, rendered.text, {
      entities: validEntities(rendered.text, rendered.entities),
      link_preview_options: { is_disabled: true },
      ...common,
    }),
  )
}

/** The receiver of an ephemeral message the bot may edit later. */
function receiverOf(target: TextTarget): number | undefined {
  const { ephemeral } = target
  return ephemeral && 'receiverId' in ephemeral
    ? ephemeral.receiverId
    : undefined
}

async function editOnce(
  api: Api,
  target: TextTarget,
  message: Sent,
  content: Rendered,
  rich: boolean,
): Promise<void> {
  const body = rich ? richOf(content) : content.text
  // Always the keyboard: an edit without one drops the message's.
  const keyboard = { reply_markup: { inline_keyboard: content.keyboard ?? [] } }
  const other = rich
    ? keyboard
    : {
        entities: validEntities(content.text, content.entities),
        link_preview_options: { is_disabled: true },
        ...keyboard,
      }
  const receiver = receiverOf(target)
  if (message.ephemeral) {
    if (receiver === undefined) throw new Error('no receiver to edit for')
    await api.editEphemeralMessageText(
      target.chatId,
      receiver,
      message.id,
      body,
      other,
    )
  } else await api.editMessageText(target.chatId, message.id, body, other)
}

export const unchanged = (error: unknown): boolean =>
  description(error).includes('message is not modified')

export const gone = (error: unknown): boolean => {
  const text = description(error)
  return (
    text.includes('message to edit not found') ||
    text.includes("message can't be edited")
  )
}

/**
 * Edit a message in place, rich or else plain, its keyboard given again;
 * one that is gone (or an ephemeral one Telegram no longer takes edits of)
 * is sent anew.
 */
export async function editText(
  api: Api,
  target: TextTarget,
  message: Sent,
  rendered: Rendered,
  options: SendOptions = {},
): Promise<Sent> {
  try {
    if (fitsRich(rendered, options))
      try {
        await editOnce(api, target, message, rendered, true)
        return message
      } catch (error) {
        if (
          !isRefused(error) ||
          unchanged(error) ||
          gone(error) ||
          options.plain === false
        )
          throw error
        richRefused(options, 'editMessageText', error)
      }
    await editOnce(api, target, message, rendered, false)
    return message
  } catch (error) {
    if (unchanged(error)) return message
    if (gone(error) || (message.ephemeral && isRefused(error)))
      return sendText(api, target, rendered, options)
    throw error
  }
}

/** Delete a message, an ephemeral one too; one already gone is fine. */
export async function deleteSent(
  api: Api,
  target: TextTarget,
  message: Sent,
): Promise<void> {
  try {
    const receiver = receiverOf(target)
    if (!message.ephemeral) await api.deleteMessage(target.chatId, message.id)
    else if (receiver !== undefined)
      await api.deleteEphemeralMessage(target.chatId, receiver, message.id)
  } catch (error) {
    // An ephemeral message may have expired by itself.
    if (message.ephemeral && isRefused(error)) return
    if (!description(error).includes('message to delete not found')) throw error
  }
}
