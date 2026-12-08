import { shallowRef } from 'vue'
import {
  arriveAt,
  copyEntryState,
  forgetEntries,
  leaveEntry,
  newEntryId,
  type Arrival,
} from './entry-state'
import { host } from './host'
import { isTabRoot, tabOf, tabs, type Tab } from './tabbar'
import { keepViewer } from './viewer-restore'
import type {
  HistoryState,
  RouteLocationNormalized,
  RouteLocationRaw,
  Router,
} from 'vue-router'

/**
 * Each tab of the bottom bar is a browser tab of its own, inside one
 * browser history.
 *
 * The browser's history is what was really visited, in order, across the
 * tabs: nothing in it is rewritten, a switch to another tab is one more
 * entry. So the browser's Back and its swipe step back through the visits,
 * from one tab into the one before it.
 *
 * Each tab also keeps its own history: the pages opened in it, one from the
 * other. The app's own ways back (Back in the header, Telegram's back
 * button, the edge swipe in Telegram) follow that one and never leave the
 * tab. A page opened from a tab stays in it, whichever tab its address
 * would open in by itself: only the bar switches tabs, and the rest of the
 * navigation around the page (`openInTab`: the sidebar's search and links).
 *
 * A page has an id, under which its view stays in the page cache, and every
 * entry of the browser's history has one, under which its state is kept
 * (entry-state.ts). The same address opened twice is two pages. A tab
 * brought back by the bar, or a page the app's Back returns to, is the same
 * page shown again in a new entry, which starts with a copy of the state
 * the page was left with.
 */
export interface Page {
  id: string
  /** Its address as last shown. */
  path: string
  /** The tab's own root page, rather than one opened from it. */
  root?: true
}
/** Each tab's own history, oldest first, ending with the page it shows. */
export type TabStacks = Record<Tab, Page[]>

/** A tab's history goes no further back than this many pages. */
const DEPTH = 30

const plainRoot = (tab: Tab) => tabs.find((t) => t.value === tab)!.path

/** A tab's root with nothing in its address, as a page not shown before. */
export function rootPage(tab: Tab): Page {
  return { id: newEntryId(), path: plainRoot(tab), root: true }
}

export function emptyStacks(): TabStacks {
  return Object.fromEntries(
    tabs.map((tab) => [tab.value, [rootPage(tab.value)]]),
  ) as TabStacks
}

/** A tab's history once `page` is opened from its last page. */
export function opened(stack: Page[], page: Page): Page[] {
  return [...stack, page].slice(-DEPTH)
}

/** Forget pages that no longer exist, such as a deleted collection's. */
export function forget(
  stacks: TabStacks,
  gone: (path: string) => boolean,
): { stacks: TabStacks; ids: string[] } {
  let next = stacks
  const ids: string[] = []
  for (const tab of tabs) {
    const stack = stacks[tab.value]
    const kept = stack.filter((page) => !gone(page.path))
    if (kept.length === stack.length) continue
    ids.push(...stack.filter((page) => gone(page.path)).map((page) => page.id))
    next = {
      ...next,
      [tab.value]: kept.length ? kept : [rootPage(tab.value)],
    }
  }
  return { stacks: next, ids }
}

/** The page a tab was left on. */
export function lastPage(stacks: TabStacks, tab: Tab) {
  return stacks[tab].at(-1)!.path
}

/**
 * What a tap on the open tab does, given the tab's history:
 * - on a page opened from the tab's root (`root`): return to that root page
 *   as it was left, with its filters and its scroll;
 * - on the root page with anything in its address, a search, filters or a
 *   page of its own such as Scheduled Updates (`reset`): the plain root, at
 *   the top;
 * - on the plain root (`top`): scroll to the top.
 */
export type Tap = 'root' | 'reset' | 'top'
export function tapOn(stack: Page[], tab: Tab): Tap {
  const page = stack.at(-1)
  if (!page?.root) return 'root'
  return page.path === plainRoot(tab) ? 'top' : 'reset'
}

/**
 * A tab's history cut back to the last root page under the page shown, or
 * to a new plain root when there is none (a page opened directly).
 */
export function backToRoot(stack: Page[], tab: Tab): Page[] {
  const at = stack.findLastIndex(
    (page, index) => page.root && index < stack.length - 1,
  )
  return at === -1 ? [rootPage(tab)] : stack.slice(0, at + 1)
}

// Kept for the browser tab's session: a reload returns to the same places,
// a new window starts over.
const KEY = 'midden.tabs'

interface Saved {
  tabs: TabStacks
  /**
   * Which page each entry of the browser's history shows, by the entry's
   * position: what the app's Back needs to know about the entry behind.
   */
  places: [number, string][]
  /** The pages by id: see `Known`. */
  pages: [string, Known][]
}
/**
 * A page as it was last shown: its address then, and the entry of history
 * it was shown in, whose state is the page's as it was left.
 */
interface Known {
  path: string
  entry: string
}

const isPage = (value: unknown): value is Page =>
  !!value &&
  typeof (value as Page).id === 'string' &&
  typeof (value as Page).path === 'string'

export function readStates(): Saved {
  const stacks = emptyStacks()
  let places: [number, string][] = []
  let pages: [string, Known][] = []
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {
      tabs?: Record<string, unknown>
      places?: unknown
      pages?: unknown
    } | null
    for (const tab of tabs) {
      const value = saved?.tabs?.[tab.value]
      if (Array.isArray(value) && value.length && value.every(isPage))
        stacks[tab.value] = value
    }
    if (Array.isArray(saved?.places))
      places = saved.places.filter(
        (place): place is [number, string] =>
          Array.isArray(place) &&
          typeof place[0] === 'number' &&
          typeof place[1] === 'string',
      )
    if (Array.isArray(saved?.pages))
      pages = saved.pages.filter(
        (page): page is [string, Known] =>
          Array.isArray(page) &&
          typeof page[0] === 'string' &&
          typeof (page[1] as Known | null)?.path === 'string' &&
          typeof (page[1] as Known).entry === 'string',
      )
  } catch {
    // Unreadable or off: every tab starts at its root.
  }
  return { tabs: stacks, places, pages }
}

const saved = readStates()
export const tabStacks = shallowRef<TabStacks>(saved.tabs)
let places = new Map(saved.places)
/** As many positions around the one shown are remembered. */
const PLACES = 200
/** Oldest shown first: a Map keeps the order its keys were last set in. */
let known = new Map(saved.pages)
/** As many pages are remembered, the least recently shown going first. */
const PAGES = 200

function write() {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({
        tabs: tabStacks.value,
        places: [...places],
        pages: [...known],
      } satisfies Saved),
    )
  } catch {
    // Storage can be off; the tabs are then remembered until a reload.
  }
}

/** For tests: every tab at its root, nothing remembered. */
export function resetTabs() {
  tabStacks.value = emptyStacks()
  places = new Map()
  known = new Map()
  activeTab.value = undefined
  position = 0
  stepping = false
}

/** The tab shown, which the bar lights; none on a public or setup page. */
export const activeTab = shallowRef<Tab>()

/**
 * What an entry of the browser's history shows, kept in the entry's own
 * state so that going back or forward to it, or a reload, knows it: its own
 * id, the page, its tab, and the tab's history under it as it was then.
 */
interface Mark {
  id: string
  page: string
  tab?: Tab
  behind?: Page[]
}
const MARK = 'entry'
/** On a navigation that says itself what it shows (`show`). */
const PLANNED = 'entryPlanned'

function markOf(state: Record<string, unknown>): Mark | undefined {
  const value = state[MARK] as Partial<Mark> | undefined
  if (!value || typeof value.id !== 'string' || typeof value.page !== 'string')
    return undefined
  if (value.tab === undefined) return { id: value.id, page: value.page }
  if (
    tabs.some((tab) => tab.value === value.tab) &&
    Array.isArray(value.behind) &&
    value.behind.every(isPage)
  )
    return value as Mark
  return undefined
}

/** The position in the browser's history of the entry shown. */
let position = 0
const positionOf = (state: HistoryState) =>
  typeof state.position === 'number' ? state.position : 0
/** Whether a step back the app asked for (`stepBack`) has yet to arrive. */
let stepping = false
/** Whether the router is followed (`trackTabs`), which tells an arrival. */
let tracking = false

/**
 * A step back through the browser's history, for the app's Back. It only
 * asks the browser, which moves later, and the router arrives later still
 * (a view to load first): see `stepPending`.
 */
export function stepBack(router: Router) {
  stepping = tracking
  router.back()
}

/**
 * Whether a step through the browser's history is still on its way: one the
 * app's Back asked for, or any other the router has yet to arrive from (the
 * browser's own Back or Forward). Until it has, the tabs' histories describe
 * the entry it set off from, not the one the browser is on, and a Back
 * decided by them would step once more from there: past the tab's first
 * page, into another tab's entry behind it. So the app's Back does nothing
 * meanwhile (`goBack`).
 */
export function stepPending(router: Router) {
  return (
    stepping ||
    (tracking && positionOf(router.options.history.state) !== position)
  )
}

/**
 * A page with the address it has now: an entry gone back to remembers the
 * pages under it as they were, and their filters may have changed since.
 */
/**
 * A page's address as it is remembered, which is kept in `sessionStorage`
 * for as long as the browser tab lives. A setup page (`/login`, `/passkey`,
 * `/invite`, `/bind`) has a one-time token in its fragment, which must not
 * outlive the page: it is remembered without it. No tab holds such a page,
 * so nothing here would open it again anyway.
 */
const rememberedPath = (to: RouteLocationNormalized) =>
  to.meta.setup ? to.path : to.fullPath

const latest = (page: Page): Page => ({
  ...page,
  path: known.get(page.id)?.path ?? page.path,
})

/**
 * Show a tab on the last page of `stack`, as its history: in a new entry of
 * the browser's history, or in place of the one shown.
 */
function show(router: Router, tab: Tab, stack: Page[], replace = false) {
  const page = latest(stack.at(-1)!)
  const { path, query, hash } = router.resolve(page.path)
  const mark: Mark = {
    id: newEntryId(),
    page: page.id,
    tab,
    behind: stack.slice(0, -1),
  }
  return router[replace ? 'replace' : 'push']({
    path,
    query,
    hash,
    // The address may be the one shown, in another tab or as another page.
    force: true,
    state: { [MARK]: mark as unknown as HistoryState, [PLANNED]: true },
  })
}

/** Switch to `tab`, on the page it was left on with its history behind it. */
export function switchTab(router: Router, tab: Tab) {
  return show(router, tab, tabStacks.value[tab])
}

/** A tab at its plain root (no query, filters, folder or sort), at the top. */
export function resetTab(router: Router, tab: Tab) {
  return show(router, tab, [rootPage(tab)])
}

/** A tab's root page as it was left, from a page opened from it. */
export function returnToRoot(router: Router, tab: Tab) {
  return show(router, tab, backToRoot(tabStacks.value[tab], tab))
}

/**
 * Open an address in its own tab, as the navigation around the page does
 * (the sidebar's search box, its link to Settings) where a link in the page
 * would stay in the open tab: a new page of that tab, switched to. A tab's
 * root starts the tab's history over; any other page is opened from the
 * page the tab was left on. In the open tab, or without tabs, it is a link
 * like any other.
 */
export function openInTab(router: Router, to: RouteLocationRaw) {
  const target = router.resolve(to)
  const name = target.name ?? undefined
  const tab = tabOf(name)
  if (!tab || !activeTab.value || tab === activeTab.value)
    return router.push(to)
  const page: Page = { id: newEntryId(), path: target.fullPath }
  return show(
    router,
    tab,
    isTabRoot(name) ? [page] : opened(tabStacks.value[tab], page),
  )
}

/**
 * Where the app's Back leads from the page shown: the page before it in its
 * tab, or the tab's plain root from a page opened directly; none on the
 * tab's root. Behind a public link, the page before it in history while
 * that is the share's, else none (the share's first page, see `homeRoute`).
 */
export function backPath(router: Router): string | undefined {
  const tab = activeTab.value
  if (tab) {
    const stack = tabStacks.value[tab]
    const under = stack.at(-2)
    if (under) return latest(under).path
    return stack.at(-1)?.root ? undefined : plainRoot(tab)
  }
  const back = router.options.history.state.back
  if (typeof back !== 'string') return undefined
  // Behind a public link, only a page of the same share: the share is the
  // visitor's one tab, and its first page where nothing of it is behind.
  const route = router.currentRoute?.value
  // Compared as routes: the address behind is escaped, the slug is not,
  // and one share's slug may be written escaped in more than one way.
  if (route?.meta.public) {
    const behind = router.resolve(back)
    const within =
      !!behind.meta.public &&
      String(behind.params.slug) === String(route.params.slug)
    return within ? back : undefined
  }
  return back
}

/**
 * The app's Back inside a tab: to the page before this one in the tab's own
 * history, never into another tab. A step back through the browser's
 * history when the entry behind is that page; otherwise (another tab's page
 * is behind, since the bar brought this one back) that page takes this
 * entry's place, and the browser's Back still returns to the other tab. A
 * page opened directly gives way to the tab's plain root; the root itself
 * has nowhere to go. Returns whether a tab is shown at all.
 */
export function backInTab(router: Router) {
  const tab = activeTab.value
  if (!tab) return false
  const stack = tabStacks.value[tab]
  const under = stack.at(-2)
  if (under && places.get(position - 1) === under.id) stepBack(router)
  else if (under) void show(router, tab, stack.slice(0, -1), true)
  else if (!stack.at(-1)?.root) void show(router, tab, [rootPage(tab)], true)
  return true
}

/**
 * Whether Back from a page without a tab (a public link's) is a step back
 * through history: the entry behind it is where Back leads.
 */
export function backIsHistory(router: Router) {
  const back = router.options.history.state.back
  return typeof back === 'string' && backPath(router) === back
}

export function forgetPages(gone: (path: string) => boolean) {
  const { stacks, ids } = forget(tabStacks.value, gone)
  if (stacks === tabStacks.value) return
  tabStacks.value = stacks
  // The state they were left with; entries that showed them earlier go as
  // the least recently shown do.
  forgetEntries(ids.flatMap((id) => known.get(id)?.entry ?? []))
  for (const id of ids) known.delete(id)
  write()
}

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

/** Whether two routes are one page, said another way (its query). */
const samePage = (a: RouteLocationNormalized, b: RouteLocationNormalized) =>
  a.name === b.name && JSON.stringify(a.params) === JSON.stringify(b.params)

/**
 * Follow the navigation into the tabs' histories, from the first page on.
 * Call once, after `loadHost`, before the router's first navigation.
 */
export function trackTabs(router: Router) {
  const history = router.options.history
  tracking = true
  // The views put back their own scroll when shown (CollectionLibrary,
  // PublicShare), from the page's state. Except where the browser swipes
  // back itself (`swipesBack`). On every entry the app shows or leaves: the
  // one shown first, each one gone back or forward to, the one left by a
  // navigation (pushed from, and where a swipe back goes) and the one
  // arrived at.
  restoration = swipesBack() ? 'auto' : 'manual'
  holdRestoration()
  addEventListener('popstate', holdRestoration)
  router.beforeEach(holdRestoration)
  router.afterEach(holdRestoration)
  keepViewer()
  let popped = false
  history.listen(() => {
    popped = true
  })
  router.beforeEach((_to, from) => {
    // While the page left is still on screen: what it keeps (entry-state).
    if (from.matched.length) leaveEntry()
  })
  router.afterEach((to, from, failure) => {
    const pop = popped
    popped = false
    // Arrived or given up: the router is where the browser is again.
    stepping = false
    if (failure) return
    const state = history.state
    const at = positionOf(state)
    const first = !from.matched.length
    const mark = markOf(state)
    const planned = !pop && state[PLANNED] === true
    /** The tab the address opens in by itself; none on a public or setup page. */
    const owner = tabOf(to.name)
    const open = activeTab.value
    /** The history of the tab left, ending with the page left. */
    const left = open ? tabStacks.value[open] : []
    /** The entry, and the page it shows: a new page has its entry's id. */
    let id = newEntryId()
    let shown = id
    let tab: Tab | undefined
    let behind: Page[] = []
    let arrival: Arrival = 'new'
    if (mark && (planned || first || pop)) {
      // A page shown before: gone back or forward to, reloaded, or brought
      // back by its tab or by the app's Back.
      ;({ id, tab } = mark)
      shown = mark.page
      behind = (mark.behind ?? []).map(latest)
      arrival = 'return'
      // Brought back in a new entry, it starts as the page was left.
      if (planned) copyEntryState(known.get(shown)?.entry, id)
    } else if (first || pop) {
      // An entry the app knows nothing of: a page of the address's tab.
      tab = owner
    } else if (at > position) {
      // A link followed: a new page of the open tab, whichever tab the
      // address would open in by itself.
      tab = owner && (open ?? owner)
      if (tab === open) behind = left
    } else if (mark && samePage(to, from)) {
      // The page shown, said another way in place: its filters, its query.
      id = mark.id
      shown = mark.page
      tab = owner && open
      behind = left.slice(0, -1)
      arrival = 'same'
    } else {
      // Another page in place of the one shown. In place of a tab's first
      // page (one the user may not open, led away from at once) it is a
      // page of its own tab.
      tab = owner && (open && left.length > 1 ? open : owner)
      if (tab === open) behind = left.slice(0, -1)
    }
    const page: Page = { id: shown, path: to.fullPath }
    if (tab && isTabRoot(to.name) && owner === tab) page.root = true
    const stack = opened(behind, page)
    if (at > position)
      for (const key of places.keys()) if (key > at) places.delete(key)
    for (const key of places.keys())
      if (key < at - PLACES || key > at + PLACES) places.delete(key)
    places.set(at, shown)
    position = at
    activeTab.value = tab
    // As it is shown now: its address, and the entry that has its state.
    known.delete(shown)
    known.set(shown, { path: rememberedPath(to), entry: id })
    for (const key of known.keys()) {
      if (known.size <= PAGES) break
      known.delete(key)
    }
    const next: Mark = tab
      ? { id, page: shown, tab, behind: stack.slice(0, -1) }
      : { id, page: shown }
    if (planned || JSON.stringify(mark) !== JSON.stringify(next))
      history.replace(to.fullPath, {
        [MARK]: next as unknown as HistoryState,
        [PLANNED]: undefined,
      })
    if (tab) tabStacks.value = { ...tabStacks.value, [tab]: stack }
    arriveAt(id, arrival, shown)
    write()
  })
  // A step back that left the document (to an entry from before a reload)
  // never arrives in it, and the browser may bring the document back as it
  // was then (its back/forward cache).
  addEventListener('pageshow', () => {
    stepping = false
  })
  // A reload or a closed tab: keep the page shown as it is.
  addEventListener('pagehide', leaveEntry)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leaveEntry()
  })
}
