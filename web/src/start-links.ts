import { call, client } from './api'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

// The Mini App's links, for a page shown outside it (Telegram's in-app
// browser, host.ts's `telegramBrowser`): `t.me/<bot>?startapp=<param>`
// opens the Mini App there at once, with the start parameters
// `followStartParam` follows.

let bot: Promise<string | null> | undefined
/**
 * The bot's username (`GET /v1/auth/telegram`, which needs no sign-in);
 * null without a running bot, or when the server cannot be asked. Asked
 * once a page.
 */
export function miniAppBot(): Promise<string | null> {
  bot ??= call(client.auth.telegram.$get()).then(
    (answer) => answer?.bot ?? null,
    () => null,
  )
  return bot
}

/** Forget the answer (tests). */
export function forgetMiniAppBot() {
  bot = undefined
}

/**
 * The Mini App's link to the page at `route`: a collection's pages open
 * the collection (`c_`), a capture record itself (`r_`); any other page,
 * the Mini App's first page (`startapp` with no parameter).
 */
export function miniAppLink(
  name: string,
  route: Pick<RouteLocationNormalizedLoaded, 'name' | 'params'>,
): string {
  const id = typeof route.params.id === 'string' ? route.params.id : undefined
  const routeName = typeof route.name === 'string' ? route.name : ''
  const param = id
    ? routeName === 'collection' || routeName.startsWith('collection-')
      ? `c_${id}`
      : routeName === 'capture'
        ? `r_${id}`
        : ''
    : ''
  return `https://t.me/${name}?startapp${param ? `=${param}` : ''}`
}
