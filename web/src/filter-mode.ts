import { computed, shallowRef } from 'vue'

/**
 * How the lists' filters read: `basic` has the controls alone and sums them
 * up as chips, each removed by itself; `advanced` has the same controls and
 * the query box, whose language says what no control can. The controls are
 * the same either way.
 */
export type FilterMode = 'basic' | 'advanced'

export const FILTER_MODES: { value: FilterMode; label: string }[] = [
  { value: 'basic', label: '基本' },
  { value: 'advanced', label: '高级' },
]

/** The last mode chosen, remembered in this browser; basic until one is. */
const KEY = 'midden.filterMode'
function read(): FilterMode {
  try {
    return localStorage.getItem(KEY) === 'advanced' ? 'advanced' : 'basic'
  } catch {
    return 'basic'
  }
}
const stored = shallowRef<FilterMode>(read())
export const filterMode = computed({
  get: () => stored.value,
  set(mode: FilterMode) {
    stored.value = mode
    try {
      if (mode === 'advanced') localStorage.setItem(KEY, mode)
      else localStorage.removeItem(KEY)
    } catch {
      // Storage can be off; the choice then lasts until the page reloads.
    }
  },
})
