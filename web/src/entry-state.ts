import {
  inject,
  onActivated,
  provide,
  shallowRef,
  watch,
  type ShallowRef,
} from 'vue'
import { onShown } from './composables/useShown'

/**
 * The state of each entry of history: what a page keeps besides its
 * address, so that going back or forward to the entry, or reloading it,
 * shows the page as that entry left it (its scroll, the open viewer, how
 * much of a list was loaded, a chosen tab, what was unfolded).
 *
 * tab-state.ts gives every entry of the browser's history an id and says
 * which one is shown. The same address opened twice is two entries, each
 * with its own state; a page brought back in a new entry (its tab switched
 * to) starts with a copy of the state it was left with, and the two go
 * their own ways from there. Everything is kept by name under the entry's
 * id, in memory and in sessionStorage, so it lasts as long as the browser
 * tab's history does. Values are small and plain (JSON): ids, numbers,
 * flags.
 */
type State = Record<string, unknown>

/**
 * Entries kept, the least recently shown going first. Each is a few hundred
 * bytes, far below what sessionStorage holds.
 */
export const MAX_ENTRIES = 100
const KEY = 'midden.entries'

/** Oldest shown first: a Map keeps the order its keys were last set in. */
let entries = new Map<string, State>()

function read() {
  const found = new Map<string, State>()
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    if (Array.isArray(saved))
      for (const item of saved as unknown[]) {
        if (!Array.isArray(item)) continue
        const [id, state] = item as unknown[]
        if (typeof id === 'string' && state && typeof state === 'object')
          found.set(id, state as State)
      }
  } catch {
    // Unreadable or off: every page starts anew.
  }
  return found
}
entries = read()

function write() {
  // Full storage: let the older half go, then give up until the next time.
  for (let keep = entries.size; ; keep = Math.floor(keep / 2)) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify([...entries].slice(-keep)))
      return
    } catch {
      if (keep <= 1) return
    }
  }
}

/** The entry shown: the one state is read from and written to. */
export const entryId = shallowRef('')
/**
 * The page the entry shows. Several entries may show one page (the page a
 * tab is brought back on); they share its view in the page cache, each
 * with its own state.
 */
export const pageId = shallowRef('')

export function newEntryId() {
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0')
}

/** What a page keeps under `name`, if anything. */
export function readEntryState<T>(
  name: string,
  id = entryId.value,
): T | undefined {
  return entries.get(id)?.[name] as T | undefined
}

/** Keep `value` under `name` for a page; `undefined` drops it. */
export function writeEntryState(
  name: string,
  value: unknown,
  id = entryId.value,
) {
  if (!id) return
  let state = entries.get(id)
  if (value === undefined) {
    if (state) delete state[name]
    return
  }
  if (!state) {
    state = {}
    entries.set(id, state)
    evict()
  }
  state[name] = value
}

function evict() {
  for (const id of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) break
    if (id !== entryId.value) entries.delete(id)
  }
}

/** Drop entries whose page no longer exists, such as a deleted collection's. */
export function forgetEntries(ids: Iterable<string>) {
  for (const id of ids) entries.delete(id)
}

/**
 * Start entry `to` with what entry `from` keeps: the page it shows is
 * brought back as it was left. An entry that already keeps something is
 * left alone.
 */
export function copyEntryState(from: string | undefined, to: string) {
  const state = from === undefined ? undefined : entries.get(from)
  if (!state || from === to || entries.has(to)) return
  entries.set(to, structuredClone(state))
  evict()
}

/** How the page shown was arrived at. */
export type Arrival =
  /** A page not shown before: a link followed, an address opened. */
  | 'new'
  /** The page shown, said another way in place (its filters changed). */
  | 'same'
  /** A page shown before: gone back or forward to, its tab switched to. */
  | 'return'

const leaving = new Set<() => void>()
const arriving = new Set<(arrival: Arrival) => void>()

/**
 * Run `save` just before the page shown is left (while it is still on
 * screen), and when the document is hidden, as a reload or a closed tab
 * begins. For state that is read rather than held: a scroll position.
 */
export function onEntryLeave(save: () => void) {
  leaving.add(save)
  return () => leaving.delete(save)
}

/** Run `shown` once another page is the one shown, before it renders. */
export function onEntryArrive(shown: (arrival: Arrival) => void) {
  arriving.add(shown)
  return () => arriving.delete(shown)
}

/** For tab-state: the page shown is about to be left, or hidden. */
export function leaveEntry() {
  if (!entryId.value) return
  for (const save of leaving) save()
  write()
}

/** For tab-state: entry `id` is the one shown now, showing `page`. */
export function arriveAt(id: string, arrival: Arrival, page = id) {
  entryId.value = id
  pageId.value = page
  // Shown last, so let go last.
  const state = entries.get(id)
  if (state) {
    entries.delete(id)
    entries.set(id, state)
  }
  for (const shown of arriving) shown(arrival)
}

/** For tests: forget every page. */
export function resetEntries() {
  entries = new Map()
  entryId.value = ''
  pageId.value = ''
  try {
    sessionStorage.removeItem(KEY)
  } catch {}
}

/** For tests: read the pages back from storage, as a reload does. */
export function reloadEntries() {
  entries = read()
}

const ENTRY = Symbol('entry')

/**
 * For the frame of a page (EntryPage): everything inside belongs to the
 * entry `id` says, the one its view was last shown for, also what mounts
 * later, when another page may be the one on screen.
 */
export function provideEntry(id: () => string) {
  provide(ENTRY, id)
}

/**
 * The entry a component belongs to: its frame's, or without one the entry
 * shown as it is set up.
 */
export function useEntryId(): () => string {
  const framed = inject<(() => string) | undefined>(ENTRY, undefined)
  if (framed) return framed
  const id = entryId.value
  return () => id
}

/**
 * A ref kept in its entry's state under `name`: it starts as the entry left
 * it (else `initial`) and every change is kept. When its view is shown for
 * another entry of the same page, it takes what that entry keeps. Several
 * components of one page with the same name share the value, so name what
 * it is about (`expanded:<id>`).
 */
export function useEntryState<T>(name: string, initial: T): ShallowRef<T> {
  const entry = useEntryId()
  const kept = (id: string) => {
    const saved = readEntryState<T>(name, id)
    return saved === undefined ? initial : saved
  }
  const state = shallowRef(kept(entry()))
  watch(entry, (id) => (state.value = kept(id)))
  watch(
    state,
    (value) =>
      writeEntryState(name, value === initial ? undefined : value, entry()),
    { flush: 'sync' },
  )
  return state as ShallowRef<T>
}

/**
 * State that is read when the page is left (`save`) and handed back
 * (`restore`) each time the page is shown again with something kept: when
 * the component is set up, and when it comes back from the page cache.
 * `restore` therefore has to be harmless on a component that never lost
 * the state.
 */
export function useEntrySnapshot<T>(
  name: string,
  save: () => T | undefined,
  restore: (state: T) => void,
) {
  const entry = useEntryId()
  const apply = () => {
    const saved = readEntryState<T>(name, entry())
    if (saved !== undefined) restore(saved)
  }
  apply()
  // The first activation follows the mount, which `apply` just covered.
  let mounted = false
  onActivated(() => {
    if (mounted) apply()
    mounted = true
  })
  let stop: (() => void) | undefined
  onShown(
    () => {
      stop = onEntryLeave(() => writeEntryState(name, save(), entry()))
    },
    () => {
      stop?.()
      stop = undefined
    },
  )
}

/** How many pages are read at most to have a list as long as it was. */
const PAGES = 20

/**
 * For a list a component reads page by page: the page of history keeps how
 * many items it held, and a view made anew for it (after the page cache let
 * it go, or a reload) reads on with `more` until it holds as many again, so
 * the scroll position it is put back to exists.
 */
export function useEntryPages(
  name: string,
  list: {
    /** Items held now. */
    count: () => number
    /** Whether a page is being read. */
    loading: () => boolean
    /** Whether there is a page after the last one read. */
    next: () => boolean
    more: () => unknown
  },
) {
  let wanted = 0
  let pages = 0
  useEntrySnapshot<number>(
    name,
    () => list.count() || undefined,
    (count) => {
      // Only a view that has read nothing yet: one kept alive has its list.
      if (!list.count()) wanted = count
    },
  )
  // A watcher rather than an effect: `more` changes what is watched, which
  // has to bring it here again.
  watch(
    () => [list.count(), list.loading(), list.next()] as const,
    ([count, loading, next]) => {
      if (!wanted || !count || loading) return
      if (count >= wanted || !next || ++pages >= PAGES) wanted = 0
      else void list.more()
    },
    { immediate: true },
  )
}
