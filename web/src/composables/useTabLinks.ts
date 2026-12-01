import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { navigatesHere } from '../navigation'
import {
  activeTab,
  backToRoot,
  lastPage,
  resetTab,
  returnToRoot,
  switchTab,
  tabStacks,
  tapOn,
} from '../tab-state'
import { tabs, type Tab } from '../tabbar'

/**
 * The tabs' links, shared by the bottom bar and the desktop rail: which tab
 * is lit, where each one leads, and the taps on them.
 */
export function useTabLinks() {
  const router = useRouter()
  const active = activeTab
  /** A tab's root with nothing in its address: what a reset leads to. */
  const plainRoot = (tab: Tab) => tabs.find((t) => t.value === tab)!.path
  /**
   * Where each tab leads, which its link's address says too, for opening it
   * in a new tab: another tab to the page it was left on; the open one to
   * its root page as it was left, or from there to its plain root.
   */
  const links = computed(
    () =>
      Object.fromEntries(
        tabs.map(({ value }) => {
          if (value !== active.value)
            return [value, lastPage(tabStacks.value, value)]
          const stack = tabStacks.value[value]
          return [
            value,
            tapOn(stack, value) === 'root'
              ? backToRoot(stack, value).at(-1)!.path
              : plainRoot(value),
          ]
        }),
      ) as Record<Tab, string>,
  )
  /**
   * A tap on a tab (any `[data-tab]` link inside the listening element):
   * another tab switches to it, on the page it was left on (tab-state). The
   * open one (`tapOn`): from a page opened in it, back to its root page as
   * that was left, scroll and filters included; on its root page with
   * anything in the address, the plain root at the top; on the plain root,
   * back to the top.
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
    const action =
      tab === active.value ? tapOn(tabStacks.value[tab], tab) : 'switch'
    switch (action) {
      case 'switch': {
        void switchTab(router, tab)
        break
      }
      case 'root': {
        void returnToRoot(router, tab)
        break
      }
      case 'reset': {
        void resetTab(router, tab)
        break
      }
      default:
        window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }
  return { active, links, tap }
}
