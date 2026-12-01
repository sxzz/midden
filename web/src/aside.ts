import { onActivated, onDeactivated, onUnmounted, shallowRef, watch } from 'vue'
import type { Collection, FollowCounts, HistoryPoint } from './api'

/**
 * What a collection's page has loaded, for the desktop sidebar beside it
 * (SideAside): the sidebar reads it rather than asking the server again.
 */
export interface DetailAside {
  id: string
  collection?: Collection
  savedAt?: string
  /** When it was last captured successfully, whichever version is shown. */
  lastCaptured?: string
  follows?: FollowCounts
  /** The newest captures, as the timeline loaded them. */
  points: HistoryPoint[]
  /** Whether there are older captures than `points`. */
  morePoints: boolean
  /** The latest update's record, while it runs or after it ended. */
  record: string
  updating: boolean
  /**
   * Where its history opens (an account's first tab with anything to show, a
   * post's counts), or none when there is nothing.
   */
  history?: 'history' | 'history-data' | 'history-follows'
  /** A profile's scheduled update: how often, and when it runs next. */
  watch?: { label: string; hint?: string }
  /** Public status, or the shares it is public through; the owner's only. */
  exposure?: string
  /**
   * What the owner can do from the sidebar, in the page's own sheets: start
   * an update, edit a profile's scheduled update or its public share. None behind a
   * public link.
   */
  actions?: {
    update: () => void
    editWatch?: () => void
    /** Open the page's public share sheet, with the link and its copy. */
    share?: () => void
    /** The update cannot start now (busy, or no capture service). */
    disabled: boolean
  }
}

/** The shown page's context; pages kept alive but hidden have none here. */
export const pageAside = shallowRef<DetailAside>()

/**
 * Publish a page's context while the page is shown: from when it is first
 * shown or shown again until it is hidden, following `source` meanwhile.
 */
export function useAside(source: () => DetailAside | undefined) {
  let shown = true
  let mine: DetailAside | undefined
  const publish = () => {
    mine = source()
    pageAside.value = mine
  }
  const withdraw = () => {
    // Another page may have published since; leave its context alone.
    if (pageAside.value === mine) pageAside.value = undefined
    mine = undefined
  }
  watch(source, () => shown && publish(), { immediate: true })
  onActivated(() => {
    shown = true
    publish()
  })
  onDeactivated(() => {
    shown = false
    withdraw()
  })
  onUnmounted(withdraw)
}

/**
 * Where the list's filter card goes from 1000px: an element the sidebar holds
 * at its top while it shows a list (SidebarFrame's `filters`), into which
 * the shown list's filters teleport (CollectionFilters). None while the
 * sidebar shows no list.
 */
export const filterSlot = shallowRef<HTMLElement | null>(null)
/** Whether a list's filter card is in the sidebar now, saying its count. */
export const filterCardShown = shallowRef(false)
/**
 * The lists whose card is in the sidebar. Switching lists (posts to accounts)
 * shows one and hides the other in either order, so a count of them, not
 * the last one to say, tells whether a card is there.
 */
const cards = new Set<symbol>()
export function placeFilterCard(card: symbol, shown: boolean) {
  if (shown) cards.add(card)
  else cards.delete(card)
  filterCardShown.value = cards.size > 0
}
