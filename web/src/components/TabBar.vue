<script setup vapor lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useTabLinks } from '../composables/useTabLinks'
import {
  barHidden,
  barSettling,
  nextScroll,
  scrollStart,
  settleBar,
  shownTabs,
  tabBarSuppressed,
} from '../tabbar'
import AppLink from './ui/AppLink.vue'
import TabIcon from './ui/TabIcon.vue'
// The bottom bar of the owner's app on a phone: Explore, Relations, Settings. It slides
// away while the page scrolls down and back as soon as it scrolls up, as
// X's does. Wider windows have the rail (SideRail) instead.
// Away, it is also invisible once it has slid off: Safari 26 on iOS keeps
// colouring the room under its toolbar after a fixed bar that has left the
// edge but is still visible, and the page shows there instead.
const route = useRoute()
const { active, links, tap } = useTabLinks()
const scroll = shallowRef(scrollStart())
/**
 * On a touch screen the keyboard is up while a text field has focus; the
 * bar would ride on top of it and cover what is being typed.
 */
const typing = shallowRef(false)
const touch = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches
const TEXT = 'textarea, [contenteditable], input'
const NOT_TEXT =
  /^(?:button|checkbox|color|file|image|radio|range|reset|submit)$/
function isTextField(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    target.matches(TEXT) &&
    (!(target instanceof HTMLInputElement) || !NOT_TEXT.test(target.type))
  )
}
function focusIn(event: FocusEvent) {
  typing.value = touch() && isTextField(event.target)
}
function focusOut(event: FocusEvent) {
  typing.value = touch() && isTextField(event.relatedTarget)
}
const hidden = computed(() =>
  barHidden({
    scrolled: scroll.value.hidden,
    typing: typing.value,
    suppressed: tabBarSuppressed.value.size > 0,
  }),
)
// A page shown again restores its scroll position; that jump is not the
// reader scrolling, so the bar stays up for a moment after each change.
function onScroll() {
  const y = window.scrollY
  if (barSettling()) {
    scroll.value = scrollStart(y)
    return
  }
  const max = document.documentElement.scrollHeight - window.innerHeight
  scroll.value = nextScroll(scroll.value, y, max)
}
watch(
  () => route.fullPath,
  () => {
    settleBar(400)
    scroll.value = scrollStart(window.scrollY)
  },
)
// The page pads itself for the bar and the toast rises above it, keyed on
// the body so both read it wherever they sit.
watch(
  hidden,
  (value) => {
    document.body.dataset.tabBar = value ? 'hidden' : 'shown'
  },
  { immediate: true },
)
onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true })
  document.addEventListener('focusin', focusIn)
  document.addEventListener('focusout', focusOut)
})
onUnmounted(() => {
  window.removeEventListener('scroll', onScroll)
  document.removeEventListener('focusin', focusIn)
  document.removeEventListener('focusout', focusOut)
  delete document.body.dataset.tabBar
})
</script>

<template>
  <nav
    class="pb-[var(--tab-bar-inset)] pl-[var(--app-inset-left)] pr-[var(--app-inset-right)] frosted bg-card/88 shadow-[0_-1px_0_var(--separator)] [transition:translate_220ms_ease,opacity_220ms_ease,visibility_220ms] inset-x-0 bottom-0 fixed z-20 data-[hidden]:(opacity-0 invisible pointer-events-none translate-y-full) motion-reduce:transition-none"
    :data-hidden="hidden ? '' : undefined"
    aria-label="主导航"
    data-tab-bar-nav
    @click.capture="tap"
  >
    <div class="mx-auto flex h-[var(--tab-bar-height)] max-w-140">
      <AppLink
        v-for="tab in shownTabs()"
        :key="tab.value"
        class="group text-subtle leading-[1.2] flex flex-1 flex-col gap-0.5 min-w-0 items-center justify-center text-11 aria-[current=page]:(text-text font-semibold) focus-visible:(outline-offset--4 rounded-xl)"
        :to="links[tab.value]"
        :data-tab="tab.value"
        :aria-current="active === tab.value ? 'page' : undefined"
      >
        <TabIcon
          :name="tab.value"
          :active="active === tab.value"
          class="size-6 transition-transform duration-120 group-active:scale-90 motion-reduce:transition-none"
        />
        <span>{{ tab.label }}</span>
      </AppLink>
    </div>
  </nav>
</template>

<style>
:root {
  --tab-bar-height: 3.25rem;
  /* The home indicator's, or Telegram's (style.css). */
  --tab-bar-inset: var(--app-inset-bottom);
}
/* Room the page keeps below its content while the bar is on it, hidden for
   now or not, so a list never ends behind it. */
body[data-tab-bar] {
  --tab-bar-space: calc(var(--tab-bar-height) + var(--tab-bar-inset));
}
/* What floats above the bottom edge (the toast) rises above it when up. */
body[data-tab-bar='shown'] {
  --tab-bar-offset: var(--tab-bar-space);
}
</style>
