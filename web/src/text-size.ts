import { computed, shallowRef, watchEffect } from 'vue'

/**
 * Text size steps, as the browser's default 16px text becomes at each, 10 to
 * 20px as Elk has them. The root's size is a percentage of the reader's own
 * default (`--text-scale`, style.css), which every length of the
 * interface follows, all of them rem (web/UNOCSS.md). index.html sets it
 * before the first paint the same way; keep the two alike.
 */
export const TEXT_SIZES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const
export const STANDARD_TEXT_SIZE = 16

/** Remembered in this browser, like Show Sensitive Media (sensitive.ts). */
const KEY = 'midden.textSize'
const isStep = (size: number) =>
  (TEXT_SIZES as readonly number[]).includes(size)
function read() {
  try {
    const size = Number(localStorage.getItem(KEY))
    return isStep(size) ? size : STANDARD_TEXT_SIZE
  } catch {
    return STANDARD_TEXT_SIZE
  }
}
const stored = shallowRef(read())
/** Text size in Settings: one of `TEXT_SIZES`. */
export const textSize = computed({
  get: () => stored.value,
  set(size: number) {
    if (!isStep(size)) return
    stored.value = size
    try {
      if (size === STANDARD_TEXT_SIZE) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, String(size))
    } catch {
      // Storage can be off; the size then lasts until the page reloads.
    }
  },
})

/** The root's size at a step, in percent of the browser's default. */
export const textScale = (size: number) =>
  `${+((size / STANDARD_TEXT_SIZE) * 100).toFixed(2)}%`

/** Size the root's text by the chosen text size from now on. */
export function applyTextSize() {
  watchEffect(() => {
    const style = document.documentElement.style
    if (stored.value === STANDARD_TEXT_SIZE)
      style.removeProperty('--text-scale')
    else style.setProperty('--text-scale', textScale(stored.value))
  })
}
