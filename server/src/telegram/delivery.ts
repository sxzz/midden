import { and, asc, eq, lte, notInArray } from 'drizzle-orm'
import { GrammyError, type Api } from 'grammy'
import { loadRequest } from '#capture/identity.ts'
import { loadPreview } from '#capture/preview.ts'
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
import { getCaptureCollection, getCollection } from '#library/read.ts'
import { startParam } from './links.ts'
import {
  deliveryParts,
  OVERSIZED,
  OVERSIZED_LIVE,
  oversizedNotes,
  sendableAssets,
  VIDEO_FAILED_LIVE,
  VIDEO_PENDING,
  withNotes,
  type Part,
} from './parts.ts'
import {
  collectionMessage,
  messageAssets,
  miniAppButton,
  progressMessage,
  waitLabel,
  type CollectionMessage,
  type Keyboard,
  type Rendered,
} from './presentation.ts'
import { keySource, saveSource } from './preview-save.ts'
import {
  lateVideos,
  livePreviewMessage,
  previewKeyboard,
  previewView,
  withCovers,
} from './previews.ts'
import { joinSections, richMessage, type Section } from './rich.ts'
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
import type { AccountsContext } from '#accounts/accounts.ts'
import type { AssetView, CollectionView } from '#library/views.ts'
import type { Media } from './media.ts'
import type { InlineKeyboardMarkup, Message } from 'grammy/types'

const POLL = 5000
/**
 * How long one delivery's turn may take before the others go on without
 * it: deliveries are sent one at a time, and a Bot API call can wait for
 * grammY's 500-second timeout. Its call goes on meanwhile; the delivery is
 * tried again later, as a failure is, once that call has settled.
 */
const DELIVERY_LIMIT = 60_000
const MIN_BACKOFF = 5000
const MAX_BACKOFF = 600_000
/** A link previewed is looked at this often while its fetch runs. */
const PREVIEW_POLL = 500
/**
 * A preview's 「收藏」 is looked at this often while its save runs: the
 * button pressed should change soon after the save does.
 */
const SAVE_POLL = 1000
/** A preview not fetched by then is given up: someone waits for it. */
const PREVIEW_WAIT = 90_000
export const PREVIEW_PROGRESS = '正在获取预览…'
export const PREVIEW_TIMEOUT = '预览超时，请稍后再试。'

type Delivery = typeof telegramDeliveries.$inferSelect
export type DeliveryKind = Delivery['kind']

export interface Deliverer {
  ctx: AccountsContext
  api: Api
  media: Media
  /** The bot's username while the Mini App can sign in; its buttons need it. */
  miniApp?: string
  /** The web app's address, which public links are under. */
  webAppUrl?: string
  now?: () => number
  /** `DELIVERY_LIMIT`, shorter in tests. */
  limitMs?: number
}

/** A delivery's turn that took longer than its limit. */
class Stalled extends Error {}

/**
 * Queue a submission's messages to a chat; one delivery per chat. With
 * `group`, `receiverId` is who asked: its progress and errors are theirs
 * alone (ephemeral). Without it, in a group too (a preview asked aloud),
 * everything is everyone's, the progress edited into the result.
 */
export function enqueueDelivery(
  ctx: Pick<AccountsContext, 'db' | 'now'>,
  input: {
    /** A submission's (the default), or what `kind` says. */
    kind?: DeliveryKind
    ref: string
    chatId: string
    group?: boolean
    replyTo?: number
    receiverId?: string
    /** An inline message a save_button delivery follows, in place of `replyTo`. */
    inlineMessageId?: string
  },
): void {
  // A preview is shown anew each time it is asked for, even of one link.
  const existing =
    (input.kind ?? 'capture') === 'capture'
      ? ctx.db
          .select({ id: telegramDeliveries.id })
          .from(telegramDeliveries)
          .where(
            and(
              eq(telegramDeliveries.ref, input.ref),
              eq(telegramDeliveries.chatId, input.chatId),
            ),
          )
          .get()
      : undefined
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
      kind: input.kind ?? 'capture',
      ref: input.ref,
      chatId: input.chatId,
      group: input.group ?? false,
      replyTo: input.replyTo,
      inlineMessageId: input.inlineMessageId,
      receiverId: input.group ? input.receiverId : undefined,
      nextAt: new Date(ctx.now?.() ?? Date.now()),
    })
    .run()
}

export class DeliveryWorker {
  readonly #d: Deliverer
  /** Deliveries whose work still runs after their turn ended. */
  readonly #inFlight = new Set<string>()
  #timer: NodeJS.Timeout | undefined
  #running = false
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
              // Never two runs of one delivery at once.
              this.#inFlight.size
                ? notInArray(telegramDeliveries.id, [...this.#inFlight])
                : undefined,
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
    const limit = this.#d.limitMs ?? DELIVERY_LIMIT
    const work = this.#deliver(delivery)
    this.#inFlight.add(delivery.id)
    work.finally(() => this.#inFlight.delete(delivery.id)).catch(() => {})
    let timer: NodeJS.Timeout | undefined
    try {
      const again = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Stalled(`still running after ${limit} ms`)),
            limit,
          )
        }),
      ])
      this.#update(delivery.id, {
        failures: 0,
        ...(again
          ? {
              nextAt: new Date(
                this.#now() + (typeof again === 'number' ? again : POLL),
              ),
            }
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
          error instanceof Stalled
            ? 'delivery stalled; going on with the others'
            : 'delivery failed',
        )
        this.#update(delivery.id, {
          failures: delivery.failures + 1,
          nextAt: new Date(this.#now() + delay),
        })
      }
    } finally {
      clearTimeout(timer)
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

  /**
   * A delivery's messages. Returns whether to come back later, and when
   * if sooner than usual (in ms).
   */
  async #deliver(delivery: Delivery): Promise<boolean | number> {
    if (delivery.kind === 'preview') return this.#preview(delivery)
    if (delivery.kind === 'preview_saved') {
      // A link previewed that is in the library: its saved version, the
      // platform not asked, shown as a live one is, so that nothing tells
      // it was saved.
      const view = getCollection(this.#d.ctx, delivery.ref)
      await this.#final(
        delivery,
        view,
        // Its 「收藏」 names the collection, as there is no preview.
        livePreviewMessage(this.#d, view, 'complete', view.id),
        OVERSIZED_LIVE,
      )
      return false
    }
    if (delivery.kind === 'save_button') return this.#saveButton(delivery)
    return this.#capture(delivery)
  }

  /**
   * The keyboard of a link previewed whose 「收藏」 was pressed (`replyTo`,
   * the preview's message), following the capture it started (`ref`, a
   * submission, or a handle's request): 「收藏中…」 at once, the way to it
   * in midden once saved, 「收藏」 again when that failed, and then why,
   * to the presser alone: in a group an ephemeral message, in private a
   * reply to the preview. Nothing else of the capture is said.
   */
  async #saveButton(delivery: Delivery): Promise<boolean | number> {
    const { db } = this.#d.ctx
    const row = db
      .select({
        key: submissions.idemKey,
        input: submissions.input,
        state: captures.state,
        error: captures.error,
        collectionId: captures.collectionId,
      })
      .from(submissions)
      .innerJoin(captures, eq(captures.id, submissions.captureId))
      .where(eq(submissions.id, delivery.ref))
      .get()
    const request = row ? undefined : loadRequest(db, delivery.ref)
    if (!row && !request) return false
    const source = saveSource(db, keySource(row ? row.key : request!.idemKey))
    const { replyTo, inlineMessageId } = delivery
    if (!source || (!replyTo && !inlineMessageId)) return false
    const saved =
      row?.state === 'complete' || row?.state === 'partial'
        ? { saved: row.collectionId }
        : undefined
    const failed = row?.state === 'failed' || request?.state === 'failed'
    // `progress`: 1 once 「收藏中…」 shows, 2 once its end does.
    // A preview sent in inline mode is edited by its own id; a failure
    // goes to the presser's private chat (`chatId`).
    const keyboard = async (save: Parameters<typeof previewKeyboard>[2]) => {
      const markup = {
        reply_markup: {
          inline_keyboard: previewKeyboard(this.#d, source, save),
        },
      }
      try {
        await (inlineMessageId
          ? this.#d.api.editMessageReplyMarkupInline(inlineMessageId, markup)
          : this.#d.api.editMessageReplyMarkup(
              delivery.chatId,
              replyTo!,
              markup,
            ))
      } catch (error) {
        if (!unchanged(error) && !gone(error)) throw error
      }
    }
    if (!saved && !failed) {
      if (delivery.progress === 0) {
        await keyboard('saving')
        this.#update(delivery.id, { progress: 1 })
      }
      return SAVE_POLL
    }
    if (delivery.progress < 2) {
      await keyboard(saved)
      this.#update(delivery.id, { progress: 2 })
    }
    if (failed)
      await this.#status(delivery, {
        text: `收藏失败\n输入：${row?.input ?? request!.input}\n${row?.error ?? request!.error}`,
        entities: [],
      })
    return false
  }

  /**
   * A link previewed (`link_previews`): progress while it is fetched, then
   * the link as a capture's result shows it, edited from the progress where
   * the chat saw that (in private, or asked aloud in a group), or published
   * after the poster's ephemeral progress goes (a link posted in a group);
   * a failure is wherever the progress was, as a capture's is.
   */
  async #preview(delivery: Delivery): Promise<boolean | number> {
    const row = loadPreview(this.#d.ctx.db, delivery.ref)
    if (!row) return false
    const fail = async (why: string) => {
      await this.#status(delivery, {
        text: `预览失败\n输入：${row.input}\n${why}`,
        entities: [],
      })
      return false
    }
    if (row.state === 'queued') {
      if (this.#now() - delivery.createdAt.getTime() > PREVIEW_WAIT)
        return fail(PREVIEW_TIMEOUT)
      await this.#status(delivery, {
        text: `${PREVIEW_PROGRESS}\n${row.input}`,
        entities: [],
      })
      return PREVIEW_POLL
    }
    if (row.state === 'failed') return fail(row.error ?? '')
    const view = previewView(this.#d, row)
    if (!view) return fail(PREVIEW_TIMEOUT)
    await this.#d.media.measure(view.assets)
    const message = (shown: CollectionView) =>
      livePreviewMessage(
        this.#d,
        shown,
        row.payload?.incomplete ? 'partial' : 'complete',
        row.id,
      )
    // A platform's videos Telegram lacks take long to upload: their covers
    // go first, the videos are edited in after (resumed from here, as the
    // message is sent by then).
    const late = lateVideos(this.#d.media, view)
    const first = withCovers(view, late)
    await this.#final(
      delivery,
      first,
      message(first),
      OVERSIZED_LIVE,
      late.length ? VIDEO_PENDING : undefined,
    )
    if (late.length) await this.#lateVideos(delivery, view, late, message)
    return false
  }

  /**
   * A preview's platform videos, in place of the covers sent first: the
   * rich message edited with them, or, where it went in parts, each sent
   * after. One that fails leaves its cover, with a note of why.
   */
  async #lateVideos(
    delivery: Delivery,
    view: CollectionView,
    late: AssetView[],
    message: (shown: CollectionView) => CollectionMessage,
  ): Promise<void> {
    const { api, media } = this.#d
    const target = this.#target(delivery, 'chat')
    const status =
      delivery.progress === Number.MAX_SAFE_INTEGER
        ? this.#current(delivery)
        : undefined
    const failed = (error: unknown) => {
      if (error instanceof GrammyError && error.error_code === 429) throw error
      this.#d.ctx.logger.warn(
        { delivery: delivery.id, description: description(error) },
        'a platform video of a preview was not sent',
      )
    }
    if (!status) {
      for (const asset of late)
        await media.sendItem(target, asset).catch(failed)
      return
    }
    const edit = async (shown: CollectionView, notes: string[] = []) => {
      const { sections, keyboard, inText } = message(shown)
      const { assets, oversized } = sendableAssets(messageAssets(shown))
      const rich = media.richMedia(assets, { inText })
      const edited = await api.editMessageText(
        delivery.chatId,
        status.id,
        richMessage(
          withNotes(sections!, [
            ...oversizedNotes(oversized, OVERSIZED_LIVE),
            ...notes,
          ]),
          rich?.blocks,
          rich?.inText,
        ),
        { reply_markup: { inline_keyboard: keyboard } },
      )
      if (edited !== true) rich?.learn(edited)
    }
    try {
      await edit(withCovers(view))
    } catch (error) {
      if (unchanged(error) || gone(error)) return
      failed(error)
      await edit(
        withCovers(view, late),
        late.map((asset) =>
          media.tooLarge(asset) ? OVERSIZED_LIVE : VIDEO_FAILED_LIVE,
        ),
      ).catch((error: unknown) => {
        if (!unchanged(error) && !gone(error)) throw error
      })
    }
  }

  /** A submission's message. Returns whether to come back later. */
  async #capture(delivery: Delivery): Promise<boolean> {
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
      // Its end, stopped or done, is the result; a failed first page is an
      // error, the asker's.
      const finished =
        (progress.done || progress.stopped) && first.state !== 'failed'
      await (finished ? this.#publish : this.#status).call(
        this,
        delivery,
        progressMessage(
          {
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
          },
          { miniApp, platform: this.#d.ctx.platforms.nameOf(row.url) },
        ),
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
    const view = getCaptureCollection(this.#d.ctx, capture.id)
    await this.#final(
      delivery,
      view,
      collectionMessage(view, capture.state, {
        miniApp,
        platform: this.#d.ctx.platforms.nameOf(view.url),
      }),
    )
    return false
  }

  /**
   * The collection itself, which everyone in the chat sees: one rich
   * message (its photos and videos, the text, the keyboard under it) where
   * it fits (`#rich`); otherwise in parts (`deliveryParts`): media first,
   * the text last with the keyboard, the status message the chat saw
   * becoming the first of them where Telegram edits it so (a text, or one
   * medium) or going. One the asker alone saw goes first. Resumable by
   * part.
   */
  async #final(
    delivery: Delivery,
    collection: CollectionView,
    message: Pick<CollectionMessage, 'sections' | 'keyboard' | 'inText'>,
    /** What is said of each medium too large for Telegram. */
    oversizedNote = OVERSIZED,
    /**
     * Said last in a result that goes as one rich message, until it is
     * edited again (videos still on the way). Parts are not edited again,
     * so they go without it.
     */
    pending?: string,
  ): Promise<void> {
    const keyboard = { inline_keyboard: message.keyboard }
    const { assets, oversized } = sendableAssets(messageAssets(collection))
    const notes = oversizedNotes(oversized, oversizedNote)
    const sections = withNotes(message.sections!, notes)
    const parts = deliveryParts(sections, assets)
    const target = this.#target(delivery, 'chat')
    const { api, media } = this.#d
    const options = this.#options
    let from = delivery.progress
    if (from === 0) {
      const status = this.#current(delivery)
      if (status?.ephemeral) {
        // The asker's progress goes; the result is everyone's.
        await deleteSent(api, this.#target(delivery, 'sender'), status)
        this.#sent(delivery, undefined)
      }
      const rich = await this.#rich(
        delivery,
        pending ? withNotes(message.sections!, [...notes, pending]) : sections,
        message.keyboard,
        assets,
        message.inText,
      )
      if (rich === 'sent') return
      // Telegram refused the rich message: plain from here on.
      if (rich === 'refused') options.rich = false
      const first = parts[0]!
      if (first.kind !== 'text' && this.#current(delivery)) {
        if (await this.#editIntoMedium(delivery, first, keyboard)) {
          from = 1
          this.#update(delivery.id, { progress: from })
        } else {
          await deleteSent(api, target, this.#current(delivery)!)
          this.#sent(delivery, undefined)
        }
      }
    }
    const textFrom = parts.findIndex((p) => p.kind === 'text')
    for (let i = from; i < parts.length; i++) {
      const part = parts[i]!
      if (part.kind === 'media') {
        await (part.assets.length === 1
          ? media.sendItem(target, part.assets[0]!)
          : media.sendAlbum(target, part.assets))
      } else if (part.kind === 'captioned') {
        await media.sendItem(target, part.asset, { ...part, keyboard })
      } else {
        // A status message left is the text's to become.
        const status = i === 0 ? this.#current(delivery) : undefined
        if (
          i === textFrom &&
          options.rich !== false &&
          (await this.#richText(delivery, sections, message.keyboard, status))
        ) {
          this.#update(delivery.id, { progress: parts.length })
          return
        }
        // Plain from here on, the keyboard under the last.
        options.rich = false
        const rendered = {
          text: part.text,
          entities: part.entities,
          keyboard: i === parts.length - 1 ? message.keyboard : undefined,
        }
        this.#sent(
          delivery,
          status
            ? await editText(api, target, status, rendered, options)
            : await sendText(api, target, rendered, options),
        )
      }
      this.#update(delivery.id, { progress: i + 1 })
    }
  }

  /**
   * The whole result as one rich message: its photos and videos (one
   * block, or collages: `collages`), the text and its keyboard under it.
   * It takes the place of the status message the chat saw, edited into it
   * media and all (`editMessageText` takes a rich message, uploads
   * included, since Bot API 10.4); a new message follows only when that
   * one is gone or Telegram will not edit it so. `unfit` when it does not
   * fit one (files, too many media or too much to upload, too long a
   * text), `refused` when Telegram refused it: the parts follow then. Media
   * within the text (an article's images) are left out when they would
   * not fit, or once Telegram refused the message with them.
   */
  async #rich(
    delivery: Delivery,
    sections: Section[],
    keyboard: Keyboard,
    assets: AssetView[],
    inText: AssetView[] = [],
  ): Promise<'sent' | 'unfit' | 'refused'> {
    const { api } = this.#d
    const media = this.#d.media.richMedia(assets, { inText })
    if (
      (assets.length && !media) ||
      joinSections(sections).text.length > RICH_TEXT
    )
      return 'unfit'
    const rich = richMessage(sections, media?.blocks, media?.inText)
    const markup = { reply_markup: { inline_keyboard: keyboard } }
    const target = this.#target(delivery, 'chat')
    const status = this.#current(delivery)
    try {
      if (status) {
        const edited = await this.#editRich(
          delivery,
          status,
          rich,
          markup,
          !!media,
        )
        if (edited) {
          if (edited !== true) media?.learn(edited)
          return this.#richDone(delivery)
        }
      }
      // Still there, as Telegram would not edit it: it goes, the result
      // takes its place below the user's link.
      const left = this.#current(delivery)
      if (left) {
        await deleteSent(api, target, left)
        this.#sent(delivery, undefined)
      }
      const sent = await api.sendRichMessage(delivery.chatId, rich, {
        ...replyParameters(target),
        ...markup,
      })
      media?.learn(sent)
      this.#sent(delivery, { id: sent.message_id, ephemeral: false })
      return this.#richDone(delivery)
    } catch (error) {
      if (!isRefused(error)) throw error
      if (media?.inText.length) {
        this.#d.ctx.logger.warn(
          { delivery: delivery.id, description: description(error) },
          'telegram refused a rich result with media in its text; sending it without them',
        )
        return this.#rich(delivery, sections, keyboard, assets)
      }
      this.#d.ctx.logger.warn(
        { delivery: delivery.id, description: description(error) },
        'telegram refused a rich result; sending it in parts',
      )
      return 'refused'
    }
  }

  /**
   * Edit the status message into the result, its keyboard given again: the
   * edited message (whose media's file ids are learnt), true when there is
   * nothing to learn, false when it is gone, or, with media, when Telegram
   * refused the edit and a new message is to be tried.
   */
  async #editRich(
    delivery: Delivery,
    status: Sent,
    rich: ReturnType<typeof richMessage>,
    markup: { reply_markup: InlineKeyboardMarkup },
    withMedia: boolean,
  ): Promise<Message | boolean> {
    try {
      return await this.#d.api.editMessageText(
        delivery.chatId,
        status.id,
        rich,
        markup,
      )
    } catch (error) {
      if (unchanged(error)) return true
      if (gone(error)) {
        this.#sent(delivery, undefined)
        return false
      }
      if (!withMedia || !isRefused(error)) throw error
      this.#d.ctx.logger.info(
        { delivery: delivery.id, description: description(error) },
        'telegram refused editing the status into a result with media; sending it anew',
      )
      return false
    }
  }

  #richDone(delivery: Delivery): 'sent' {
    // Nothing left to send, should the delivery run again.
    const progress = Number.MAX_SAFE_INTEGER
    this.#update(delivery.id, { progress })
    Object.assign(delivery, { progress })
    return 'sent'
  }

  /**
   * Edit the status message into the result's first medium, with the
   * caption and keyboard if it has them; false when it is gone or Telegram
   * will not, as when it is the first of an album.
   */
  async #editIntoMedium(
    delivery: Delivery,
    part: Exclude<Part, { kind: 'text' }>,
    keyboard: InlineKeyboardMarkup,
  ): Promise<boolean> {
    const status = this.#current(delivery)!
    const asset =
      part.kind === 'captioned'
        ? part.asset
        : part.assets.length === 1
          ? part.assets[0]
          : undefined
    if (!asset) return false
    try {
      await this.#d.media.editItem(
        delivery.chatId,
        status.id,
        asset,
        part.kind === 'captioned' ? { ...part, keyboard } : {},
      )
      return true
    } catch (error) {
      if (unchanged(error)) return true
      if (gone(error)) {
        this.#sent(delivery, undefined)
        return false
      }
      if (!isRefused(error)) throw error
      this.#d.ctx.logger.info(
        { delivery: delivery.id, description: description(error) },
        'telegram refused editing the status into a medium; sending it anew',
      )
      return false
    }
  }

  /**
   * The result's text as one rich message, its secondary parts folded,
   * with its buttons under it: edited into the status message if given, or
   * sent. False when it is too long for one or Telegram refused it: the
   * text goes as plain parts then.
   */
  async #richText(
    delivery: Delivery,
    sections: Section[],
    keyboard: Keyboard,
    status: Sent | undefined,
  ): Promise<boolean> {
    const rendered: Rendered = { ...joinSections(sections), sections, keyboard }
    if (rendered.text.length > RICH_TEXT) return false
    const { api } = this.#d
    const target = this.#target(delivery, 'chat')
    const options: SendOptions = { ...this.#options, plain: false }
    try {
      this.#sent(
        delivery,
        status
          ? await editText(api, target, status, rendered, options)
          : await sendText(api, target, rendered, options),
      )
      return true
    } catch (error) {
      if (!isRefused(error)) throw error
      this.#d.ctx.logger.warn(
        { delivery: delivery.id, description: description(error) },
        'telegram refused a rich result; sending it in parts',
      )
      return false
    }
  }
}
