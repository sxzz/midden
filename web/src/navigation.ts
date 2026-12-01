import { appPath } from './app-path'
import { host } from './host'
import { shareSlug } from './share'
import {
  backInTab,
  backIsHistory,
  backPath,
  stepBack,
  stepPending,
} from './tab-state'
import { tabOf, tabRoute } from './tabbar'
import type {
  RouteLocationRaw,
  Router,
  RouteRecordNameGeneric,
} from 'vue-router'

/**
 * The start: what a public link opens, or the root of the tab the page
 * (`from`) belongs to, the library by default.
 */
export function homeRoute(from?: RouteRecordNameGeneric): RouteLocationRaw {
  if (shareSlug.value)
    return { name: 'share', params: { slug: shareSlug.value } }
  const tab = tabOf(from)
  return tab ? tabRoute(tab) : { name: 'collections' }
}

/**
 * Where Back leads (see `backPath`): the page before this one in its tab,
 * else the start.
 */
export function backRoute(router: Router): RouteLocationRaw {
  return backPath(router) ?? homeRoute(router.currentRoute?.value.name)
}

/**
 * The app's own Back (the header's, Telegram's back button, the edge swipe
 * in Telegram): inside a tab it follows the tab's own history and never
 * enters another tab (`backInTab`). Behind a public link, a step back
 * through history when that is where it leads, else the share's start in
 * this page's place. Pressed again while a step through history is still on
 * its way, it does nothing: where Back leads is known once that has arrived
 * (`stepPending`).
 */
export function goBack(router: Router) {
  if (stepPending(router) || backInTab(router)) return
  if (backIsHistory(router)) stepBack(router)
  else void router.replace(backRoute(router))
}

/**
 * Whether the Mini App runs this page. Telegram has no tabs to open a link
 * in, and a new browser window would not be signed in: every click
 * navigates here.
 */
export const inMiniApp = () => !!host()?.initData

/**
 * Whether a click on a link stays in this page: a plain left click, or any
 * click in the Mini App. A modified click (Cmd, Ctrl, Shift, Alt) or another
 * button is the browser's, to open a new tab or window.
 */
export function navigatesHere(event: MouseEvent) {
  if (inMiniApp()) return event.button === 0 || event.button === 1
  return (
    event.button === 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

/**
 * Open a route in a new tab, for what cannot be a link (a node drawn on a
 * canvas) when it is clicked the way a link opens in one: check
 * `navigatesHere` first.
 */
export function openInNewTab(router: Router, to: RouteLocationRaw) {
  window.open(router.resolve(to).href, '_blank', 'noopener')
}

/**
 * Route clicks on the app's own links (`/…`) through the router.
 * RouterLink already does this for itself; plain anchors with an address of
 * the app rely on it. Clicks the browser should open elsewhere are left alone, except in the
 * Mini App, where they navigate in place. Listen to both `click` and
 * `auxclick` (the middle button) on the document.
 */
export function followInternalLink(router: Router, event: MouseEvent) {
  if (event.defaultPrevented || !navigatesHere(event)) return
  const anchor =
    event.target instanceof Element ? event.target.closest('a') : null
  const href = anchor?.getAttribute('href')
  const path = href ? appPath(href) : undefined
  if (
    !anchor ||
    path === undefined ||
    anchor.hasAttribute('download') ||
    (anchor.target && anchor.target !== '_self')
  )
    return
  event.preventDefault()
  void router.push(path)
}
