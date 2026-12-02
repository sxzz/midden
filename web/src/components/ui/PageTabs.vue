<script setup vapor lang="ts">
import { haptic } from '../../haptics'
import AppLink from './AppLink.vue'
import type { RouteLocationRaw } from 'vue-router'
// A page's tabs, as X's home has them: the labels share the width, the open
// one is bold over a short rounded bar, the others grey; a thin line under
// all of them. Each tab is a page of its own (a link). `end` holds a button
// at the right, where X has its +. Stays under the header as the page
// scrolls. In Telegram's fullscreen on a phone it is a segmented chip in
// the row of Telegram's controls instead (style.css's `.row-chip`).
defineProps<{
  label: string
  tabs: { label: string; to: RouteLocationRaw; on: boolean }[]
  /** Switching tabs replaces the address rather than adding to history. */
  replace?: boolean
}>()
// Another tab chosen ticks, as a segmented control does.
function tabFeedback(selected: boolean) {
  if (!selected) haptic('selection')
}
</script>

<template>
  <nav
    class="page-tabs row-chip mb-3 bg-page/85 flex h-13.25 shadow-[inset_0_-1px_0_var(--separator)] items-stretch top-[calc(var(--app-inset-top)+var(--page-header-height,0px))] sticky z-9 backdrop-blur-[0.75rem] backdrop-saturate-180"
    :aria-label="label"
  >
    <AppLink
      v-for="tab in tabs"
      :key="tab.label"
      class="page-tab group text-subtle font-medium flex flex-1 min-w-0 [transition:background_120ms_ease] justify-center text-15 aria-[current=page]:(text-text font-bold) focus-visible:(outline-offset--2 rounded-none) active:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] motion-reduce:transition-none"
      :to="tab.to"
      :replace="replace"
      :aria-current="tab.on ? 'page' : undefined"
      @navigate="tabFeedback(tab.on)"
    >
      <span
        class="page-tab-text flex truncate items-center relative group-aria-[current=page]:after:(rounded-full bg-link h-1 content-empty inset-x-0 bottom-0 absolute)"
        >{{ tab.label }}</span
      >
    </AppLink>
    <slot name="end" />
  </nav>
</template>

<style scoped>
/* In Telegram's control row on a phone the tabs are a chip: the bar gives
   way to a filled segment. Ancestor conditions utilities cannot say. */
@container app (width < 43.75em) {
  :global(html.host-control-row .page-tabs) {
    gap: 0.125rem;
    padding: 0.125rem;
  }
  :global(html.host-control-row .page-tabs .page-tab) {
    flex: 0 1 auto;
    padding: 0 0.625rem;
    border-radius: 999px;
    font-size: 0.8125rem;
  }
  :global(html.host-control-row .page-tabs .page-tab[aria-current='page']) {
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  :global(
    html.host-control-row
      .page-tabs
      .page-tab[aria-current='page']
      .page-tab-text::after
  ) {
    display: none;
  }
  :global(html.host-control-row .page-tabs .page-tab:focus-visible) {
    border-radius: 999px;
  }
}
</style>
