/**
 * Touches over a sheet: swiping a phone's card down to close it
 * (SheetDialog), as iOS's sheets do, and holding those that would move
 * nothing in it (SheetDialog, ActionMenu). The decisions are here, apart
 * from the events, so they can be tested on their own.
 */

/** How far the finger moves before the drag is decided. */
export const DRAG_SLOP = 8
/** Faster than this (px/ms) downward closes from a short pull too. */
const FLING = 0.5
/** The least a flick has to pull, so a tap's jitter never closes. */
const FLING_DISTANCE = 24

/**
 * Whether a finger that has moved `dx`, `dy` from where it set down drags
 * the sheet: mostly down past the slop is a drag; sideways, up or anything
 * else past it is the content's own (a scroller, a slider). Undecided until
 * then.
 */
export function dragDecision(dx: number, dy: number): boolean | undefined {
  if (dy > DRAG_SLOP && dy > Math.abs(dx)) return true
  if (Math.abs(dx) > DRAG_SLOP || dy < -DRAG_SLOP) return false
  return undefined
}

/**
 * Whether letting go after pulling the sheet `distance` down at `speed`
 * (px/ms, down positive) closes it: past a quarter of its height (at most
 * 120px), or a quick flick down.
 */
export function dismisses(distance: number, speed: number, height: number) {
  return (
    distance > Math.min(120, height * 0.25) ||
    (speed > FLING && distance > FLING_DISTANCE)
  )
}

/**
 * How far a sheet that must not close (unsaved edits) follows a pull of
 * `distance`: less and less the further it goes, as iOS resists.
 */
export function resisted(distance: number) {
  return distance <= 0 ? 0 : 40 * Math.log1p(distance / 40)
}

/**
 * Whether something between `target` and `root` has been scrolled down, so
 * a pull down scrolls it back rather than dragging the sheet.
 */
export function scrolledWithin(target: Element, root: Element) {
  for (
    let el: Element | null = target;
    el && el !== root;
    el = el.parentElement
  )
    if (el.scrollTop > 0) return true
  return false
}

/** What has gestures of its own: fields, pickers, sliders, a canvas. */
export const OWN_GESTURES =
  'input, textarea, select, canvas, [contenteditable=""], [contenteditable="true"]'

const SCROLLS = /^(?:auto|scroll)$/
/** Whether `el` scrolls and has room to: a finger on it pans it. */
function scrolls(el: Element) {
  const style = getComputedStyle(el)
  return (
    (SCROLLS.test(style.overflowY) && el.scrollHeight > el.clientHeight) ||
    (SCROLLS.test(style.overflowX) && el.scrollWidth > el.clientWidth)
  )
}

/**
 * Whether a finger at `target` in the sheet `root` moves something there:
 * a field, a slider and the like, or anything from it up to the sheet
 * itself that scrolls (the card's content, a row of chips, an action sheet
 * taller than the window).
 */
export function pans(target: EventTarget | null, root: Element) {
  if (!(target instanceof Element)) return false
  if (target.closest(OWN_GESTURES)) return true
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (scrolls(el)) return true
    if (el === root) break
  }
  return false
}

/**
 * Holds the touches over the sheet `root` (its dimmed backdrop included)
 * that would move nothing in it: iOS would scroll or bounce the page behind
 * with them, the root's `overflow: hidden` (style.css) notwithstanding. A
 * sheet inside it holds its own. Returns the undo.
 */
export function holdTouches(root: HTMLElement) {
  const move = (event: TouchEvent) => {
    const target = event.target
    if (!event.cancelable || !(target instanceof Element)) return
    if (target.closest('dialog') !== root) return
    if (!pans(target, root)) event.preventDefault()
  }
  root.addEventListener('touchmove', move, { passive: false })
  return () => root.removeEventListener('touchmove', move)
}
