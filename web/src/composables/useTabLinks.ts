import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { navigatesHere } from '../navigation'
import {
  activeTab,
  atTabStart,
  lastPage,
  resetTab,
  switchTab,
  tabStates,
} from '../tab-state'
import { tabs, type Tab } from '../tabbar'

/**
 * The tabs' links, shared by the bottom bar and the desktop rail: which tab
 * is lit, where each one leads, and the taps on them.
 */
export function useTabLinks() {
  const route = useRoute()
  const router = useRouter()
  const active = activeTab
  /** A tab's root with nothing in its address: what tapping it again resets
      it to. */
  const plainRoot = (tab: Tab) => tabs.find((t) => t.value === tab)!.path
  /**
   * Where each tab leads, which its link's address says too, for opening it
   * in a new tab: another tab to the page it was left on; the open one to
   * its plain root, which resets the tab.
   */
  const links = computed(
    () =>
      Object.fromEntries(
        tabs.map(({ value }) => [
          value,
          value === active.value
            ? plainRoot(value)
            : lastPage(tabStates.value, value),
        ]),
      ) as Record<Tab, string>,
  )
  /**
   * A tap on a tab (any `[data-tab]` link inside the listening element):
   * another tab switches to it with its own history (tab-state); the open
   * one, already at its plain root, goes back to the top, and anywhere else
   * in it (deeper, or the root with a query, filters or a folder) resets it.
   */
  function tap(event: MouseEvent) {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-tab]')
        : null
    const tab = link?.dataset.tab as Tab | undefined
    if (!tab || tabs.every((t) => t.value !== tab) || !navigatesHere(event))
      return
    event.preventDefault()
    if (tab !== active.value) void switchTab(router, tab)
    else if (route.fullPath !== plainRoot(tab) || !atTabStart())
      void resetTab(router, tab)
    else window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  return { active, links, tap }
}
