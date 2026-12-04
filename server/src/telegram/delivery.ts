import { and, asc, eq, lte } from 'drizzle-orm'
import { GrammyError, type Api } from 'grammy'
import { loadRequest } from '#capture/identity.ts'
import {
  captureWaits,
  collectionProgress,
  collectionReasons,
  rateLimitedMembers,
} from '#capture/records.ts'
import { newId } from '#db/id.ts'
import {
  captures,
  collections,
  submissions,
  telegramDeliveries,
} from '#db/schema.ts'
import { readJobControl } from '#jobs/control.ts'
import { getCaptureCollection } from '#library/read.ts'
import { startParam } from './links.ts'
import { deliveryParts, OVERSIZED, sendableAssets, type Part } from './parts.ts'
import {
  collectionMessage,
  messageAssets,
  miniAppButton,
  progressMessage,
  waitLabel,
  type ProgressInput,
  type Rendered,
} from './presentation.ts'
import { richMessage } from './rich.ts'
import {
  deleteSent,
  description,
  editText,
  gone,
  isRefused,
  replyParameters,
  RICH_TEXT,
  sendText,
  unchanged,
  type SendOptions,
  type Sent,
  type TextTarget,
} from './send.ts'
import { PROGRESS_HTML } from './widget-html.ts'
import { caption, progressData, progressEnded } from './widgets.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Media } from './media.ts'
import type { MessageEntity } from 'grammy/types'

const POLL = 5000
/** A progress panel is edited at most this often while it runs. */
export const WIDGET_EVERY = 3000
const MIN_BACKOFF = 5000
const MAX_BACKOFF = 600_000

type Delivery = typeof telegramDeliveries.$inferSelect

export interface Deliverer {
  ctx: CaptureContext
  api: Api
  media: Media
  /** The bot's username while the Mini App can sign in; its buttons need it. */
  miniApp?: string
  now?: () => number
}

/**
 * Queue a submission's messages to a chat; one delivery per chat. In a
 * group, `receiverId` is who asked: its progress and errors are theirs
 * alone.
 */
export function enqueueDelivery(
  ctx: CaptureContext,
  input: {
    ref: string
    chatId: string
    group?: boolean
    replyTo?: number
    receiverId?: string
  },
): void {
  const existing = ctx.db
    .select({ id: telegramDeliveries.id })
    .from(telegramDeliveries)
    .where(
      and(
        eq(telegramDeliveries.ref, input.ref),
        eq(telegramDeliveries.chatId, input.chatId),
      ),
    )
    .get()
  if (existing) {
    // Reopen it, e.g. a stopped collection.
    ctx.db
      .update(telegramDeliveries)
      .set({ state: 'pending', nextAt: new Date(ctx.now?.() ?? Date.now()) })
      .where(eq(telegramDeliveries.id, existing.id))
      .run()
    return
  }
  ctx.db
    .insert(telegramDeliveries)
    .values({
      id: newId(),
      ref: input.ref,
      chatId: input.chatId,
      group: input.group ?? false,
      replyTo: input.replyTo,
      receiverId: input.group ? input.receiverId : undefined,
      nextAt: new Date(ctx.now?.() ?? Date.now()),
    })
    .run()
}

/** An edit that changed nothing is done. */
async function quietly(edit: Promise<unknown>): Promise<void> {
  try {
    await edit
  } catch (error) {
    if (!unchanged(error)) throw error
  }
}

export class DeliveryWorker {
  readonly #d: Deliverer
  #timer: NodeJS.Timeout | undefined
  #running = false
  /** Each panel's last edit: when, and what it showed. */
  readonly #panels = new Map<
    string,
    { at: number; data: string; heading: string; caption: string }
  >()
  #stopped = false

  constructor(deliverer: Deliverer) {
    this.#d = deliverer
  }

  #now() {
    return this.#d.now?.() ?? Date.now()
  }

  start(): void {
    this.#stopped = false
    const tick = async () => {
      if (this.#stopped) return
      try {
        await this.runDue()
      } catch (error) {
        // Such as the database being locked: the deliveries wait in it.
        this.#d.ctx.logger.warn(
          { err: error },
          'delivering failed; trying again in a second',
        )
      }
      if (this.#stopped) return
      this.#timer = setTimeout(tick, 1000)
      this.#timer.unref()
    }
    tick().catch(() => {})
  }

  stop(): void {
    this.#stopped = true
    clearTimeout(this.#timer)
  }

  /** Process every delivery that is due, one at a time. */
  async runDue(): Promise<void> {
    if (this.#running) return
    this.#running = true
    try {
      for (;;) {
        const due = this.#d.ctx.db
          .select()
          .from(telegramDeliveries)
          .where(
            and(
              eq(telegramDeliveries.state, 'pending'),
              lte(telegramDeliveries.nextAt, new Date(this.#now())),
            ),
          )
          .orderBy(
            asc(telegramDeliveries.nextAt),
            asc(telegramDeliveries.createdAt),
          )
          .limit(1)
          .get()
        if (!due || this.#stopped) return
        await this.#runOne(due)
      }
    } finally {
      this.#running = false
    }
  }

  #update(id: string, values: Partial<Delivery>) {
    this.#d.ctx.db
      .update(telegramDeliveries)
      .set(values)
      .where(eq(telegramDeliveries.id, id))
      .run()
  }

  async #runOne(delivery: Delivery): Promise<void> {
    try {
      const again = await this.#deliver(delivery)
      if (!again) this.#panels.delete(delivery.id)
      this.#update(delivery.id, {
        failures: 0,
        ...(again
          ? { nextAt: new Date(this.#now() + POLL) }
          : { state: 'done' }),
      })
    } catch (error) {
      if (error instanceof GrammyError && error.error_code === 429) {
        const seconds = Math.max(error.parameters.retry_after ?? 1, 1)
        this.#update(delivery.id, {
          nextAt: new Date(this.#now() + seconds * 1000),
        })
      } else if (
        error instanceof GrammyError &&
        error.error_code >= 400 &&
        error.error_code < 500
      ) {
        this.#d.ctx.logger.warn(
          { err: error, delivery: delivery.id },
          'delivery rejected',
        )
        this.#update(delivery.id, { state: 'failed' })
      } else {
        const delay = Math.min(
          MIN_BACKOFF * 2 ** delivery.failures,
          MAX_BACKOFF,
        )
        this.#d.ctx.logger.warn(
          { err: error, delivery: delivery.id },
          'delivery failed',
        )
        this.#update(delivery.id, {
          failures: delivery.failures + 1,
          nextAt: new Date(this.#now() + delay),
        })
      }
    }
  }

  /**
   * Where a delivery's messages go: to the chat, replying to the message
   * that asked; progress and errors (`sender`) in a group to the asker
   * alone.
   */
  #target(delivery: Delivery, audience: 'sender' | 'chat'): TextTarget {
    const target = {
      chatId: delivery.chatId,
      replyTo: delivery.replyTo ?? undefined,
    }
    return audience === 'sender' && delivery.group && delivery.receiverId
      ? { ...target, ephemeral: { receiverId: Number(delivery.receiverId) } }
      : target
  }

  /** The status or header message sent so far. */
  #current(delivery: Delivery): Sent | undefined {
    return delivery.messageId
      ? { id: delivery.messageId, ephemeral: delivery.ephemeral }
      : undefined
  }

  #sent(delivery: Delivery, sent: Sent | undefined) {
    const values = {
      messageId: sent?.id ?? null,
      ephemeral: sent?.ephemeral ?? false,
    }
    if (
      values.messageId === delivery.messageId &&
      values.ephemeral === delivery.ephemeral
    )
      return
    this.#update(delivery.id, values)
    Object.assign(delivery, values)
  }

  get #options(): SendOptions {
    return { logger: this.#d.ctx.logger }
  }

  /**
   * Show or update the status message: progress and errors, which in a
   * group only the asker sees. A bot that is not the group's admin may send
   * ephemeral messages only right after a button press or an ephemeral
   * command (Bot API 10.4); when Telegram refuses one, the asker's messages
   * of this delivery are dropped from then on, never shown to the group.
   */
  async #status(delivery: Delivery, rendered: Rendered): Promise<void> {
    if (delivery.group && (!delivery.receiverId || delivery.receiverRefused))
      return
    const { api } = this.#d
    const current = this.#current(delivery)
    const target = this.#target(delivery, 'sender')
    try {
      this.#sent(
        delivery,
        current
          ? await editText(api, target, current, rendered, this.#options)
          : await sendText(api, target, rendered, this.#options),
      )
    } catch (error) {
      if (!target.ephemeral || !isRefused(error)) throw error
      this.#d.ctx.logger.info(
        { delivery: delivery.id, description: description(error) },
        'telegram refused an ephemeral message; the asker’s messages are dropped',
      )
      this.#update(delivery.id, { receiverRefused: true })
      delivery.receiverRefused = true
    }
  }

  /**
   * A result everyone in the chat sees: it takes the place of a status
   * message the chat saw, or follows one only the asker saw.
   */
  async #publish(delivery: Delivery, rendered: Rendered): Promise<void> {
    const { api } = this.#d
    const current = this.#current(delivery)
    const target = this.#target(delivery, 'chat')
    if (current && !current.ephemeral) {
      this.#sent(
        delivery,
        await editText(api, target, current, rendered, this.#options),
      )
      return
    }
    if (current) {
      await deleteSent(api, this.#target(delivery, 'sender'), current)
      this.#sent(delivery, undefined)
    }
    this.#sent(delivery, await sendText(api, target, rendered, this.#options))
  }

  /** A submission's message. Returns whether to come back later. */
  async #deliver(delivery: Delivery): Promise<boolean> {
    const { db } = this.#d.ctx
    const { miniApp } = this.#d
    const submissionId = delivery.ref
    const row = db
      .select({
        submission: submissions,
        capture: captures,
        url: collections.url,
      })
      .from(submissions)
      .innerJoin(captures, eq(captures.id, submissions.captureId))
      .innerJoin(collections, eq(collections.id, captures.collectionId))
      .where(eq(submissions.id, submissionId))
      .get()
    if (!row) {
      // A profile named by its handle, still being identified.
      const pending = loadRequest(db, submissionId)
      if (pending?.state === 'pending') {
        await this.#status(delivery, {
          text: `正在识别账号…\n${pending.input}`,
          entities: [],
        })
        return true
      }
      if (pending)
        await this.#status(delivery, {
          text: `收藏失败\n输入：${pending.input}\n${pending.error}`,
          entities: [],
        })
      // Deleted meanwhile (e.g. delete all): nothing left to say.
      return false
    }
    const { submission, capture } = row
    if (capture.isCollection && submission.relatedState !== 'none') {
      const progress = collectionProgress(db, submission.id)
      const first = progress.pages[0]?.capture ?? capture
      const input: ProgressInput = {
        submissionId: submission.id,
        collectionId: first.collectionId,
        url: row.url,
        input: submission.input,
        rootState: first.state,
        rootError: first.error,
        total: progress.total,
        complete: progress.complete,
        partial: progress.partial,
        failed: progress.failed,
        known: progress.known,
        added: progress.added,
        updated: progress.updated,
        done: progress.done,
        stopped: progress.stopped,
        paused: readJobControl(db).paused,
        limited: rateLimitedMembers(
          db,
          progress.pages.map((page) => page.submission.id),
        ),
        pageError: progress.error === 'partial_pages',
        reasons: collectionReasons(db, progress.pages),
      }
      const options = {
        miniApp,
        platform: this.#d.ctx.platforms.nameOf(row.url),
      }
      const rendered = progressMessage(input, options)
      // In a private chat, one panel shows it all, edited in place.
      if (
        !delivery.group &&
        (await this.#panel(delivery, input, rendered, {
          ...options,
          pages: progress.pages.length,
        }))
      )
        return !progress.done
      // Its end, stopped or done, is the result; a failed first page is an
      // error, the asker's.
      const finished =
        (progress.done || progress.stopped) && first.state !== 'failed'
      await (finished ? this.#publish : this.#status).call(
        this,
        delivery,
        rendered,
      )
      return !progress.done
    }
    const record = startParam.record(submission.id)
    if (capture.state === 'queued' || capture.state === 'downloading') {
      const heading =
        capture.state === 'queued'
          ? `${waitLabel(captureWaits(db, [capture.id]).get(capture.id))}…`
          : '正在保存媒体…'
      await this.#status(delivery, {
        text: submission.input ? `${heading}\n${submission.input}` : heading,
        entities: [],
        keyboard: miniAppButton(miniApp, '在小程序查看进度', record),
      })
      return true
    }
    if (capture.state === 'failed') {
      await this.#status(delivery, {
        text: `收藏失败\n输入：${submission.input}\n${capture.error}`,
        entities: [],
        keyboard: miniAppButton(miniApp, '在小程序查看详情', record),
      })
      return false
    }
    await this.#final(
      delivery,
      getCaptureCollection(this.#d.ctx, capture.id),
      capture.state,
    )
    return false
  }

  /**
   * A paging capture's progress as one widget panel (private chats; Bot
   * API 10.4): sent once, in place of a text status message, then its chat
   * data edited at most every `WIDGET_EVERY` ms, at once when it ends. The
   * caption is the text clients without widgets show: edited when the
   * heading changes and at the end. False when there is no panel: Telegram
   * refused one (the text messages go on), or it is gone.
   */
  async #panel(
    delivery: Delivery,
    input: ProgressInput,
    rendered: Rendered,
    options: { miniApp?: string; platform?: string; pages: number },
  ): Promise<boolean> {
    if (delivery.widget === false) return false
    const { api } = this.#d
    const data = progressData(input, options)
    const text = caption(rendered.text)
    const heading = text.split('\n', 1)[0]!
    const ended = progressEnded(input)
    const now = this.#now()
    if (delivery.widget && delivery.messageId) {
      const last = this.#panels.get(delivery.id)
      if (!ended && last && now - last.at < WIDGET_EVERY) return true
      try {
        if (last?.data !== data)
          await quietly(
            api.editMessageWidgetData(delivery.chatId, delivery.messageId, {
              chat_data: data,
            }),
          )
        if (last?.heading !== heading || (ended && last.caption !== text))
          await quietly(
            api.editMessageCaption(delivery.chatId, delivery.messageId, {
              caption: text,
            }),
          )
      } catch (error) {
        // Deleted by its reader: a new panel below.
        if (!isRefused(error)) throw error
        this.#d.ctx.logger.info(
          { delivery: delivery.id, description: description(error) },
          'telegram widget panel gone; sending a new one',
        )
        this.#sent(delivery, undefined)
        return this.#panel(delivery, input, rendered, options)
      }
      this.#panels.set(delivery.id, { at: now, data, heading, caption: text })
      return true
    }
    let sent: { message_id: number }
    try {
      sent = await api.sendWidget(delivery.chatId, PROGRESS_HTML, {
        chat_data: data,
        caption: text,
        allow_queries: true,
      })
    } catch (error) {
      if (!isRefused(error)) throw error
      this.#d.ctx.logger.warn(
        { delivery: delivery.id, description: description(error) },
        'telegram refused a widget panel; sending text progress',
      )
      this.#update(delivery.id, { widget: false })
      delivery.widget = false
      return false
    }
    // The panel takes the place of a status message sent before it (a
    // profile named by handle is first identified).
    const status = this.#current(delivery)
    if (status)
      await deleteSent(api, this.#target(delivery, 'sender'), status).catch(
        () => {},
      )
    this.#update(delivery.id, { widget: true })
    delivery.widget = true
    this.#sent(delivery, { id: sent.message_id, ephemeral: false })
    this.#panels.set(delivery.id, { at: now, data, heading, caption: text })
    return true
  }

  /**
   * The collection itself, which everyone in the chat sees: one rich
   * message (media, text and buttons) where Telegram takes it; otherwise
   * media first, then the text, resumable by part.
   */
  async #final(
    delivery: Delivery,
    collection: Parameters<typeof collectionMessage>[0],
    state: string,
  ): Promise<void> {
    const message = collectionMessage(collection, state, {
      miniApp: this.#d.miniApp,
      platform: this.#d.ctx.platforms.nameOf(collection.url),
    })
    const { keyboard } = message
    const assets = messageAssets(collection)
    const parts: Part[] = deliveryParts(
      message.text,
      message.entities as MessageEntity[],
      assets,
    )
    const target = this.#target(delivery, 'chat')
    const api = this.#d.api
    const options = this.#options
    const status = this.#current(delivery)
    let header = delivery.messageId
    const progress = delivery.progress
    if (progress === 0 && status?.ephemeral) {
      // The asker's progress goes; the result is everyone's.
      await deleteSent(api, this.#target(delivery, 'sender'), status)
      this.#sent(delivery, undefined)
      header = null
    }
    const rich = progress === 0 && (await this.#rich(delivery, message, assets))
    if (rich === 'sent') return
    if (progress === 0 && parts[0]?.kind === 'media' && header) {
      // The album goes below the user's link, so the status message goes.
      await deleteSent(api, target, { id: header, ephemeral: false })
      this.#sent(delivery, undefined)
      header = null
    }
    // Telegram refused the rich message: plain from here on.
    if (rich === 'refused') options.rich = false
    // The header is the first part with text; its message gets the keyboard.
    const headerIndex = parts.findIndex(
      (p) =>
        p.kind === 'text' ||
        (p.kind === 'media' && p.assets.length === 1 && !!p.caption),
    )
    for (let i = progress; i < parts.length; i++) {
      const part = parts[i]!
      if (part.kind === 'media') {
        if (part.assets.length === 1) {
          const sent = await this.#d.media.sendItem(target, part.assets[0]!, {
            text: part.caption,
            entities: part.entities,
          })
          if (i === headerIndex) header = sent.message_id
        } else {
          await this.#d.media.sendAlbum(target, part.assets)
        }
      } else if (part.kind === 'buttons') {
        if (header)
          try {
            await api.editMessageReplyMarkup(delivery.chatId, header, {
              reply_markup: { inline_keyboard: keyboard },
            })
          } catch (error) {
            if (!description(error).includes('message is not modified'))
              throw error
          }
      } else if (i === headerIndex) {
        const rendered = { text: part.text, entities: part.entities, keyboard }
        header = (
          header && i === 0
            ? await editText(
                api,
                target,
                { id: header, ephemeral: false },
                rendered,
                options,
              )
            : await sendText(api, target, rendered, options)
        ).id
      } else {
        await sendText(
          api,
          target,
          { text: part.text, entities: part.entities },
          options,
        )
      }
      this.#update(delivery.id, {
        progress: i + 1,
        messageId: header,
        ephemeral: false,
      })
    }
  }

  /**
   * The whole result as one rich message: its media (one, or a collage of
   * up to ten photos and videos), text and buttons. A text-only one takes
   * the place of the status message the chat saw. `unfit` when it does not
   * fit one, `refused` when Telegram refused it: the parts follow then.
   */
  async #rich(
    delivery: Delivery,
    message: ReturnType<typeof collectionMessage>,
    assets: ReturnType<typeof messageAssets>,
  ): Promise<'sent' | 'unfit' | 'refused'> {
    const { api } = this.#d
    const sendable = sendableAssets(assets)
    const media = sendable.assets.length
      ? this.#d.media.richMedia(sendable.assets)
      : undefined
    if ((sendable.assets.length && !media) || message.text.length > RICH_TEXT)
      return 'unfit'
    const sections = [
      ...message.sections!,
      ...Array.from({ length: sendable.oversized }, () => ({
        text: OVERSIZED,
      })),
    ]
    const rich = richMessage(sections, message.keyboard, media?.block)
    const target = this.#target(delivery, 'chat')
    const status = this.#current(delivery)
    try {
      if (status && !media && (await this.#editRich(delivery, status, rich)))
        return this.#richDone(delivery)
      if (status) {
        // The media go below the user's link, so the status message goes.
        await deleteSent(api, target, status)
        this.#sent(delivery, undefined)
      }
      const sent = await api.sendRichMessage(
        delivery.chatId,
        rich,
        replyParameters(target),
      )
      media?.learn(sent)
      this.#sent(delivery, { id: sent.message_id, ephemeral: false })
      return this.#richDone(delivery)
    } catch (error) {
      if (!isRefused(error)) throw error
      this.#d.ctx.logger.warn(
        { delivery: delivery.id, description: description(error) },
        'telegram refused a rich result; sending it in parts',
      )
      return 'refused'
    }
  }

  /** Edit the status message into the result; false if it is gone. */
  async #editRich(
    delivery: Delivery,
    status: Sent,
    rich: ReturnType<typeof richMessage>,
  ): Promise<boolean> {
    try {
      await this.#d.api.editMessageText(delivery.chatId, status.id, rich, {
        reply_markup: { inline_keyboard: [] },
      })
      return true
    } catch (error) {
      if (unchanged(error)) return true
      if (!gone(error)) throw error
      this.#sent(delivery, undefined)
      return false
    }
  }

  #richDone(delivery: Delivery): 'sent' {
    // Nothing left to send, should the delivery run again.
    this.#update(delivery.id, { progress: Number.MAX_SAFE_INTEGER })
    return 'sent'
  }
}
