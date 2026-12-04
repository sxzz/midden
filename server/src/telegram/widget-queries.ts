import { and, eq } from 'drizzle-orm'
import { ownRecord } from '#capture/owners.ts'
import { stopCollection } from '#capture/related.ts'
import { retryRecordFailed } from '#capture/retries.ts'
import { telegramDeliveries } from '#db/schema.ts'
import { isAppError } from '#errors.ts'
import { principalOf, type CommandContext, type Sender } from './commands.ts'
import { enqueueDelivery } from './delivery.ts'
import { offsetOf, usageData } from './widgets.ts'

// The requests of the bot's widgets (`TelegramWidget.request`, a
// `widget_query`), answered with JSON of at most 1024 bytes: `m`, what was
// done, or `e`, why not; the /usage panel's figures.

export interface WidgetAsk {
  chatId: string
  /** The message with the widget that asked. */
  messageId: number
  data: string
}

const FAILED = JSON.stringify({ e: '操作失败。' })

/**
 * Answer a widget's request, for the admin or a bound user: fresh /usage
 * figures (`u:<offset>`), or stopping or retrying the failures of the
 * capture whose progress panel asked — their own, as the stop button and
 * the web's retry are.
 */
export function widgetAnswer(
  c: CommandContext,
  sender: Sender,
  ask: WidgetAsk,
): string {
  const { ctx } = c
  const now = (c.now ?? Date.now)()
  try {
    if (ask.data.startsWith('u:'))
      return usageData(ctx.db, offsetOf(ask.data.slice(2)), now)
    if (ask.data !== 'stop' && ask.data !== 'retry') return FAILED
    const delivery = ctx.db
      .select()
      .from(telegramDeliveries)
      .where(
        and(
          eq(telegramDeliveries.chatId, ask.chatId),
          eq(telegramDeliveries.messageId, ask.messageId),
          eq(telegramDeliveries.widget, true),
        ),
      )
      .get()
    if (!delivery) return FAILED
    ownRecord(ctx.db, principalOf(sender), delivery.ref, 'write')
    let answer: string
    if (ask.data === 'stop') {
      stopCollection(ctx, delivery.ref)
      answer = '已中止。'
    } else {
      const count = retryRecordFailed(ctx, delivery.ref)
      answer = count ? `已重新采集 ${count} 项。` : '没有可以重试的项。'
    }
    // The panel follows at once.
    enqueueDelivery(ctx, { ref: delivery.ref, chatId: delivery.chatId })
    return JSON.stringify({ m: answer })
  } catch (error) {
    if (!isAppError(error))
      ctx.logger.error({ err: error }, 'widget request failed')
    return FAILED
  }
}
