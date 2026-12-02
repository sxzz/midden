<script setup vapor lang="ts">
import { onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { filterSlot } from '../aside'
import QueryBox from './QueryBox.vue'
// The desktop sidebar's frame, as X has it beside the column: a search box
// at the top while `search` names what it searches, the page's boxes, then
// the small print. The owner's app (SideAside) and a public link
// (ShareAside) fill it; the owner's box takes the query language (`query`).
defineProps<{
  search?: string
  query?: boolean
  /** A list is shown: its filter card goes at the top (see `filterSlot`). */
  filters?: boolean
}>()
const emit = defineEmits<{ search: [q: string] }>()
const slot = useTemplateRef<HTMLElement>('slotEl')
watch(slot, (el) => (filterSlot.value = el ?? null), { immediate: true })
onUnmounted(() => {
  if (filterSlot.value === slot.value) filterSlot.value = null
})
const text = shallowRef('')
function submit() {
  const q = text.value.trim()
  if (!q) return
  emit('search', q)
  text.value = ''
}
</script>

<template>
  <!-- Sticky as the row's item, as the rail (see SideRail): 350px wide, 30px
       from the column as X's; narrower until 1100px, so the rail, the column
       and it fit from 1000px (layout.ts, style.css). -->
  <aside
    class="ml-[var(--sidebar-gap)] flex-none w-[var(--sidebar-width)] self-start top-[var(--app-inset-top)] sticky"
    aria-label="侧栏"
  >
    <!-- A long sidebar scrolls on its own, and only up and down. Scrolling
         clips the sides too, so it keeps 1px of room beyond the boxes for
         their edge (--card-edge, a ring outside them). -->
    <div
      class="px-px pb-[max(2rem,var(--app-inset-bottom))] max-h-[calc(100dvh-var(--app-inset-top))] [scrollbar-width:none] overflow-x-hidden overflow-y-auto -mx-px"
    >
      <div
        v-if="search && query"
        class="text-subtle mb-3 py-1.5 bg-page block top-0 sticky z-2"
      >
        <QueryBox
          v-model="text"
          :placeholder="search"
          :label="search"
          @submit="submit"
        />
      </div>
      <form
        v-else-if="search"
        class="text-subtle mb-3 py-1.5 bg-page flex items-center top-0 sticky z-2"
        role="search"
        @submit.prevent="submit"
      >
        <span
          class="i-lucide-search size-4.5 pointer-events-none left-4 absolute"
          aria-hidden="true"
        />
        <input
          v-model="text"
          type="search"
          class="text-text pl-11 pr-4 border border-transparent rounded-full border-solid bg-fill h-10.5 w-full text-15 placeholder:text-subtle focus:(outline-none border-link bg-page)"
          :placeholder="search"
          :aria-label="search"
          maxlength="500"
          enterkeyhint="search"
        />
      </form>
      <div :class="search ? 'pt-0' : 'pt-3'">
        <!-- What the page needs said first: above even the filter card. -->
        <slot name="top" />
        <div v-if="filters" ref="slotEl" />
        <slot />
      </div>
      <footer
        class="text-subtle px-4 flex flex-wrap gap-x-3 gap-y-1 text-13 [&_a]:text-subtle [@media(hover:hover)]:[&_a:hover]:underline"
      >
        <slot name="footer" />
      </footer>
    </div>
  </aside>
</template>

<!-- What the sidebars put in the frame, shared with FilterCard's box (its
     own classes are shortcuts: `aside-more`, `aside-row`, … in uno.config.ts).
     Kept as CSS for the child and pseudo-element selectors. -->
<style>
.aside-box {
  display: block;
  margin: 0 0 1rem;
  padding: 0 0 0.5rem;
  border-radius: 1rem;
  background: var(--card);
  box-shadow: 0 0 0 1px var(--card-edge);
  overflow: hidden;
}
/* The box clips what runs edge to edge in it, and the sidebar clips at its
   sides: rows and links there are ringed inside. */
.aside-box > :focus-visible {
  outline-offset: -2px;
}
.aside-box > h2 {
  margin: 0;
  padding: 0.75rem 1rem 0.375rem;
  font-size: 1.1875rem;
  font-weight: 800;
  line-height: 1.3;
}
/* How far an update is, as the records' list draws it. */
.aside-progress {
  display: block;
  width: 100%;
  height: 0.25rem;
  margin-top: 0.5rem;
  border: 0;
  border-radius: 0.125rem;
  background: var(--fill);
  accent-color: var(--link);
  appearance: none;
  overflow: hidden;
}
.aside-progress::-webkit-progress-bar {
  background: var(--fill);
}
.aside-progress::-webkit-progress-value {
  background: var(--link);
  transition: width 300ms ease;
}
.aside-progress::-moz-progress-bar {
  background: var(--link);
}
</style>
