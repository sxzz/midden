import { shallowRef } from 'vue'
import { host } from './host'
import { isTabRoot, tabOf, tabs, type Tab } from './tabbar'
import { viewerShown, viewerToReopen } from './viewer-restore'
import type {
  RouteLocationNormalized,
  RouteLocationRaw,
  Router,
} from 'vue-router'

/**
 * Each tab of the bottom bar keeps its own history, as X's do: the
 * browser's history holds only the open tab's pages, so going back, via Back
 * or by the browser or the phone's swipe, steps through that tab alone and,
 * from its first page, leaves the app rather than enter another tab.
 * Switching tabs swaps the browser's entries for the other tab's (`switchTab`),
 * and switching back returns to the page it was left on, at the same scroll.
 * A page opened from a tab stays in it, whichever tab its route would light
 * on its own; only a link to another tab's root switches to that tab.
 */
export interface Entry {
  path: string
  /** The media item the viewer showed when the page was left. */
  viewer?: string
}
export interface TabState {
  /** The tab's root as last shown, with its filters. */
  root: string
  /**
   * The tab's history entries, oldest first, ending with the one shown or
   * left on. Each one's Back leads to the one before it.
   */
  stack: Entry[]
  /** How far the last page was scrolled when it was left. */
  scroll: number
}
export type TabStates = Record<Tab, TabState>

/** A switch writes back no more than this many of a tab's entries. */
const DEPTH = 30

export function emptyStates(): TabStates {
  return Object.fromEntries(
    tabs.map((tab) => [
      tab.value,
      { root: tab.path, stack: [{ path: tab.path }], scroll: 0 },
    ]),
  ) as TabStates
}

/**
 * The tab states once `path` shows as the tab's entry at `depth`: a new
 * page pushed, one replaced, or one gone back or forward to. The entries
 * after it go; the same page at the same place keeps what it kept.
 */
export function enter(
  states: TabStates,
  tab: Tab,
  depth: number,
  path: string,
  root = false,
): TabStates {
  const state = states[tab]
  const at = Math.min(depth, state.stack.length)
  const same = state.stack[at]?.path === path
  const top = state.stack.at(-1)
  const stack = [
    ...state.stack.slice(0, at),
    same ? state.stack[at]! : { path },
  ]
  return {
    ...states,
    [tab]: {
      root: root ? path : state.root,
      stack,
      scroll: same && at === state.stack.length - 1 && top ? state.scroll : 0,
    },
  }
}

/**
 * Record how the page a tab shows was left: its scroll, and the viewer
 * open over it, if any.
 */
export function leave(
  states: TabStates,
  tab: Tab,
  path: string,
  scroll: number,
  viewer?: string,
): TabStates {
  const state = states[tab]
  const top = state.stack.at(-1)
  if (top?.path !== path) return states
  if (state.scroll === scroll && top.viewer === viewer) return states
  const entry: Entry = viewer ? { path, viewer } : { path }
  return {
    ...states,
    [tab]: { ...state, stack: [...state.stack.slice(0, -1), entry], scroll },
  }
}

/** Forget pages that no longer exist, such as a deleted collection's. */
export function forget(
  states: TabStates,
  gone: (path: string) => boolean,
): TabStates {
  let next = states
  for (const tab of tabs) {
    const state = states[tab.value]
    const stack = state.stack.filter((entry) => !gone(entry.path))
    if (stack.length === state.stack.length) continue
    const root = gone(state.root) ? tab.path : state.root
    next = {
      ...next,
      [tab.value]: {
        root,
        stack: stack.length ? stack : [{ path: root }],
        scroll: stack.at(-1) === state.stack.at(-1) ? state.scroll : 0,
      },
    }
  }
  return next
}

/** Where Back on a tab's last page leads: the page before it, or the root. */
export function backTarget(states: TabStates, tab: Tab) {
  const { stack, root } = states[tab]
  return stack.length > 1 ? stack.at(-2)!.path : root
}

/** The page a tab was left on. */
export function lastPage(states: TabStates, tab: Tab) {
  return states[tab].stack.at(-1)!.path
}

/** The scroll to restore for `path`, if it is where its tab was left. */
export function leftScroll(states: TabStates, tab: Tab, path: string) {
  return lastPage(states, tab) === path ? states[tab].scroll : undefined
}

// Kept for the browser tab's session: a reload returns to the same places,
// a new window starts over.
const KEY = 'midden.tabs'

interface Saved {
  tabs: TabStates
  /** Which writing of the browser's history its entries are from. */
  epoch: number
}

const isEntry = (value: unknown): value is Entry =>
  !!value &&
  typeof (value as Entry).path === 'string' &&
  ['string', 'undefined'].includes(typeof (value as Entry).viewer)

export function readStates(): Saved {
  const states = emptyStates()
  let epoch = 0
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {
      tabs?: Record<string, Partial<TabState>>
      epoch?: unknown
    } | null
    if (typeof saved?.epoch === 'number') epoch = saved.epoch
    for (const tab of tabs) {
      const value = saved?.tabs?.[tab.value]
      if (
        typeof value?.root === 'string' &&
        Array.isArray(value.stack) &&
        value.stack.length &&
        value.stack.every(isEntry) &&
        typeof value.scroll === 'number'
      )
        states[tab.value] = {
          root: value.root,
          stack: value.stack,
          scroll: value.scroll,
        }
    }
  } catch {
    // Unreadable or off: every tab starts at its root.
  }
  return { tabs: states, epoch }
}

const saved = readStates()
export const tabStates = shallowRef<TabStates>(saved.tabs)
let epoch = saved.epoch

function update(next: TabStates) {
  if (next === tabStates.value) return
  tabStates.value = next
  write()
}

function write() {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ tabs: tabStates.value, epoch } satisfies Saved),
    )
  } catch {
    // Storage can be off; the tabs are then remembered until a reload.
  }
}

/** The tab shown, which the bar lights; none on a public or setup page. */
export const activeTab = shallowRef<Tab>()

/**
 * Where the shown entry sits in its tab's history, kept in the entry's own
 * state so that going back or forward, or a reload, knows it.
 */
interface TabEntry {
  tab: Tab
  depth: number
  epoch: number
}
const ENTRY = 'tabEntry'

function entryOf(state: Record<string, unknown>): TabEntry | undefined {
  const value = state[ENTRY] as Partial<TabEntry> | undefined
  if (
    value &&
    tabs.some((tab) => tab.value === value.tab) &&
    typeof value.depth === 'number' &&
    typeof value.epoch === 'number'
  )
    return value as TabEntry
  return undefined
}

/** The shown entry's place in its tab's history. */
let depth = 0

/** The history entry state of an explicit tab reset. */
export const RESET_STATE = { tabReset: true }

/** A newly pushed page or a reset tab starts at the top, even if cached. */
let topOnArrival = false
export const startsAtTop = () => topOnArrival

/**
 * Where Back leads from the page shown: the page before it in its tab, or
 * the tab's root when it is the tab's first. Behind a public link, the page
 * before it in history while that is the share's, else none (the share's
 * first page, see `homeRoute`).
 */
/** What may follow a share's address in one of its pages: nothing or `/?#`. */
const AFTER_SLUG = /^(?:[/?#]|$)/

export function backPath(router: Router): string | undefined {
  const tab = activeTab.value ?? tabOf(router.currentRoute?.value.name)
  if (tab) return backTarget(tabStates.value, tab)
  const back = router.options.history.state.back
  if (typeof back !== 'string') return undefined
  // Behind a public link, only a page of the same share: the share is the
  // visitor's one tab, and its first page where nothing of it is behind.
  const route = router.currentRoute?.value
  if (route?.meta.public) {
    const share = `/s/${String(route.params.slug)}`
    const within =
      back.startsWith(share) && AFTER_SLUG.test(back.slice(share.length))
    return within ? back : undefined
  }
  return back
}

/**
 * Whether Back from the page shown is a step back through history: the entry
 * behind it is the page before it in its tab, as it is unless that page was
 * forgotten meanwhile.
 */
export function backIsHistory(router: Router) {
  const back = router.options.history.state.back
  return (
    typeof back === 'string' &&
    (!activeTab.value || depth > 0) &&
    backPath(router) === back
  )
}

export function forgetPages(gone: (path: string) => boolean) {
  update(forget(tabStates.value, gone))
}

/** The tab whose root `to` is, if it is one. */
const rootTab = (to: Pick<RouteLocationNormalized, 'name'>) =>
  isTabRoot(to.name) ? tabOf(to.name) : undefined

/**
 * The final navigation of a switch or reset (see `rewrite`), which ends at
 * a known place rather than one past the page before it.
 */
let rewriting: { tab: Tab; depth: number } | undefined
let busy = false

/** Move through history without the router following, as `rewrite` needs. */
function quietly(router: Router, delta: number) {
  const target = Number(router.options.history.state.position) + delta
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      removeEventListener('popstate', arrive)
      resolve()
    }
    // Only the step asked for: another may still be on its way.
    const arrive = (event: PopStateEvent) => {
      if ((event.state as { position?: unknown } | null)?.position === target)
        done()
    }
    const timer = setTimeout(done, 1000)
    addEventListener('popstate', arrive)
    router.options.history.go(delta, false)
  })
}

/**
 * Make the browser's history the tab's `entries` and show the last of
 * them: back to the shown tab's first entry, which the first of them takes
 * the place of, then the others after it. The entries left after it in the
 * browser (forward) are from before, which going forward to does not reach
 * (see `trackTabs`).
 */
async function rewrite(
  router: Router,
  tab: Tab,
  entries: Entry[],
  isReset = false,
) {
  if (busy) return
  busy = true
  const history = router.options.history
  try {
    epoch++
    const list = entries.slice(-DEPTH)
    update({
      ...tabStates.value,
      [tab]: { ...tabStates.value[tab], stack: list },
    })
    if (depth > 0) await quietly(router, -depth)
    list.slice(0, -1).forEach((entry, at) => {
      const data = { [ENTRY]: { tab, depth: at, epoch } satisfies TabEntry }
      if (at) history.push(entry.path, data)
      else history.replace(entry.path, data)
    })
    rewriting = { tab, depth: list.length - 1 }
    const { path, query, hash } = router.resolve(list.at(-1)!.path)
    const to: RouteLocationRaw = {
      path,
      query,
      hash,
      force: true,
      state: isReset ? RESET_STATE : {},
    }
    await (list.length > 1 ? router.push(to) : router.replace(to))
  } finally {
    rewriting = undefined
    busy = false
  }
}

/**
 * Switch to `tab`, on the page it was left on with its history behind it;
 * or, given `path` (a link to the tab's root), there alone.
 */
export function switchTab(router: Router, tab: Tab, path?: string) {
  return rewrite(router, tab, path ? [{ path }] : tabStates.value[tab].stack)
}

/**
 * The open tab tapped again: its plain root alone (no query, filters,
 * folder or sort), at the top.
 */
export function resetTab(router: Router, tab: Tab) {
  const root = tabs.find((t) => t.value === tab)!.path
  return rewrite(router, tab, [{ path: root }], true)
}

/** Whether the open tab shows its first entry. */
export const atTabStart = () => depth === 0

const IOS = /iP(?:hone|ad|od)/
// An iPad asks for desktop sites as a Mac, one with a touch screen.
const MAC = /Macintosh/
/**
 * Whether the browser has its own swipe back with a picture of the page
 * gone back to: Safari and the home screen app on an iPhone or iPad, not
 * Telegram's web view. With manual scroll restoration WebKit shows that
 * picture only when the page swiped from is scrolled exactly as the one
 * gone back to was (ViewGestureControllerIOS), so after any scrolling the
 * swipe showed the bare background until it ended. Restoring scroll itself
 * there, the browser shows it; the views then put back the same position.
 */
export function swipesBack() {
  if (host()?.initData) return false
  const agent = navigator.userAgent
  return IOS.test(agent) || (MAC.test(agent) && navigator.maxTouchPoints > 1)
}

/** Whether the browser restores scroll (see `trackTabs`). */
let restoration: ScrollRestoration = 'manual'
/**
 * Puts the mode on the entry shown. Browsers keep it on each entry, not on
 * the page (WebKit's History::setScrollRestoration sets the current
 * HistoryItem's): an entry pushed takes the mode of the one it is pushed
 * from, and going back or forward brings back that entry's own. So setting
 * it once reaches only the entry shown then and those pushed from it. An
 * entry from before (made by an earlier version of the app, or before the
 * app ran, and kept by the browser through reloads and relaunches) keeps
 * its own, and so would every page pushed after going back to it, and the
 * entry a swipe back goes to is one of those.
 */
function holdRestoration() {
  if (history.scrollRestoration !== restoration)
    history.scrollRestoration = restoration
}

/**
 * Follow the owner's navigation into the tab states, from the first page
 * on. Call once, after `loadHost`, before the router's first navigation.
 */
export function trackTabs(router: Router) {
  const history = router.options.history
  // The views put back their own scroll when shown (CollectionLibrary,
  // PublicShare). The browser's own would also move the page left as a
  // switch goes back through history. Except where the browser swipes back
  // itself (`swipesBack`). On every entry the app shows or leaves: the one
  // shown first, each one gone back or forward to (also by `rewrite`, which
  // the router does not follow), the one left by a navigation (pushed from,
  // and where a swipe back goes) and the one arrived at.
  restoration = swipesBack() ? 'auto' : 'manual'
  holdRestoration()
  addEventListener('popstate', holdRestoration)
  router.beforeEach(holdRestoration)
  router.afterEach(holdRestoration)
  let popped = false
  history.listen(() => {
    popped = true
  })
  // Which address `router.replace` was last asked for: replacing a tab's
  // first entry needs no history written, see below.
  let replacing: string | undefined
  const replace = router.replace.bind(router)
  router.replace = (to) => {
    replacing = router.resolve(to).fullPath
    return replace(to)
  }
  /** Another tab's root shown in place of a tab's first entry. */
  let crossing: Tab | undefined
  let position = 0
  const saveScroll = (route: RouteLocationNormalized) => {
    const tab = activeTab.value
    if (tab)
      update(
        leave(
          tabStates.value,
          tab,
          route.fullPath,
          window.scrollY,
          viewerShown.value,
        ),
      )
  }
  router.beforeEach((to, from) => {
    if (!from.matched.length) return
    saveScroll(from)
    if (popped) {
      // An entry from before the tab's history was last written, left
      // after it in the browser: going forward stops where it was.
      const entry = entryOf(history.state)
      if (entry && entry.epoch !== epoch) return false
      return
    }
    if (rewriting) return
    // A link to another tab's root switches to that tab.
    const owner = rootTab(to)
    const replaced = replacing === to.fullPath
    replacing = undefined
    if (!activeTab.value || !owner || owner === activeTab.value) return
    // In place of the tab's first entry (a page the user may not open, led
    // away from at once): that tab's first entry now, with nothing behind
    // it, and without the page left showing a moment longer.
    if (replaced && depth === 0) {
      crossing = owner
      return
    }
    setTimeout(switchTab, 0, router, owner, to.fullPath)
    return false
  })
  router.afterEach((to, from, failure) => {
    const pop = popped
    popped = false
    const state = history.state
    const done = rewriting
    rewriting = undefined
    const crossed = crossing
    crossing = undefined
    if (failure) return
    const reset = !pop && state.tabReset === true
    const first = !from.matched.length
    const entry = entryOf(state)
    const at = typeof state.position === 'number' ? state.position : 0
    topOnArrival = reset || (!first && !pop && !done && at > position)
    let tab: Tab | undefined
    if (to.meta.public || to.meta.setup) tab = undefined
    else if (crossed) {
      tab = crossed
      depth = 0
      // The entries after it in the browser were the other tab's.
      epoch++
    } else if (done) {
      tab = done.tab
      depth = done.depth
    } else if ((first || pop) && entry && entry.epoch === epoch) {
      tab = entry.tab
      depth = entry.depth
    } else if (first || !activeTab.value) {
      tab = tabOf(to.name)
      depth = 0
    } else {
      tab = activeTab.value
      // A new entry after the last, or the last one replaced; an entry of
      // unknown place gone back or forward to, by how far.
      depth = Math.max(0, depth + (pop ? at - position : at > position ? 1 : 0))
    }
    position = at
    activeTab.value = tab
    if (!tab) return
    if (
      reset ||
      entry?.tab !== tab ||
      entry.depth !== depth ||
      entry.epoch !== epoch
    )
      history.replace(to.fullPath, {
        [ENTRY]: { tab, depth, epoch } satisfies TabEntry,
        // A reset is once: the entry replaced later is not one.
        tabReset: undefined,
      })
    const next = enter(
      tabStates.value,
      tab,
      depth,
      to.fullPath,
      rootTab(to) === tab,
    )
    update(next)
    // Back where the viewer was open: it opens again (viewer-restore).
    const viewer = next[tab].stack.at(-1)!.viewer
    viewerToReopen.value = pop ? viewer : undefined
    // A reset starts at the top. A view that puts back its own position
    // when shown (the library) asks `startsAtTop` instead.
    if (reset) window.scrollTo(0, 0)
  })
  // A reload or a closed tab: keep how far the page was scrolled.
  const hide = () => saveScroll(router.currentRoute.value)
  window.addEventListener('pagehide', hide)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hide()
  })
}
