<script setup vapor lang="ts">
import { onUnmounted, useId, useTemplateRef, watch } from 'vue'
import { haptic } from '../../haptics'
import { isRail } from '../../layout'
import {
  dismisses,
  dragDecision,
  holdTouches,
  OWN_GESTURES,
  pullFor,
  resisted,
  rubberBand,
  scrolledWithin,
  scrollsFurther,
  spring,
  type DragWays,
} from '../../sheet-drag'
import { guardFocus, isIOS, keyboard, showSheet } from '../../sheet-focus'
import { unstackSheet } from '../../sheet-stack'
/**
 * The frame every sheet and dialog shares (not the viewer, nor the action
 * menu). Below 700px one of two sheets from the bottom of the screen:
 *
 * - A card (the default), as iOS presents a form: the width of the screen,
 *   round only at the top, sliding up from the bottom edge. A grabber and
 *   the title on top with a ✕ on the right, the content scrolling under
 *   them, the actions as full-width buttons at the bottom. It closes with
 *   the ✕, Esc, a click outside, or swiped down from its top, or from its
 *   content while that is scrolled to the top. Pulled up, from its top or
 *   from content with no further to scroll, it stretches as iOS's rubber
 *   band does and goes back. With the keyboard up it rises onto the
 *   keyboard, within what it leaves (`visualViewport`).
 * - An action sheet (`actionSheet`), for a question with nothing to fill in
 *   (ConfirmSheet): the title over the actions as full-width rows, and Cancel
 *   in a group of its own, a little above the bottom edge.
 *
 * From 700px (layout.ts) either is a dialog in the middle of the window, as
 * a desktop app has it: a raised surface over the dimmed page, the title on
 * the left with a ✕ on the right, and the actions as buttons at the bottom
 * right.
 *
 * The `actions` slot holds the buttons, each with the class `action`, and
 * `primary` for the one the dialog is for (filled; with `destructive`
 * red-filled) or `destructive` alone for a red secondary one, which goes to
 * the left from 700px. Opened through `showSheet`, so focus starts where
 * the last input wants it; the ✕ comes last in the document, so it is
 * never the first control.
 */
const props = defineProps<{
  open: boolean
  title: string
  description?: string
  /** While it works: neither Esc, close, Cancel nor a swipe closes it. */
  busy?: boolean
  /**
   * Unsaved edits, or something not to lose: neither a click outside nor a
   * swipe down closes it (Esc, close and Cancel still do).
   */
  dirty?: boolean
  /** A form: the panel is the `<form>`, and `submit` its submission. */
  form?: boolean
  /** Wider from 700px (560px rather than 480px), for forms with rows. */
  wide?: boolean
  /** On a phone an action sheet rather than a card (see above). */
  actionSheet?: boolean
  /**
   * A page in a panel (Capture Accounts): on the sheet's grey, for the grouped
   * cards in it, and wider from 700px.
   */
  page?: boolean
  /**
   * The error the sheet shows. After the reader's own action it gives the
   * failure's feedback (haptics.ts); from loading, none.
   */
  error?: string
}>()
const emit = defineEmits<{ cancel: []; submit: [] }>()
const titleId = useId()
const dialog = useTemplateRef<HTMLDialogElement>('sheet')
let stopViewport: (() => void) | undefined
/**
 * The on-screen keyboard, on the sheet while it is open: how far a card
 * rises to sit on it (`--keyboard-inset`, sheet-focus.ts's `keyboard`) and
 * the height it leaves (`--visible-height`), so the card fits above it.
 * The page behind is left where it was when the sheet opened: should iOS
 * have scrolled it all the same, it goes back as the keyboard goes down
 * and as the sheet closes.
 */
function followViewport(el: HTMLElement) {
  const viewport = globalThis.visualViewport
  const left = scrollX
  const top = scrollY
  const restore = () => {
    if (scrollX !== left || scrollY !== top)
      scrollTo({ left, top, behavior: 'instant' })
  }
  let up = false
  const fit = () => {
    const shown = keyboard(viewport ?? null)
    if (shown.up && viewport) {
      el.style.setProperty('--keyboard-inset', `${shown.lift}px`)
      el.style.setProperty(
        '--visible-height',
        `${Math.round(viewport.height)}px`,
      )
      el.dataset.keyboard = ''
    } else {
      el.style.removeProperty('--keyboard-inset')
      el.style.removeProperty('--visible-height')
      delete el.dataset.keyboard
      if (up) restore()
    }
    up = shown.up
  }
  fit()
  viewport?.addEventListener('resize', fit)
  viewport?.addEventListener('scroll', fit)
  stopViewport = () => {
    viewport?.removeEventListener('resize', fit)
    viewport?.removeEventListener('scroll', fit)
    el.style.removeProperty('--keyboard-inset')
    el.style.removeProperty('--visible-height')
    delete el.dataset.keyboard
    restore()
  }
}
watch(
  [() => props.open, dialog],
  ([open, el]) => {
    if (!el) return
    if (open && !el.open) {
      endDrag()
      followViewport(el)
      showSheet(el)
    } else if (!open && el.open) {
      el.close()
      endDrag()
      stopViewport?.()
      stopViewport = undefined
    }
  },
  { immediate: true },
)
onUnmounted(() => {
  stopViewport?.()
  endDrag()
  if (dialog.value) unstackSheet(dialog.value)
})
function cancel() {
  acting = undefined
  if (!props.busy) emit('cancel')
}
// The reader's own action gives feedback on its outcome, not on the press:
// the form's submission or the primary action (`save`), or a deletion
// (`delete`, red). An error shown after it is failure; closing after a save
// is success, after a deletion nothing. An error from loading what the
// sheet shows, with no action taken, gives none.
let acting: 'save' | 'delete' | undefined
function submit() {
  acting = 'save'
  emit('submit')
}
function acted(event: MouseEvent) {
  const button =
    event.target instanceof Element &&
    event.target.closest('button.primary, button.destructive')
  if (!(button instanceof HTMLButtonElement) || button.type === 'submit') return
  acting = button.classList.contains('destructive') ? 'delete' : 'save'
}
watch(
  () => props.error,
  (error) => {
    if (!error || !props.open || !acting) return
    haptic('error')
    acting = undefined
  },
)
watch(
  () => props.open,
  (open) => {
    if (!open && acting === 'save' && !props.error) haptic('success')
    acting = undefined
  },
)
/**
 * A press that starts and ends outside the panel. One that starts inside
 * (selecting text in a field and letting go outside) is not a click outside.
 */
let pressedOutside = false
function pressed(event: PointerEvent) {
  pressedOutside = event.target === dialog.value
  if (event.pointerType !== 'touch') pointerDown(event)
}
function clicked(event: MouseEvent) {
  const outside = event.target === dialog.value && pressedOutside
  pressedOutside = false
  if (outside && !props.dirty) cancel()
}

// Swiping a card down, or pulling it up (sheet-drag.ts). A finger is
// followed through touch events, whose moves can be kept from scrolling the
// content once the drag is decided; a mouse or a pen through pointer
// events, from the title only, so dragging over the content still selects
// its text. The sheet follows the finger down (`--drag`, under the
// keyboard's rise); letting go far or fast enough closes it, and otherwise
// it springs back. Up it follows less and less, iOS's rubber band, and
// always springs back; the colour under it (style below) leaves no gap.
// From the title either way; from the content down while that is scrolled
// to the top, up while it has no further to scroll. Not while busy, nor on
// a phone's action sheet or from 700px, and only the sheet's own content,
// not a sheet it holds (Capture Accounts' Add Account). Closing so gives no haptic,
// as no cancelling does.
//
// Let go, it carries on at the speed it was moving, as a spring (`spring`):
// a flick slides out or back quickly, a slow let-go eases. Caught on its
// way (rising as it opens, springing back), it stops under the finger
// rather than jumping to where it was going.
/** The drag under way: where it set off, and whether it is decided. */
let drag:
  | {
      x: number
      y: number
      ways: DragWays
      decided?: 'down' | 'up'
      lastY: number
      lastTime: number
      speed: number
      distance: number
      /** The pull that has it where it was caught on its way (`pullFor`). */
      base: number
      /** Where it shows, from its place, and how fast that moves (px/ms). */
      shown: number
      shownSpeed: number
    }
  | undefined
/** A click right after a drag is its lift, no tap on what it ended over. */
let draggedAt = 0
let closing: ReturnType<typeof setTimeout> | undefined
/** Until the spring back is done, and the card's own transition back. */
let settling: ReturnType<typeof setTimeout> | undefined
/** A move older than this when the finger lifts: it was held still. */
const STILL = 100
function lessMotion() {
  return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}
/** Whether the browser takes `linear()` easings (Safari 17.2, Chrome 113). */
let linearEasing: boolean | undefined
function easing(traced: string) {
  linearEasing ??= !!globalThis.CSS?.supports?.(
    'transition-timing-function',
    'linear(0, 1)',
  )
  return linearEasing ? traced : 'cubic-bezier(0.32, 0.72, 0, 1)'
}
/** Which ways a drag from `target` may move the sheet, if any. */
function dragWays(target: EventTarget | null): DragWays | undefined {
  const el = dialog.value
  if (!el?.open || closing || props.busy || props.actionSheet || isRail.value)
    return undefined
  if (!(target instanceof Element) || target.closest('dialog') !== el)
    return undefined
  if (target.closest(OWN_GESTURES)) return undefined
  // Selecting text keeps the finger.
  if (getSelection()?.isCollapsed === false) return undefined
  if (target.closest('.sheet-head')) return { down: true, up: true }
  if (!target.closest('.sheet-body')) return undefined
  const ways = {
    down: !scrolledWithin(target, el),
    up: !scrollsFurther(target, el),
  }
  return ways.down || ways.up ? ways : undefined
}
/**
 * Stops the card where it shows, should it be on its way somewhere (rising
 * as it opens, springing back, onto the keyboard): held there (`--drag`)
 * with no animation left to carry it on. How far that is from its place.
 */
function catchCard(el: HTMLElement) {
  const moving = el.getAnimations()
  if (!moving.length) return 0
  // Measured, as a translate on its way may still be part percentage.
  const shows = el.getBoundingClientRect().top
  el.dataset.dragging = ''
  el.style.removeProperty('--drag')
  for (const animation of moving) animation.cancel()
  const off = Math.round(shows - el.getBoundingClientRect().top)
  el.style.setProperty('--drag', `${off}px`)
  return off
}
function startDrag(x: number, y: number, time: number, ways: DragWays) {
  const el = dialog.value!
  clearTimeout(settling)
  settling = undefined
  el.style.removeProperty('transition')
  const caught = catchCard(el)
  const base = pullFor(caught, Math.max(el.offsetHeight, 240), props.dirty)
  drag = {
    x,
    y,
    ways,
    lastY: y,
    lastTime: time,
    speed: 0,
    distance: 0,
    base,
    shown: caught,
    shownSpeed: 0,
  }
}
/** Follows a move; whether it is the sheet's, to keep it from scrolling. */
function moveDrag(x: number, y: number, time: number) {
  const el = dialog.value
  if (!drag || !el) return false
  if (drag.decided === undefined) {
    const decided = dragDecision(x - drag.x, y - drag.y, drag.ways)
    if (decided === false) {
      // Caught on its way, it goes on to its place.
      if (drag.base) springBack(el)
      drag = undefined
      return false
    }
    if (decided === undefined) return false
    drag.decided = decided
    el.dataset.dragging = ''
  }
  const elapsed = time - drag.lastTime
  const pulled = drag.base + y - drag.y
  drag.distance = drag.ways.down ? Math.max(0, pulled) : 0
  let shown = 0
  if (pulled > 0 && drag.ways.down)
    shown = props.dirty ? resisted(pulled) : pulled
  else if (pulled < 0 && drag.ways.up)
    shown = -rubberBand(-pulled, Math.max(el.offsetHeight, 240))
  if (elapsed > 0) {
    drag.speed = 0.6 * ((y - drag.lastY) / elapsed) + 0.4 * drag.speed
    drag.shownSpeed =
      0.6 * ((shown - drag.shown) / elapsed) + 0.4 * drag.shownSpeed
  }
  drag.lastY = y
  drag.lastTime = time
  drag.shown = shown
  el.style.setProperty('--drag', `${shown}px`)
  return true
}
function releaseDrag(cancelled: boolean, time: number) {
  const el = dialog.value
  const done = drag
  drag = undefined
  if (!done || !el) return
  // Caught but never dragged: on to its place from where it stopped.
  if (!done.decided) {
    if (done.base) springBack(el)
    return
  }
  draggedAt = time
  // Held still before letting go: nothing to carry on.
  const speed = time - done.lastTime > STILL ? 0 : done.shownSpeed
  // Caught on its way up, it closes only pushed down from there.
  const close =
    done.distance > 0 &&
    (done.base <= 0 || done.lastY > done.y) &&
    !cancelled &&
    !props.dirty &&
    !props.busy &&
    dismisses(done.distance, done.speed, el.offsetHeight)
  if (!close) return springBack(el, done.shown, speed)
  delete el.dataset.dragging
  // Slides the rest of the way out, then closes; at once with less motion.
  if (lessMotion()) {
    cancel()
    requestAnimationFrame(() => el.open && springBack(el))
    return
  }
  const lift = Number.parseFloat(el.style.getPropertyValue('--keyboard-inset'))
  const out = spring(
    el.offsetHeight + (lift || 0) - done.shown,
    speed,
    'arrives',
  )
  el.style.transition = `translate ${out.duration}ms ${easing(out.easing)}`
  el.style.setProperty('--drag', 'calc(100% + var(--keyboard-inset, 0px))')
  closing = setTimeout(() => {
    closing = undefined
    cancel()
    // Back in place should it stay open after all.
    requestAnimationFrame(() => el.open && springBack(el))
  }, out.duration)
}
/**
 * Back in place from `from` (px off it), setting off at `speed` (px/ms,
 * down positive), as a spring; with no speed known, from wherever it shows.
 * At once with less motion.
 */
function springBack(el: HTMLElement, from?: number, speed = 0) {
  clearTimeout(settling)
  settling = undefined
  delete el.dataset.dragging
  if (lessMotion()) {
    el.style.removeProperty('transition')
    el.style.removeProperty('--drag')
    return
  }
  const off =
    from ?? (Number.parseFloat(el.style.getPropertyValue('--drag')) || 0)
  if (!off) {
    el.style.removeProperty('transition')
    el.style.removeProperty('--drag')
    return
  }
  const back = spring(Math.abs(off), -Math.sign(off) * speed)
  el.style.transition = `translate ${back.duration}ms ${easing(back.easing)}`
  el.style.removeProperty('--drag')
  // Then the card's own transition again, for the keyboard (style below).
  settling = setTimeout(() => {
    settling = undefined
    el.style.removeProperty('transition')
  }, back.duration)
}
/** Puts the sheet back where it belongs, with no drag under way. */
function endDrag() {
  drag = undefined
  clearTimeout(closing)
  closing = undefined
  clearTimeout(settling)
  settling = undefined
  const el = dialog.value
  el?.style.removeProperty('--drag')
  el?.style.removeProperty('transition')
  if (el) delete el.dataset.dragging
}
function touchStart(event: TouchEvent) {
  const touch = event.touches[0]
  const ways = event.touches.length === 1 && touch && dragWays(event.target)
  if (!touch || !ways) {
    if (drag) releaseDrag(true, event.timeStamp)
    return
  }
  startDrag(touch.clientX, touch.clientY, event.timeStamp, ways)
}
function touchMove(event: TouchEvent) {
  const touch = event.touches[0]
  if (!drag || !touch) return
  if (
    moveDrag(touch.clientX, touch.clientY, event.timeStamp) &&
    event.cancelable
  )
    event.preventDefault()
}
function touchEnd(event: TouchEvent) {
  if (drag) releaseDrag(event.type === 'touchcancel', event.timeStamp)
}
function pointerDown(event: PointerEvent) {
  if (
    !event.isPrimary ||
    event.button !== 0 ||
    !(event.target instanceof Element) ||
    !event.target.closest('.sheet-head')
  )
    return
  const ways = dragWays(event.target)
  if (!ways) return
  startDrag(event.clientX, event.clientY, event.timeStamp, ways)
  const move = (e: PointerEvent) => {
    if (e.pointerId === event.pointerId)
      moveDrag(e.clientX, e.clientY, e.timeStamp)
  }
  const up = (e: PointerEvent) => {
    if (e.pointerId !== event.pointerId) return
    removeEventListener('pointermove', move)
    removeEventListener('pointerup', up)
    removeEventListener('pointercancel', up)
    releaseDrag(e.type === 'pointercancel', e.timeStamp)
  }
  addEventListener('pointermove', move)
  addEventListener('pointerup', up)
  addEventListener('pointercancel', up)
}
function clickedAfterDrag(event: MouseEvent) {
  if (draggedAt && event.timeStamp - draggedAt < 400) {
    event.preventDefault()
    event.stopPropagation()
  }
  draggedAt = 0
}
// On the dialog itself rather than through the template: a move has to be
// cancellable (not passive) to keep the content from scrolling, and the
// lift's click caught before anything inside sees it.
watch(
  dialog,
  (el, _, onCleanup) => {
    if (!el) return
    el.addEventListener('touchstart', touchStart, { passive: true })
    el.addEventListener('touchmove', touchMove, { passive: false })
    el.addEventListener('touchend', touchEnd, { passive: true })
    el.addEventListener('touchcancel', touchEnd, { passive: true })
    el.addEventListener('click', clickedAfterDrag, true)
    // And one that would move nothing in it is held (sheet-drag.ts).
    const letGo = holdTouches(el)
    // On iOS a field taking focus leaves the page behind where it is.
    const unguard = isIOS() ? guardFocus(el) : undefined
    onCleanup(() => {
      letGo()
      unguard?.()
      el.removeEventListener('touchstart', touchStart)
      el.removeEventListener('touchmove', touchMove)
      el.removeEventListener('touchend', touchEnd)
      el.removeEventListener('touchcancel', touchEnd)
      el.removeEventListener('click', clickedAfterDrag, true)
    })
  },
  { immediate: true },
)
</script>

<template>
  <dialog
    ref="sheet"
    class="sheet sheet-dialog"
    :class="{
      'sheet-wide': wide,
      'sheet-page': page,
      'sheet-card': !actionSheet,
      'sheet-action': actionSheet,
    }"
    :aria-labelledby="titleId"
    @pointerdown="pressed"
    @click="clicked"
    @cancel.prevent="cancel"
  >
    <component
      :is="form ? 'form' : 'div'"
      class="sheet-group sheet-panel"
      @submit.prevent="submit"
    >
      <header class="sheet-head">
        <span v-if="!actionSheet" class="sheet-grabber" aria-hidden="true" />
        <p :id="titleId" class="sheet-title">{{ title }}</p>
        <p v-if="description" class="sheet-description">{{ description }}</p>
      </header>
      <div class="sheet-body"><slot /></div>
      <div v-if="$slots.actions" class="sheet-actions" @click.capture="acted">
        <slot name="actions" />
      </div>
      <button
        type="button"
        class="sheet-close"
        aria-label="关闭"
        title="关闭"
        :disabled="busy"
        @click="cancel"
      >
        <span class="sheet-close-icon i-lucide-x size-5" aria-hidden="true" />
      </button>
    </component>
    <button
      v-if="actionSheet"
      type="button"
      class="sheet-group sheet-cancel"
      :disabled="busy"
      @click="cancel"
    >
      取消
    </button>
  </dialog>
</template>

<style>
/* Shared by every sheet (see the script); not scoped, so the content each
   one slots in (`.action`, `.primary`, `.destructive`) is styled here. */

/* Phones: a sheet at the bottom of the screen, never up into the status
   bar or Telegram's controls (style.css's insets). As it stands here an
   action sheet, as iOS's: groups a little above the bottom edge (`--sheet-
   bottom`); a card is set apart below. */
dialog.sheet-dialog {
  inset: var(--app-inset-top) var(--app-inset-right) 0 var(--app-inset-left);
  width: calc(100% - var(--app-inset-left) - var(--app-inset-right));
  max-width: 30rem;
  max-height: calc(100dvh - var(--app-inset-top) - 1rem);
  margin: auto auto 0;
  padding: 0 0.5rem var(--sheet-bottom);
  border: 0;
  background: none;
  color: var(--text);
  overflow-y: auto;
}
dialog.sheet-dialog:not([open]) {
  display: none;
}
dialog.sheet-dialog::backdrop {
  background: var(--backdrop);
}
/* Its own colours, light grey or raised in the dark, under white or
   lighter groups (style.css's --sheet-*); the grey sets the groups apart,
   so they need no edge. */
@container app (width < 43.75em) {
  dialog.sheet-dialog {
    --page: var(--sheet-page);
    --card: var(--sheet-card);
    --fill: var(--sheet-fill);
    --subtle: var(--sheet-subtle);
    --card-edge: transparent;
  }
  .sheet-group {
    box-shadow: inset 0 0.5px 0 var(--sheet-edge);
  }
}
.sheet-group {
  display: block;
  width: 100%;
  margin-top: 0.5rem;
  border-radius: 0.875rem;
  background: var(--card);
  overflow: hidden;
}
.sheet-head {
  display: grid;
  gap: 0.25rem;
  padding: 1rem 1rem 0.25rem;
  text-align: center;
}
.sheet-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.sheet-description {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.5;
  color: var(--subtle);
  overflow-wrap: anywhere;
}
.sheet-actions {
  margin-top: 0.75rem;
}
.sheet-actions > .action,
.sheet-cancel {
  display: block;
  width: 100%;
  min-height: 3.25rem;
  font-size: 1.0625rem;
  text-align: center;
  color: var(--link);
  box-shadow: inset 0 1px 0 var(--separator);
}
.sheet-actions > .action:disabled {
  color: var(--subtle);
  opacity: 1;
}
.sheet-actions > .primary:not(.destructive) {
  font-weight: 600;
}
.sheet-actions > .destructive {
  color: var(--destructive);
}
.sheet-cancel {
  font-weight: 600;
  box-shadow: none;
}
/* An action sheet's rows shade under the finger, and under a pointer. */
@container app (width < 43.75em) {
  dialog.sheet-action .sheet-actions > .action:active:not(:disabled),
  dialog.sheet-action .sheet-cancel:active:not(:disabled) {
    background: var(--fill);
  }
  @media (hover: hover) {
    dialog.sheet-action .sheet-actions > .action:hover:not(:disabled),
    dialog.sheet-action .sheet-cancel:hover:not(:disabled) {
      background: var(--fill);
    }
  }
}
/* Rows edge to edge of a group that clips them to its corners: their rings
   go inside, as round as the group. From 700px they are buttons and ring
   outside again (below). */
.sheet-actions > .action:focus-visible,
.sheet-cancel:focus-visible {
  outline-offset: -2px;
  border-radius: 0.875rem;
}
.sheet-close {
  display: none;
}
.sheet-grabber {
  display: none;
}

/* Phones: a card, as iOS presents a form (see the script). The width of the
   screen between its side insets, round at the top only, standing on the
   bottom edge, up to what is left under the insets (`--visible-height`);
   it slides up as it opens. It rises onto the keyboard (`--keyboard-inset`)
   and follows a drag (`--drag`) by `translate`, which the GPU moves without
   laying anything out again, with the keyboard's own easing; the drag is
   followed as it is, with none, and let go with a spring the script
   traces (`linear()`). Its colour runs on below its bottom edge
   (`::after`), so neither rising nor stretching up opens a gap under it;
   the panel clips the content to its corners instead of the card. The
   grabber and the title stay on top with the ✕, the content scrolls under
   them, and the actions are filled buttons under the content, the safe
   area or a little room above the keyboard below them. Only the content
   scrolls by touch: elsewhere a finger moves nothing up or down but the
   card itself (the script). */
@container app (width < 43.75em) {
  dialog.sheet-card {
    inset: var(--app-inset-top) var(--app-inset-right) 0 var(--app-inset-left);
    max-width: none;
    max-height: calc(
      var(--visible-height, 100dvh) - var(--app-inset-top) - 1rem
    );
    padding: 0;
    border-radius: 0.875rem 0.875rem 0 0;
    background: var(--card);
    box-shadow: inset 0 0.5px 0 var(--sheet-edge);
    overflow: visible;
    translate: 0 calc(var(--drag, 0px) - var(--keyboard-inset, 0px));
    transform-origin: 50% -10rem;
    transition:
      translate 250ms cubic-bezier(0.32, 0.72, 0, 1),
      scale 350ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  dialog.sheet-card[data-dragging] {
    transition: none;
  }
  /* Under another sheet (sheet-stack.ts) it steps back as iOS's do: a
     little smaller, scaled towards a point above the screen, so its top
     shows over the one on it should that come up as high. */
  dialog.sheet-card[data-covered] {
    scale: 0.94;
  }
  dialog.sheet-card::after {
    content: '';
    position: absolute;
    top: 100%;
    right: 0;
    left: 0;
    height: 100dvh;
    background: inherit;
    pointer-events: none;
  }
  dialog.sheet-card[open] {
    display: flex;
    flex-direction: column;
    animation: sheet-rise 340ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  /* Capture Accounts: on the sheet's grey, under its grouped cards. */
  dialog.sheet-card.sheet-page {
    background: var(--page);
  }
  .sheet-card .sheet-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    margin: 0;
    padding-bottom: var(--sheet-bottom);
    border-radius: inherit;
    background: none;
    box-shadow: none;
    touch-action: pan-x pinch-zoom;
  }
  dialog.sheet-card[data-keyboard] .sheet-panel {
    padding-bottom: 0.5rem;
  }
  /* What a swipe down starts from, the content aside: the finger's, not
     a scroll's or a selection's. */
  .sheet-card .sheet-head {
    position: relative;
    flex: none;
    padding: 1.375rem 3.5rem 0.5rem;
    touch-action: none;
    -webkit-user-select: none;
    user-select: none;
  }
  .sheet-card .sheet-title {
    font-size: 1.0625rem;
  }
  .sheet-card .sheet-grabber {
    position: absolute;
    top: 0.375rem;
    left: 50%;
    display: block;
    width: 2.25rem;
    height: 0.3125rem;
    border-radius: 0.1875rem;
    background: color-mix(in srgb, var(--subtle) 40%, transparent);
    translate: -50% 0;
  }
  /* As from 700px (below): rings at its ends keep their room. */
  .sheet-card .sheet-body {
    flex: 1 1 auto;
    min-height: 0;
    margin-block: calc(-1 * var(--ring-room));
    padding-block: var(--ring-room);
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-x pan-y pinch-zoom;
  }
  .sheet-card .sheet-actions {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
    padding: 0.75rem 1rem 0;
  }
  .sheet-card .sheet-actions > .action {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 3.125rem;
    padding: 0 1rem;
    border-radius: 0.75rem;
    background: var(--fill);
    color: var(--link);
    font-weight: 600;
    box-shadow: none;
  }
  .sheet-card .sheet-actions > .primary {
    background: var(--primary-fill);
    color: #fff;
  }
  .sheet-card .sheet-actions > .destructive {
    color: var(--destructive);
  }
  .sheet-card .sheet-actions > .destructive.primary {
    background: var(--destructive-fill);
    color: #fff;
  }
  .sheet-card .sheet-actions > .action:disabled {
    opacity: 0.45;
  }
  .sheet-card .sheet-actions > .action:focus-visible {
    outline-offset: 2px;
    border-radius: 0.75rem;
  }
  /* A 40px target, drawn as a smaller grey disc. */
  .sheet-card .sheet-close {
    position: absolute;
    top: 0.625rem;
    right: 0.5rem;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: 50%;
    color: var(--subtle);
  }
  .sheet-card .sheet-close::before {
    content: '';
    position: absolute;
    inset: 0.375rem;
    border-radius: 50%;
    background: var(--fill);
  }
  .sheet-card .sheet-close-icon {
    position: relative;
    width: 1rem;
    height: 1rem;
  }
}
@keyframes sheet-rise {
  from {
    translate: 0 100%;
  }
}

/* From the rail's width up: a dialog in the middle of the window, over the
   same dimmed page as the sheet, set apart besides by its own colour, a
   hairline and a shadow. */
@container app (width >= 43.75em) {
  dialog.sheet-dialog {
    --card: var(--raised);
    --fill: var(--raised-fill);
    /* In the middle of what the insets leave. */
    inset: var(--app-inset-top) var(--app-inset-right) var(--app-inset-bottom)
      var(--app-inset-left);
    width: calc(100vw - var(--app-inset-left) - var(--app-inset-right) - 3rem);
    max-width: 30rem;
    max-height: calc(
      100dvh - var(--app-inset-top) - var(--app-inset-bottom) - 4rem
    );
    padding: 0;
    border: 1px solid var(--raised-border);
    border-radius: 0.875rem;
    background: var(--raised);
    box-shadow: var(--raised-shadow);
    overflow: hidden;
  }
  dialog.sheet-dialog[open] {
    display: flex;
    flex-direction: column;
    margin: auto;
  }
  dialog.sheet-wide,
  dialog.sheet-page {
    max-width: 35rem;
  }
  .sheet-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    margin: 0;
    border-radius: 0;
    background: none;
  }
  .sheet-head {
    flex: none;
    padding: 1.125rem 3.75rem 0.5rem 1rem;
    text-align: left;
  }
  .sheet-title {
    font-size: 1.125rem;
    font-weight: 700;
  }
  /* The content scrolls between the title and the buttons. A scroller
     clips what its children draw past its edges, focus rings included
     (2px wide, 2px out: style.css), so it reaches a ring's width further
     out than its content on each end, into the title's and the buttons'
     padding, and a field at the top or the bottom keeps its whole ring.
     Sideways the content keeps its inset, and rows that run edge to edge
     draw their rings inside (below). */
  .sheet-body {
    flex: 1 1 auto;
    min-height: 0;
    margin-block: calc(-1 * var(--ring-room));
    padding-block: var(--ring-room);
    overflow-y: auto;
  }
  .sheet-actions {
    display: flex;
    flex: none;
    flex-direction: row-reverse;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 0;
    padding: 0.875rem 1rem 1rem;
  }
  .sheet-actions > .action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: auto;
    min-width: 5rem;
    min-height: 2.25rem;
    margin: 0;
    padding: 0 1rem;
    border: 1px solid var(--raised-border);
    border-radius: 0.5rem;
    background: var(--raised);
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 600;
    box-shadow: none;
    transition: background 120ms ease;
  }
  .sheet-actions > .action:active:not(:disabled) {
    background: var(--raised-fill);
  }
  @media (hover: hover) {
    .sheet-actions > .action:hover:not(:disabled) {
      background: var(--raised-fill);
    }
  }
  .sheet-actions > .action:focus-visible {
    outline-offset: 2px;
    border-radius: 0.5rem;
  }
  .sheet-actions > .action:disabled {
    color: var(--text);
    opacity: 0.45;
  }
  .sheet-actions > .primary {
    border-color: transparent;
    background: var(--primary-fill);
    color: #fff;
  }
  .sheet-actions > .primary:active:not(:disabled) {
    background: color-mix(in srgb, var(--primary-fill) 88%, #000);
  }
  @media (hover: hover) {
    .sheet-actions > .primary:hover:not(:disabled) {
      background: color-mix(in srgb, var(--primary-fill) 88%, #000);
    }
  }
  .sheet-actions > .primary:disabled {
    color: #fff;
  }
  /* Red: filled when it is what the dialog is for, else red words on the
     left, away from the others. */
  .sheet-actions > .destructive {
    color: var(--destructive);
  }
  .sheet-actions > .destructive:not(.primary) {
    margin-right: auto;
  }
  .sheet-actions > .destructive.primary {
    background: var(--destructive-fill);
    color: #fff;
  }
  .sheet-actions > .destructive.primary:active:not(:disabled) {
    background: color-mix(in srgb, var(--destructive-fill) 88%, #000);
  }
  @media (hover: hover) {
    .sheet-actions > .destructive.primary:hover:not(:disabled) {
      background: color-mix(in srgb, var(--destructive-fill) 88%, #000);
    }
  }
  .sheet-cancel {
    display: none;
  }
  .sheet-close {
    position: absolute;
    top: 0.75rem;
    right: 0.75rem;
    display: grid;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 50%;
    color: var(--subtle);
  }
  .sheet-close:active:not(:disabled) {
    background: var(--raised-fill);
    color: var(--text);
  }
  @media (hover: hover) {
    .sheet-close:hover:not(:disabled) {
      background: var(--raised-fill);
      color: var(--text);
    }
  }
  .sheet-page .sheet-title {
    font-size: 1.0625rem;
  }
  .sheet-page .sheet-body {
    padding-bottom: 0.5rem;
  }
  dialog.sheet-page {
    --subtle: var(--sheet-subtle);
    --card-edge: transparent;
    background: var(--raised-page);
  }
}
@media (prefers-reduced-motion: reduce) {
  .sheet-actions > .action {
    transition: none;
  }
  dialog.sheet-card[open] {
    animation: none;
  }
  dialog.sheet-card {
    transition: none;
  }
  dialog.sheet-card[data-covered] {
    scale: none;
  }
}
</style>
