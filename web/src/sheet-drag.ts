/**
 * Touches over a sheet: swiping a phone's card down to close it, or up to
 * stretch it (SheetDialog), as iOS's sheets do, and holding those that
 * would move nothing in it (SheetDialog, ActionMenu). The decisions are
 * here, apart from the events, so they can be tested on their own.
 */

/** How far the finger moves before the drag is decided. */
export const DRAG_SLOP = 8
/** Faster than this (px/ms) downward closes from a short pull too. */
const FLING = 0.5
/** The least a flick has to pull, so a tap's jitter never closes. */
const FLING_DISTANCE = 24
/** iOS's rubber band (UIScrollView): how much of a pull past the end shows. */
export const RUBBER_BAND = 0.55
/** An overflow that lets the reader scroll. */
const SCROLLS = /^(?:auto|scroll)$/

/** Which ways a drag starting where the finger is may move the sheet. */
export interface DragWays {
  down: boolean
  up: boolean
}

/** A sheet that only goes down, closing. */
const DOWN: DragWays = { down: true, up: false }

/**
 * Whether a finger that has moved `dx`, `dy` from where it set down drags
 * the sheet, and which way: mostly down or up past the slop is a drag, if
 * the sheet may go that way (`ways`); sideways, or a way it may not go, is
 * the content's own (a scroller, a slider). Undecided until then.
 */
export function dragDecision(
  dx: number,
  dy: number,
  ways: DragWays = DOWN,
): 'down' | 'up' | false | undefined {
  if (Math.abs(dy) > DRAG_SLOP && Math.abs(dy) > Math.abs(dx)) {
    if (dy > 0) return ways.down ? 'down' : false
    return ways.up ? 'up' : false
  }
  if (Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP) return false
  return undefined
}

/**
 * How far a sheet pulled `distance` up follows: as iOS's rubber band, less
 * and less the further it goes, never as far as `dimension` (the sheet's
 * height), and back in place once let go.
 */
export function rubberBand(distance: number, dimension: number) {
  if (distance <= 0 || dimension <= 0) return 0
  return (
    (distance * dimension * RUBBER_BAND) / (dimension + RUBBER_BAND * distance)
  )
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

/**
 * Whether something between `target` and `root` scrolls and is not at its
 * end, so a pull up scrolls it on rather than stretching the sheet.
 */
export function scrollsFurther(target: Element, root: Element) {
  for (
    let el: Element | null = target;
    el && el !== root;
    el = el.parentElement
  )
    if (
      SCROLLS.test(getComputedStyle(el).overflowY) &&
      el.scrollTop < el.scrollHeight - el.clientHeight - 1
    )
      return true
  return false
}

/**
 * Where a finger setting down does not drag the sheet: fields, pickers,
 * sliders, a canvas.
 */
export const OWN_GESTURES =
  'input, textarea, select, canvas, [contenteditable=""], [contenteditable="true"]'
/** What a finger moves whichever way it goes: a picker, a slider, a canvas. */
const PANNED = 'select, canvas, input[type="range"]'
/** Text that scrolls once it is longer than its box, whatever its overflow. */
const TYPED = 'textarea, [contenteditable=""], [contenteditable="true"]'

/**
 * Whether `el` scrolls with room to go the way a finger moving `dx`, `dy`
 * pushes it (down scrolls back towards the top), or with room at all when
 * the move is not known yet.
 */
function hasRoom(el: Element, dx: number, dy: number) {
  const style = getComputedStyle(el)
  const maxY = el.scrollHeight - el.clientHeight
  const maxX = el.scrollWidth - el.clientWidth
  const y = (el.matches(TYPED) || SCROLLS.test(style.overflowY)) && maxY > 0
  const x = SCROLLS.test(style.overflowX) && maxX > 0
  if (!dx && !dy) return y || x
  if (Math.abs(dy) >= Math.abs(dx))
    return y && (dy > 0 ? el.scrollTop > 0 : el.scrollTop < maxY - 1)
  const left = Math.abs(el.scrollLeft)
  return x && (dx > 0 ? left > 0 : left < maxX - 1)
}

/**
 * Whether a finger at `target` in the sheet `root`, moving `dx`, `dy` (0, 0
 * when not known), moves something there: a picker, a slider or a canvas,
 * a single-line field's text sideways, or anything from it up to the sheet
 * itself that scrolls with room to go that way (the card's content, a long
 * text, a row of chips, an action sheet taller than the window). Up or
 * down over a single-line field moves nothing.
 */
export function pans(
  target: EventTarget | null,
  root: Element,
  dx = 0,
  dy = 0,
) {
  if (!(target instanceof Element)) return false
  if (target.closest(PANNED)) return true
  if (Math.abs(dx) > Math.abs(dy) && target.closest('input')) return true
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (hasRoom(el, dx, dy)) return true
    if (el === root) break
  }
  return false
}

/**
 * Holds the touches over the sheet `root` (its dimmed backdrop included)
 * that would move nothing in it, or would push a scroller in it past its
 * end: iOS would scroll or bounce the page behind with them, the root's
 * `overflow: hidden` (style.css) notwithstanding. Each move goes by the way
 * it went from the one before. A sheet inside it holds its own. Returns the
 * undo.
 */
export function holdTouches(root: HTMLElement) {
  let last: { x: number; y: number } | undefined
  const start = (event: TouchEvent) => {
    const touch = event.touches?.[0]
    last = touch && { x: touch.clientX, y: touch.clientY }
  }
  const move = (event: TouchEvent) => {
    const touch = event.touches?.[0]
    const from = last
    last = touch && { x: touch.clientX, y: touch.clientY }
    const target = event.target
    if (!event.cancelable || !(target instanceof Element)) return
    if (target.closest('dialog') !== root) return
    const dx = touch && from ? touch.clientX - from.x : 0
    const dy = touch && from ? touch.clientY - from.y : 0
    if (!pans(target, root, dx, dy)) event.preventDefault()
  }
  root.addEventListener('touchstart', start, { passive: true })
  root.addEventListener('touchmove', move, { passive: false })
  return () => {
    root.removeEventListener('touchstart', start)
    root.removeEventListener('touchmove', move)
  }
}
