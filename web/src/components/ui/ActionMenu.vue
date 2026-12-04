<script setup vapor lang="ts">
import { computed, onBeforeUnmount, useId, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  openDropdown,
  placeMenu,
  swallowClick,
  windowRoom,
  type MenuOpener,
} from '../../action-menu'
import { holdTouches } from '../../sheet-drag'
import { showSheet } from '../../sheet-focus'
/**
 * A list of actions (see action-menu.ts): opened with a mouse, a dropdown
 * under the button it was opened from, with no title and no Cancel; else an
 * action sheet with `label` as its title. The default slot holds the
 * actions, each with the class `action` (and `destructive` for red ones)
 * and the slot's `item` bound on it, which makes it a `menuitem` in the
 * dropdown. An `action-row` holds an action and up to two buttons at its
 * end (LinkRows, `data-ends` saying how many), all taking `item`, which up
 * and down pass as one; an `<hr class="separator">` parts groups of them. A choice
 * closes the dropdown at once, before its own handler runs; the owner
 * closes the sheet.
 */
const props = defineProps<{
  open: boolean
  label: string
  opener?: MenuOpener
}>()
const emit = defineEmits<{ cancel: [] }>()
const titleId = useId()
const dropdown = computed(() => props.opener?.kind === 'dropdown')
const sheet = useTemplateRef<HTMLDialogElement>('sheet')
const menu = useTemplateRef<HTMLDivElement>('menu')
const router = useRouter()
const itemAttrs = { role: 'menuitem', tabindex: -1 }
/** A rounded group of the sheet: the title and the actions, or Cancel. */
const GROUP =
  'mt-2 w-full overflow-hidden rounded-3.5 bg-card shadow-[inset_0_0.5px_0_var(--sheet-edge)]'
const noAttrs = {}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      sheet.value?.close()
      hide()
    } else if (dropdown.value) show()
    else openSheet()
  },
  // After rendering: the element for this opening's kind is in place.
  { flush: 'post' },
)
onBeforeUnmount(hide)
// A finger over the sheet moves nothing behind it (sheet-drag.ts).
watch(sheet, (el, _, onCleanup) => {
  if (el) onCleanup(holdTouches(el))
})

function openSheet() {
  const dialog = sheet.value
  if (!dialog) return
  showSheet(dialog)
}
function backdrop(event: MouseEvent) {
  if (event.target === sheet.value) emit('cancel')
}

let cancelMine: (() => void) | undefined
let stopRouting: (() => void) | undefined
let changes: MutationObserver | undefined

function show() {
  const el = menu.value
  if (!el || el.matches(':popover-open')) return
  // The top layer: over sticky bars and modal dialogs alike.
  el.showPopover()
  place()
  // Only one dropdown is open at a time.
  openDropdown.cancel?.()
  cancelMine = () => emit('cancel')
  openDropdown.cancel = cancelMine
  if (props.opener?.keyboard) items()[0]?.focus({ preventScroll: true })
  else el.focus({ preventScroll: true })
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('keydown', escape)
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, { capture: true, passive: true })
  // Actions that appear once something is loaded change its size.
  changes = new MutationObserver(place)
  changes.observe(el, { childList: true, subtree: true, characterData: true })
  stopRouting = router?.afterEach?.(() => emit('cancel'))
}
/** Closes the dropdown, giving focus back to its button if it had it. */
function hide() {
  const el = menu.value
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('keydown', escape)
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, { capture: true })
  changes?.disconnect()
  changes = undefined
  stopRouting?.()
  stopRouting = undefined
  if (cancelMine && openDropdown.cancel === cancelMine)
    openDropdown.cancel = undefined
  cancelMine = undefined
  if (!el?.matches(':popover-open')) return
  const focused = document.activeElement
  const inside = !focused || focused === document.body || el.contains(focused)
  el.hidePopover()
  if (inside) props.opener?.anchor?.focus({ preventScroll: true })
}
function place() {
  const el = menu.value
  const anchor = props.opener?.anchor
  if (!el || !anchor) return
  el.style.maxHeight = ''
  const box = anchor.getBoundingClientRect()
  const spot = placeMenu(
    box,
    { width: el.offsetWidth, height: el.offsetHeight },
    windowRoom(),
  )
  el.style.top = `${spot.top}px`
  el.style.left = `${spot.left}px`
  el.style.maxHeight = spot.maxHeight === undefined ? '' : `${spot.maxHeight}px`
  el.dataset.side = spot.above ? 'above' : 'below'
}
// A press outside closes the dropdown and is spent on that: the click it
// ends in does nothing, so a press on the button does not open it again.
function outside(event: PointerEvent) {
  if (menu.value?.contains(event.target as Node)) return
  swallowClick()
  emit('cancel')
}
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  emit('cancel')
}
function items() {
  return [
    ...(menu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
  ].filter((item) => !item.matches(':disabled, [aria-disabled="true"]'))
}
/** The next item up or down, an `action-row` counting as one. */
function vertical(list: HTMLElement[], at: number, step: 1 | -1) {
  const row = (item?: HTMLElement) => item?.closest('.action-row')
  const from = row(list[at])
  let next = at < 0 && step < 0 ? 0 : at
  do next = (next + step + list.length) % list.length
  while (from && next !== at && row(list[next]) === from)
  // A row is entered at its first button.
  const to = row(list[next])
  return to ? list.find((item) => row(item) === to) : list[next]
}
function keydown(event: KeyboardEvent) {
  const list = items()
  const at = list.indexOf(document.activeElement as HTMLElement)
  let next: HTMLElement | undefined
  switch (event.key) {
    case 'ArrowDown':
      next = vertical(list, at, 1)
      break
    case 'ArrowUp':
      next = vertical(list, at, -1)
      break
    case 'Home':
      next = list[0]
      break
    case 'End':
      next = list.at(-1)
      break
    case ' ':
      // A button chooses on Space by itself; a link does not.
      if (document.activeElement instanceof HTMLAnchorElement) {
        event.preventDefault()
        document.activeElement.click()
      }
      return
    case 'Tab':
      // Focus goes back to the button, and Tab moves on from there.
      hide()
      emit('cancel')
      return
    default:
      return
  }
  event.preventDefault()
  next?.focus()
}
function chose(event: MouseEvent) {
  const item = (event.target as Element).closest('[role="menuitem"]')
  if (item && !item.matches(':disabled, [aria-disabled="true"]')) hide()
}
</script>

<template>
  <!-- X's ⋯ menus: a rounded card with a soft shadow (a glow in the dark),
       left-aligned rows with a faint hover. -->
  <div
    v-if="dropdown"
    ref="menu"
    class="dropdown text-text m-0 p-0 overscroll-contain border-0 rounded-xl bg-card max-w-[min(22.5rem,calc(100vw-1rem))] min-w-50 inset-auto fixed overflow-x-hidden overflow-y-auto focus:outline-none"
    popover="manual"
    role="menu"
    tabindex="-1"
    :aria-label="label"
    @keydown="keydown"
    @click.capture="chose"
  >
    <slot :item="itemAttrs" />
  </div>
  <!-- Raised over the page in the dark, as the sheets (style.css). -->
  <dialog
    v-else
    ref="sheet"
    class="sheet text-text m-[auto_auto_0] px-2 pb-[var(--sheet-bottom)] pt-0 border-0 bg-transparent max-h-[calc(100dvh-var(--app-inset-top)-1rem)] max-w-120 w-[calc(100%-var(--app-inset-left)-var(--app-inset-right))] [--card:var(--sheet-card)] bottom-0 left-[var(--app-inset-left)] right-[var(--app-inset-right)] top-[var(--app-inset-top)] focus:outline-none backdrop:bg-backdrop [&:not([open])]:hidden"
    tabindex="-1"
    :aria-labelledby="titleId"
    @click="backdrop"
    @cancel.prevent="emit('cancel')"
  >
    <div :class="GROUP">
      <p
        :id="titleId"
        class="text-subtle leading-[1.5] m-0 px-4 py-3.5 text-center wrap-anywhere text-14"
      >
        {{ label }}
      </p>
      <slot :item="noAttrs" />
    </div>
    <button
      type="button"
      class="action cancel"
      :class="GROUP"
      @click="emit('cancel')"
    >
      取消
    </button>
  </dialog>
</template>

<style scoped>
/* The actions are the caller's (`class="action"`, `destructive`, and
   `<hr class="separator">` between groups), set as the sheet's rows or the
   dropdown's items: two looks for one class, so they stay here. */
.sheet :deep(.action) {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 3.25rem;
  font-size: 1.0625rem;
  text-align: center;
  color: var(--link);
  box-shadow: inset 0 1px 0 var(--separator);
}
/* Pressed, or under a pointer where one hovers (a sheet opens from a
   touch, but a pen or a mouse on a touch screen may hover it). */
.sheet :deep(.action:not(:disabled):active) {
  background: var(--sheet-fill);
}
@media (hover: hover) {
  .sheet :deep(.action:not(:disabled):hover) {
    background: var(--sheet-fill);
  }
}
.sheet .cancel {
  font-weight: 600;
  box-shadow: none;
}
.dropdown {
  box-shadow:
    0 0 0.9375rem color-mix(in srgb, var(--text) 18%, transparent),
    0 0 0.1875rem 0.0625rem color-mix(in srgb, var(--text) 12%, transparent);
}
.dropdown :deep(.action) {
  display: block;
  width: 100%;
  padding: 0.75rem 1rem;
  font-size: 0.9375rem;
  font-weight: 700;
  line-height: 1.33;
  text-align: left;
  color: var(--text);
  transition: background 120ms ease;
}
.dropdown :deep(.action svg),
.dropdown :deep(.action [class*='i-']) {
  width: 1.1875rem;
  height: 1.1875rem;
  margin-right: 0.75rem;
  vertical-align: -0.25rem;
}
.dropdown :deep(.action:focus-visible),
.dropdown :deep(.action:active) {
  background: color-mix(in srgb, var(--text) 5%, transparent);
}
@media (hover: hover) {
  .dropdown :deep(.action:hover) {
    background: color-mix(in srgb, var(--text) 5%, transparent);
  }
}
.dropdown :deep(.action:focus-visible) {
  outline: 2px solid var(--link);
  outline-offset: -2px;
  border-radius: 0;
}
/* An action's leading icon: at the sheet row's start, the text staying
   centred; in the dropdown it leads the text as any item's icon. */
.sheet :deep(.action .lead) {
  position: absolute;
  top: calc(50% - 0.5625rem);
  left: 1rem;
  width: 1.125rem;
  height: 1.125rem;
}
/* An action with buttons at its end (`data-ends`, how many): room for
   them, on both sides where the text is centred, the leading icon's side
   only as wide as it needs where two would leave a narrow phone's label
   too little. */
.sheet :deep(.action-row .action) {
  padding-inline: 3rem;
}
.sheet :deep(.action-row[data-ends='2'] .action) {
  padding-right: 5.25rem;
}
.dropdown :deep(.action-row[data-ends='1'] .action) {
  padding-right: 3.25rem;
}
.dropdown :deep(.action-row[data-ends='2'] .action) {
  padding-right: 5.5rem;
}
.sheet :deep(.action-row .action:disabled),
.dropdown :deep(.action-row .action:disabled) {
  color: var(--subtle);
}
.sheet :deep(.destructive),
.dropdown :deep(.destructive) {
  color: var(--destructive);
}
/* A hairline between groups of actions; the sheet's rows are apart
   already. */
.dropdown :deep(.separator) {
  height: 1px;
  margin: 0.25rem 0;
  border: 0;
  background: var(--separator);
}
.sheet :deep(.separator) {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .dropdown :deep(.action) {
    transition: none;
  }
}
</style>
