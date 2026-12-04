import type { StorageChat } from './storage-chat.ts'

// Links into the web app and the Mini App. Every Mini App button is a plain
// link to the bot's Main Mini App (`t.me/<bot>?startapp=<param>`), so it
// shows in groups too; the web app reads the parameter (`start_param`) and
// opens what it names.

const LEADING_SLASH = /^\//
/** What `startapp` accepts. */
const START_PARAM = /^[\w-]{1,512}$/

/** What a Mini App link opens: the web app routes by the prefix. */
export const startParam = {
  /** A collection's page. */
  collection: (id: string) => `c_${id}`,
  /** A capture record's page (its progress, its details). */
  record: (id: string) => `r_${id}`,
  /** An invite, accepted in Telegram: it binds the account opening it. */
  invite: (token: string) => `i_${token}`,
  /** A user's bind link (Settings -> Login Methods). */
  bind: (token: string) => `b_${token}`,
}

/** The bot's Main Mini App, opening what `param` names, or its start. */
export function miniAppLink(username: string, param?: string): string {
  const base = `https://t.me/${username}`
  if (param === undefined) return `${base}?startapp`
  if (!START_PARAM.test(param)) throw new Error('invalid startapp parameter')
  return `${base}?startapp=${param}`
}

/** What the web process's HTTP API asks of the running bot. */
export interface BotLink {
  /** Its @username, once Telegram has said it. */
  username: () => string | undefined
  /** A Telegram account was bound or unbound: its commands follow it. */
  accountChanged: (telegramId: string) => void
  /**
   * The chat the admin names as the storage chat, once the bot can post
   * there (a `StorageChatError` otherwise); undefined while it isn't
   * running.
   */
  checkStorageChat?: (input: string) => Promise<StorageChat> | undefined
}

/**
 * The address of a route of the web app (`/settings/account`): a path
 * under the app's own (`WEB_APP_URL`), which keeps that address's query,
 * such as a cache-buster for the Mini App.
 */
export function appURL(webAppUrl: string, route: string): URL {
  const app = new URL(webAppUrl)
  const base = new URL(
    app.pathname.endsWith('/') ? app.pathname : `${app.pathname}/`,
    app,
  )
  const url = new URL(route.replace(LEADING_SLASH, ''), base)
  for (const [key, value] of app.searchParams)
    if (!url.searchParams.has(key)) url.searchParams.append(key, value)
  return url
}
