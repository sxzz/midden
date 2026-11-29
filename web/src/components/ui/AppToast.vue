<script setup vapor lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { toastState } from '../../composables/useToast'

// Sheets, dialogs and the viewer are modal dialogs in the top layer
// (`showModal`): no z-index lifts anything over them, and the rest of the
// page is inert under them, out of reach of a pointer and of a screen
// reader. So while a toast shows, its region goes into the topmost open
// modal dialog, and back here once the toast is gone or no dialog is open
// (an empty status region would only clutter the dialog's own); and it is
// itself in the top layer (`popover="manual"`), shown again on top whenever
// a toast comes or a dialog opens, so popovers (menus) shown before it do
// not cover it either.
const home = useTemplateRef<HTMLElement>('home')
const region = useTemplateRef<HTMLElement>('region')
/** Modal dialogs as they opened, the last on top. */
const opened: HTMLDialogElement[] = []

function modal(dialog: HTMLDialogElement) {
  if (!dialog.isConnected || !dialog.open) return false
  try {
    return dialog.matches(':modal')
  } catch {
    // No :modal (older browsers): any open dialog.
    return true
  }
}
function raise(el: HTMLElement) {
  // Without popovers (older browsers), z-index is all there is.
  if (!el.showPopover) return
  if (el.matches(':popover-open')) el.hidePopover()
  el.showPopover()
}
/** Where the region belongs now, put there and on top. */
function place() {
  const el = region.value
  if (!el) return
  while (opened.length && !modal(opened.at(-1)!)) opened.pop()
  const shown = !!toastState.value
  const host = (shown && opened.at(-1)) || home.value
  if (host && el.parentElement !== host) host.append(el)
  // Left alone with nothing to show: showing a popover again as a dialog
  // closes would get between the dialog and the focus it gives back.
  if (shown || !el.matches(':popover-open')) raise(el)
}
watch(toastState, place)
let observer: MutationObserver | undefined
onMounted(() => {
  place()
  observer = new MutationObserver((records) => {
    for (const { target } of records) {
      if (!(target instanceof HTMLDialogElement)) continue
      const at = opened.indexOf(target)
      if (at !== -1) opened.splice(at, 1)
      if (modal(target)) opened.push(target)
    }
    place()
  })
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['open'],
  })
})
onBeforeUnmount(() => {
  observer?.disconnect()
  // Back home, so it goes with this component.
  if (region.value && home.value) home.value.append(region.value)
})
</script>

<template>
  <div ref="home" class="toast-home">
    <div
      ref="region"
      class="toast-region"
      popover="manual"
      data-layer="passive"
      role="status"
      aria-live="polite"
    >
      <p v-if="toastState" :key="toastState.id" class="toast">
        {{ toastState.text }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.toast-home {
  display: contents;
}
.toast-region {
  position: fixed;
  /* Above the bottom bar while it is up. */
  inset: auto 0
    max(
      24px,
      calc(var(--app-inset-bottom) + 12px),
      calc(var(--tab-bar-offset, 0px) + 12px)
    );
  transition: bottom 220ms ease;
  z-index: 50;
  display: flex;
  justify-content: center;
  /* What a popover is given by default: none of it. */
  width: auto;
  height: auto;
  margin: 0;
  border: 0;
  padding: 0 calc(var(--app-inset-right) + var(--gutter)) 0
    calc(var(--app-inset-left) + var(--gutter));
  overflow: visible;
  background: none;
  color: inherit;
  font: inherit;
  pointer-events: none;
}
.toast {
  max-width: 480px;
  margin: 0;
  padding: 10px 16px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.82);
  color: #fff;
  font-size: 14px;
  line-height: 1.45;
  text-align: center;
  animation: toast-in 180ms ease-out;
}
@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .toast {
    animation: none;
  }
}
</style>
