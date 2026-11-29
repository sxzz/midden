import { navigatesHere } from '../navigation'

/** Beyond this a press that moved selected text or dragged, not clicked. */
const DRAG = 4
const CONTROLS = 'a, button, input, textarea, select, label, video, dialog'

/**
 * A row that opens its link from anywhere on it without being a link, as a
 * list row of posts does: its text stays selectable, and a press that moved
 * or left text selected opens nothing. The link (`selector`, inside the
 * row) is there for the keyboard and screen readers; a plain click on the
 * row is passed to it, one that opens a new tab (the middle button, ⌘ or
 * Ctrl) opens its address in one. The row's other links and buttons answer
 * for themselves. Bind `press` to the row's pointerdown, `open` to its click
 * and auxclick.
 */
export function useRowOpen(selector: string) {
  let pressedAt = { x: 0, y: 0 }
  function press(event: PointerEvent) {
    pressedAt = { x: event.clientX, y: event.clientY }
  }
  function open(event: MouseEvent) {
    if (event.defaultPrevented) return
    if (event.target instanceof Element && event.target.closest(CONTROLS))
      return
    if (
      Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) >
      DRAG
    )
      return
    if (getSelection()?.toString().trim()) return
    const link = (
      event.currentTarget as HTMLElement
    ).querySelector<HTMLAnchorElement>(selector)
    if (!link?.href) return
    if (navigatesHere(event)) link.click()
    else if (event.button === 1 || event.metaKey || event.ctrlKey)
      window.open(link.href, '_blank', 'noopener')
  }
  return { press, open }
}
