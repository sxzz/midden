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
 * The pull (px, down positive) under which a sheet shows `shown` off its
 * place: as it is down, or through `resisted` when `resisting`; through
 * `rubberBand` up. So a sheet caught on its way goes on from the pull
 * that has it where it is, with no jump.
 */
export function pullFor(shown: number, dimension: number, resisting = false) {
  if (shown > 0) return resisting ? 40 * Math.expm1(shown / 40) : shown
  if (shown < 0 && dimension > 0) {
    const up = Math.min(-shown, dimension * 0.99)
    return -(up * dimension) / (RUBBER_BAND * (dimension - up))
  }
  return 0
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

/** How fast a let-go card settles (rad/ms): about 250ms from rest. */
const SPRING = 0.024
/** The fastest start a release carries into the spring, a multiple of it. */
const CARRY = { towards: 2, away: 4 }
/** The shortest and longest a release's animation takes. */
const SPRING_MS = { min: 80, max: 600 }
/** Points traced along the spring; the browser runs straight between them. */
const SPRING_POINTS = 24

/** A release's animation: how long, and the CSS easing it follows. */
export interface Spring {
  duration: number
  easing: string
}

/** A `linear()` easing through `at` (0 to 1 over 0 to 1), ending on 1. */
function traced(at: (u: number) => number) {
  const end = at(1)
  const points: string[] = []
  for (let i = 0; i <= SPRING_POINTS; i++) {
    const value = i === SPRING_POINTS ? 1 : at(i / SPRING_POINTS) / end
    points.push(String(Math.round(value * 1000) / 1000))
  }
  return `linear(${points.join(', ')})`
}

/**
 * The way a card let go goes the `distance` (px) left to where it is going,
 * setting off at the `speed` it was moving (px/ms, towards there positive),
 * so it never slows down or speeds up as the finger lifts. It `settles`
 * back into place as a critically damped spring (iOS's sheets: no bounce),
 * within half a percent. One that `arrives` goes off the screen and is
 * done the moment it gets there: flicked, it flies on at the finger's
 * speed, easing a little only should that be too fast to see; let go
 * slower than the spring would take it, it takes the spring. As a CSS
 * `linear()` easing over the duration, traced in evenly spaced points.
 */
export function spring(
  distance: number,
  speed: number,
  landing: 'settles' | 'arrives' = 'settles',
): Spring {
  const omega = SPRING
  const start =
    distance > 0
      ? Math.min(
          CARRY.towards * omega,
          Math.max(-CARRY.away * omega, speed / distance),
        )
      : 0
  const c = omega - start
  const at = (t: number) => 1 - (1 + c * t) * Math.exp(-omega * t)
  let duration = SPRING_MS.max
  if (landing === 'arrives') {
    for (let t = 0; t <= SPRING_MS.max; t += 2)
      if (at(t) >= 0.98) {
        duration = t
        break
      }
    const flight = speed > 0 ? distance / speed : Infinity
    if (flight < duration) {
      const time = Math.max(SPRING_MS.min, flight)
      // Its start as a share of the way per share of the time: 1 flies on
      // as it was going, more eases off to get there no sooner than `min`.
      const k = Math.min(2, (speed * time) / distance)
      return {
        duration: Math.round(time),
        easing: traced((u) => k * u + (1 - k) * u * u),
      }
    }
  } else {
    // The last moment it is still further than half a percent off.
    for (let t = SPRING_MS.max; t >= 0; t -= 2)
      if (Math.abs(1 - at(t)) >= 0.005) {
        duration = t + 2
        break
      }
  }
  duration = Math.max(SPRING_MS.min, Math.min(SPRING_MS.max, duration))
  return { duration, easing: traced((u) => at(u * duration)) }
}
