import { Hono } from 'hono'
import * as v from 'valibot'
import {
  alertThresholds,
  billingAnchor,
  setAlertThresholds,
  setBillingAnchor,
  STORAGE_ALERTS,
  validAnchor,
  type AlertName,
} from '#usage/alerts.ts'
import { inline } from './offload.ts'
import { json, query, type Env } from './validate.ts'
import type { StorageUsage } from '#usage/storage.ts'

const threshold = (name: AlertName) =>
  v.optional(
    v.pipe(
      v.number(),
      v.minValue(STORAGE_ALERTS[name].min),
      v.maxValue(STORAGE_ALERTS[name].max),
    ),
  )

/** Settings -> Admin Panel -> Storage Usage. */
export function storageRoutes(storage: StorageUsage | undefined) {
  return (
    new Hono<Env>()
      // Analytics fetched and kept in this process, read here.
      .get(
        '/',
        inline,
        query(v.object({ refresh: v.optional(v.literal('1')) })),
        async (c) => {
          if (!storage) return c.json({ error: '服务器未提供存储用量' }, 404)
          return c.json(await storage.report(!!c.req.valid('query').refresh))
        },
      )
      // The web process only records the request; the worker reads dbstat.
      .post('/composition', (c) => {
        if (!storage) return c.json({ error: '服务器未提供存储用量' }, 404)
        return c.json(storage.requestComposition())
      })
      .put(
        '/alerts',
        json(
          v.strictObject({
            cost_usd: threshold('cost_usd'),
            free_disk_gb: threshold('free_disk_gb'),
            db_gb: threshold('db_gb'),
            ops_percent: threshold('ops_percent'),
          }),
        ),
        (c) => {
          if (!storage) return c.json({ error: '服务器未提供存储用量' }, 404)
          const { db } = storage
          setAlertThresholds(db, c.req.valid('json'))
          return c.json(alertThresholds(db))
        },
      )
      // The day a billing cycle started, or null to go back to the calendar
      // month.
      .put(
        '/billing',
        json(
          v.strictObject({
            anchor: v.nullable(
              v.pipe(
                v.string(),
                v.check(validAnchor, '起始日应为 YYYY-MM-DD，2022年起'),
              ),
            ),
          }),
        ),
        (c) => {
          if (!storage) return c.json({ error: '服务器未提供存储用量' }, 404)
          const { db } = storage
          setBillingAnchor(db, c.req.valid('json').anchor)
          return c.json({ anchor: billingAnchor(db) })
        },
      )
  )
}
