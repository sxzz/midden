import { useDark } from '@vueuse/core'
import { shallowRef, watch, type WritableComputedRef } from 'vue'

/**
 * Light or dark, as the class `dark` on <html>, which style.css and the
 * components key their dark colours on. In a browser the reader may choose
 * (the rail's button, Settings' Dark Mode): `useDark` keeps the choice in local
 * storage, as `auto` when it equals the system's, so the page follows the
 * system until the reader picks the other one. index.html applies the
 * stored choice before the first paint. Inside Telegram the client's scheme
 * rules (host.ts) and there is no choice to offer; nor while `?theme=`
 * forces one for a review.
 */
export const STORAGE_KEY = 'midden.theme'

/** The reader's choice, when there is one to make; see `startTheme`. */
export const darkTheme = shallowRef<WritableComputedRef<boolean>>()

/**
 * After the class `dark` changes, wherever it is set (here, host.ts): the
 * browser's own chrome (the address bar, Safari's toolbar, the status bar
 * of an app on the home screen) takes the page's colour. `color-scheme`
 * and the canvas follow the class in CSS. Safari repaints its bars for a
 * new theme-color element, not for a changed attribute, so the element is
 * replaced.
 */
export function syncThemeColor() {
  const color = getComputedStyle(document.documentElement).backgroundColor
  const old = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )
  if (old?.content === color) return
  const meta = document.createElement('meta')
  meta.name = 'theme-color'
  meta.content = color
  if (old) old.replaceWith(meta)
  else document.head.append(meta)
}

/** Start following the reader's choice. Call once, outside Telegram. */
export function startTheme() {
  if (darkTheme.value) return
  const dark = useDark({ storageKey: STORAGE_KEY })
  darkTheme.value = dark
  // The reader's switch, or the system's appearance while following it.
  watch(dark, syncThemeColor, { immediate: true, flush: 'post' })
}

/** Flip it: what the reader asked for. */
export function toggleTheme() {
  const dark = darkTheme.value
  if (dark) dark.value = !dark.value
}
