import { computed, shallowRef, type ComputedRef } from 'vue'
import { BREAKPOINTS, type Breakpoint } from './breakpoints'

/**
 * The owner's app on wider screens, as X lays out its web app: from `rail`
 * (700px at the standard text size) a rail of icons on the left takes the
 * bottom bar's place, beside a column; from `sidebar` (1000px) a sidebar
 * sits on the right, wider from `wide` (1100px); from `xl` (1280px) the
 * rail has labels and the column takes the difference. Below `rail` the
 * phone layout stays as it is.
 *
 * Every length scales with the text size (text-size.ts), and so do these
 * breakpoints: they are em of the app's root (breakpoints.ts), asked as
 * container queries in CSS (`rail:` in a template, `@container app (width
 * >= 43.75em)` in scoped CSS) and here from the root's width and font size,
 * so script and CSS agree. At 20px text the rail needs 875px.
 *
 * The widths are CSS variables in style.css (`--rail-width`,
 * `--column-width`, `--sidebar-width`, `--sidebar-gap`,
 * `--column-roomy-width`), which the components use.
 */

/** The app root's content width and font size, in pixels. */
const width = shallowRef(0)
const em = shallowRef(16)
let started = false

function start() {
  if (started) return
  started = true
  const root = globalThis.document?.getElementById('app')
  if (!root || typeof ResizeObserver === 'undefined') {
    // No layout to observe (unit tests): the window's width, as a media
    // query asks it, at the standard text size.
    const reached = names.findLast(
      (name) =>
        globalThis.matchMedia?.(`(min-width: ${BREAKPOINTS[name] * 16}px)`)
          .matches,
    )
    width.value = reached ? BREAKPOINTS[reached] * 16 : 0
    return
  }
  // Measured on an empty line after the root, as wide as it is, and an em
  // inside that (a text size changes the em, not the width). Not on the
  // root itself: the layout these answers switch changes its height, which
  // would notify the observer again in the same frame.
  const line = document.createElement('div')
  const unit = document.createElement('div')
  line.setAttribute('aria-hidden', 'true')
  line.style.cssText = 'height:0;overflow:hidden;visibility:hidden'
  unit.style.cssText = 'width:1em;height:0'
  line.append(unit)
  root.after(line)
  const read = () => {
    width.value = line.getBoundingClientRect().width
    em.value = unit.getBoundingClientRect().width || 16
  }
  read()
  const observer = new ResizeObserver(read)
  observer.observe(line)
  observer.observe(unit)
}

const names = Object.keys(BREAKPOINTS) as Breakpoint[]
const reaches = (name: Breakpoint) => {
  start()
  return width.value >= BREAKPOINTS[name] * em.value
}

/**
 * The layout's breakpoints for scripts, as Elk's `useBreakpoints` (VueUse)
 * shapes them, but measured against the app's root in em: the same answers
 * as the `rail:` / `max-rail:` variants and `@container app` queries.
 */
export const breakpoints = {
  /** From `name` up: `rail:` in CSS. */
  greaterOrEqual: (name: Breakpoint): ComputedRef<boolean> =>
    computed(() => reaches(name)),
  /** Below `name`: `max-rail:` in CSS. */
  smaller: (name: Breakpoint): ComputedRef<boolean> =>
    computed(() => !reaches(name)),
  /** From `from` up to below `to`. */
  between: (from: Breakpoint, to: Breakpoint): ComputedRef<boolean> =>
    computed(() => reaches(from) && !reaches(to)),
  /** The widest breakpoint reached, or undefined below all. */
  current: (): ComputedRef<Breakpoint | undefined> =>
    computed(() => names.findLast(reaches)),
}

/** From 700px at 16px text: the rail and column, no bottom bar. */
export const isRail = breakpoints.greaterOrEqual('rail')
/** From 1000px at 16px text: the sidebar beside the column. */
export const hasSidebar = breakpoints.greaterOrEqual('sidebar')
