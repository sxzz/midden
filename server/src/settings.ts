import { eq } from 'drizzle-orm'
import { settings } from '#db/schema.ts'
import type { Database } from '#db/client.ts'

export function readSetting(db: Database, key: string): string | undefined {
  return db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .get()?.value
}

export function writeSetting(db: Database, key: string, value: string): void {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run()
}

export function deleteSetting(db: Database, key: string): void {
  db.delete(settings).where(eq(settings.key, key)).run()
}

/**
 * Minutes without a Litestream heartbeat before the owner is told. Litestream
 * sends one every 5 minutes (litestream.yml); below that, a healthy backup
 * is reported too, which only makes sense when testing.
 */
export const HEARTBEAT_TIMEOUT = {
  key: 'litestream_timeout_minutes',
  default: 20,
  min: 1,
  max: 1440,
}

export function heartbeatTimeoutMinutes(db: Database): number {
  const stored = Number(readSetting(db, HEARTBEAT_TIMEOUT.key))
  return Number.isInteger(stored) && stored >= HEARTBEAT_TIMEOUT.min
    ? stored
    : HEARTBEAT_TIMEOUT.default
}

export function setHeartbeatTimeoutMinutes(
  db: Database,
  minutes: number,
): void {
  writeSetting(db, HEARTBEAT_TIMEOUT.key, String(minutes))
}

/**
 * The Telegram application capture accounts sign in as: the `api_id` and
 * `api_hash` of my.telegram.org. Set in the admin panel, not by the
 * environment; they are an application's public identity, so they are kept
 * as entered. Each may be saved by itself; there is an application only
 * once both are.
 */
export interface TelegramApp {
  apiId: number
  apiHash: string
}

const API_ID_KEY = 'telegram_api_id'
const API_HASH_KEY = 'telegram_api_hash'
/** An `api_id` is a positive 32-bit integer. */
export const TELEGRAM_API_ID_MAX = 2_147_483_647
/** An `api_hash` is 32 hexadecimal digits. */
export const TELEGRAM_API_HASH = /^[0-9a-f]{32}$/i

/** What the admin entered of the application, each part as saved. */
export function telegramAppSettings(db: Database): {
  apiId: number | null
  apiHash: string | null
} {
  const id = Number(readSetting(db, API_ID_KEY))
  const hash = readSetting(db, API_HASH_KEY)
  return {
    apiId: Number.isInteger(id) && id > 0 ? id : null,
    apiHash: hash && TELEGRAM_API_HASH.test(hash) ? hash : null,
  }
}

/** The application, when both of its parts are set. */
export function telegramApp(db: Database): TelegramApp | undefined {
  const { apiId, apiHash } = telegramAppSettings(db)
  return apiId && apiHash ? { apiId, apiHash } : undefined
}

/** Save the parts given; null clears one. */
export function setTelegramApp(
  db: Database,
  app: { apiId?: number | null; apiHash?: string | null },
): void {
  const save = (key: string, value: string | null | undefined) => {
    if (value === undefined) return
    if (value === null) db.delete(settings).where(eq(settings.key, key)).run()
    else writeSetting(db, key, value)
  }
  save(API_ID_KEY, app.apiId == null ? app.apiId : String(app.apiId))
  save(API_HASH_KEY, app.apiHash?.toLowerCase() ?? app.apiHash)
}

/** What to do where Telegram capture needs the application and has none. */
export const TELEGRAM_APP_MISSING =
  '还没有配置 Telegram 应用：请在「设置 → 管理员面板 → Telegram」填写 api_id 与 api_hash'
