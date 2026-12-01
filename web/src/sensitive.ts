import { computed, shallowRef } from 'vue'

/**
 * Show Sensitive Media (Settings): sensitive media shown rather than blurred, in every
 * page of the owner's app at once. Remembered in this browser, so a reload
 * does not cover the media again. A public link has its own eye instead,
 * not remembered (PublicShare).
 */
const KEY = 'midden.showSensitive'
function read() {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}
const stored = shallowRef(read())
export const showSensitive = computed({
  get: () => stored.value,
  set(on: boolean) {
    stored.value = on
    try {
      if (on) localStorage.setItem(KEY, '1')
      else localStorage.removeItem(KEY)
    } catch {
      // Storage can be off; the choice then lasts until the page reloads.
    }
  },
})
