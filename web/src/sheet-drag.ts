/**
 * Swiping a phone's card sheet down to close it (SheetDialog), as iOS's
 * sheets do. The decisions are here, apart from the events, so they can be
 * tested on their own.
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
