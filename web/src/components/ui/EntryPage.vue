<script setup vapor lang="ts">
import { useAttrs, useSlots, type Component } from 'vue'
import { provideEntry } from '../../entry-state'
/**
 * The frame of one page of history in the page cache: it shows the view
 * (`is`, with the attributes and slots given) and tells everything inside
 * which entry of history it is shown for (entry-state), also what mounts
 * after another page took its place on screen. Keyed by the page, so each
 * page has a view of its own, kept as it was left; a frame in the cache
 * keeps the entry it was last shown for.
 *
 * `is` is the route's component itself (route-view.ts), not the instance
 * the Vapor RouterView would make, so the frame and its view are made
 * under the page cache's key. The view's props come in as attributes
 * rather than in a slot: the cache holds a hidden frame's attributes as
 * they were, while a slot would be read again whenever its props change,
 * handing the page shown now's props to the view of another.
 */
defineOptions({ inheritAttrs: false })
const props = defineProps<{
  /** The entry shown; none for a view shared by several pages (Settings). */
  entry?: string
  is: Component
}>()
const attrs = useAttrs()
const slots = useSlots()
// Without one, what is inside belongs to the entry shown as it mounts.
if (props.entry) provideEntry(() => props.entry!)
</script>

<template>
  <component :is="is" v-bind="attrs">
    <template v-for="(_, name) in slots" #[name]="scope">
      <slot :name="name" v-bind="scope ?? {}" />
    </template>
  </component>
</template>
