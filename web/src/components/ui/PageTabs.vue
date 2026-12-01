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
  <nav class="page-tabs row-chip" :aria-label="label">
    <AppLink
      v-for="tab in tabs"
      :key="tab.label"
      class="page-tab"
      :class="{ on: tab.on }"
      :to="tab.to"
      :replace="replace"
      :aria-current="tab.on ? 'page' : undefined"
      @navigate="tabFeedback(tab.on)"
    >
      <span class="text">{{ tab.label }}</span>
    </AppLink>
    <slot name="end" />
  </nav>
</template>

<style scoped>
.page-tabs {
  position: sticky;
  top: calc(var(--app-inset-top) + var(--page-header-height, 0px));
  z-index: 9;
  display: flex;
  align-items: stretch;
  height: 53px;
  margin: 0 0 12px;
  background: color-mix(in srgb, var(--page) 85%, transparent);
  -webkit-backdrop-filter: saturate(180%) blur(12px);
  backdrop-filter: saturate(180%) blur(12px);
  box-shadow: inset 0 -1px 0 var(--separator);
}
.page-tab {
  display: flex;
  flex: 1;
  justify-content: center;
  min-width: 0;
  color: var(--subtle);
  font-size: 15px;
  font-weight: 500;
  transition: background 120ms ease;
}
.page-tab:active {
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
@media (hover: hover) {
  .page-tab:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }
}
.page-tab:focus-visible {
  outline-offset: -2px;
  border-radius: 0;
}
/* The label and the bar under it are as wide as the words. */
.text {
  position: relative;
  display: flex;
  align-items: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-tab.on {
  color: var(--text);
  font-weight: 700;
}
.page-tab.on .text::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 4px;
  border-radius: 999px;
  background: var(--link);
}
@container app (width < 43.75em) {
  :global(html.host-control-row .page-tabs) {
    gap: 2px;
    padding: 2px;
  }
  :global(html.host-control-row .page-tabs .page-tab) {
    flex: 0 1 auto;
    padding: 0 10px;
    border-radius: 999px;
    font-size: 13px;
  }
  :global(html.host-control-row .page-tabs .page-tab.on) {
    background: color-mix(in srgb, var(--text) 10%, transparent);
  }
  :global(html.host-control-row .page-tabs .page-tab.on .text::after) {
    display: none;
  }
  :global(html.host-control-row .page-tabs .page-tab:focus-visible) {
    border-radius: 999px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .page-tab {
    transition: none;
  }
}
</style>
