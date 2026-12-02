import { useResizeObserver } from '@vueuse/core'
import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useEntryState } from '../entry-state'
import { textSize } from '../text-size'

/** A computed length in pixels; `normal` and the like are none. */
const PX = /px$/
const px = (value: string) => Number(value.replace(PX, '')) || 0

/** The rows a folded list shows. */
export const FOLDED_ROWS = 2

/**
 * The rows of a wrapping list, top to bottom: where each starts, from the
 * list's top edge. Items in one flex line share their top.
 */
export function rowTops(list: HTMLElement): number[] {
  const top = list.getBoundingClientRect().top
  const tops: number[] = []
  for (const item of list.children) {
    const box = item.getBoundingClientRect()
    if (!box.width && !box.height) continue
    const at = box.top - top
    if (tops.every((seen) => !(Math.abs(seen - at) < 1))) tops.push(at)
  }
  return tops.toSorted((a, b) => a - b)
}

/**
 * A wrapping list of chips (tags, accounts) folded to its first two rows,
 * with nothing scrolling inside it: a scroll box in the page catches the
 * wheel and the finger meant for the page. Unfolded, it shows all of
 * itself; the choice is kept by the entry of history under `name`
 * (`useEntryState`). The rows are measured, since chips differ in width and
 * a long name wraps; what is folded away is clipped, not scrolled, and
 * focusing it (Tab, arrows) unfolds the list. Without `name` nothing folds.
 */
export function useFold(
  list: Readonly<Ref<HTMLElement | null | undefined>>,
  name: string | undefined,
  /** What the list shows; measured again when it changes. */
  items: () => unknown,
) {
  const expanded = name
    ? useEntryState(`fold:${name}`, false)
    : shallowRef(true)
  /** Where the first hidden row starts, when there is one. */
  const hiddenFrom = shallowRef<number>()
  /** How tall the folded list is, its rows' bottom padding (rings) included. */
  const cut = shallowRef(0)
  function measure() {
    const el = list.value
    // Hidden (a closed panel or dropdown): as it was until shown again.
    if (!name || !el?.getClientRects().length) return
    const tops = rowTops(el)
    const next = tops[FOLDED_ROWS]
    hiddenFrom.value = next
    if (next === undefined) return
    const style = getComputedStyle(el)
    cut.value = next - px(style.rowGap) + px(style.paddingBottom)
  }
  // A frame later: the clip measured changes the list's own size, which
  // within the observer's callback would be a loop it cannot deliver.
  let frame = 0
  useResizeObserver(list, () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(measure)
  })
  onScopeDispose(() => cancelAnimationFrame(frame))
  // Also once the list is there, which the observer would say only where
  // it is supported.
  watch(() => [list.value, items(), expanded.value, textSize.value], measure, {
    flush: 'post',
    immediate: true,
  })
  /** More rows than the folded list shows. */
  const overflows = computed(() => hiddenFrom.value !== undefined)
  const style = computed(() =>
    overflows.value && !expanded.value
      ? { maxHeight: `${cut.value}px`, overflow: 'clip' }
      : undefined,
  )
  function reveal(event: FocusEvent) {
    const el = list.value
    if (expanded.value || hiddenFrom.value === undefined || !el) return
    const at =
      (event.target as HTMLElement).getBoundingClientRect().top -
      el.getBoundingClientRect().top
    if (at >= hiddenFrom.value - 1) expanded.value = true
  }
  return {
    expanded,
    overflows,
    style,
    reveal,
    toggle: () => (expanded.value = !expanded.value),
  }
}
