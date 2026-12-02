<script setup vapor lang="ts">
import { useId, watch } from 'vue'
import type { Tag } from '../../api'
const props = defineProps<{
  /** Names the group for assistive tech; the visible heading stays outside,
      so each caller can match its own surrounding typography. */
  label: string
  tags: Tag[]
  /** Several tags at once; otherwise the chips behave as radio buttons. */
  multiple?: boolean
  /** Single choice only: a leading chip standing for "no tag selected". */
  allLabel?: string
}>()
const selected = defineModel<string[]>({ required: true })
// Radios only form a group per `name`, so two groups on one page must differ.
const group = useId()
// The model changes only once the parent renders again; picks made before
// that build on the last one instead of the stale model.
let pending: string[] | undefined
watch(selected, () => (pending = undefined))
function pick(id: string) {
  const current = pending ?? selected.value
  pending = !props.multiple
    ? id
      ? [id]
      : []
    : current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]
  selected.value = pending
}
// Selection reads as a tinted, ringed pill, which stays legible in both
// themes where a solid accent fill would not.
const ON =
  'bg-link/16 text-link font-semibold shadow-[inset_0_0_0_1.5px_var(--link)]'
const OFF =
  'bg-fill group-hover:bg-[color-mix(in_srgb,var(--text)_7%,var(--fill))]'
// The pill stays 34px so a long vocabulary reads as one block; the label's
// invisible inset restores a comfortable target for a thumb. A save in
// flight disables the enclosing fieldset; the chips say so.
const LABEL =
  'group relative max-w-full inline-flex cursor-pointer select-none before:(absolute inset-x-0 content-empty -inset-y-1.25)'
const PILL =
  'min-h-8.5 inline-flex items-center rounded-full px-3.25 py-1.5 text-14 leading-[1.3] [overflow-wrap:anywhere] [transition:background-color_.15s_ease,box-shadow_.15s_ease,scale_.12s_ease] group-active:scale-97 peer-disabled:opacity-50 peer-focus-visible:[outline:2px_solid_var(--link)] peer-focus-visible:outline-offset-2 motion-reduce:(transition-none group-active:scale-100)'
// The input stays for the keyboard and screen readers, not for the eye.
const INPUT =
  'peer absolute m-0 size-px overflow-hidden whitespace-nowrap border-0 p-0 [clip-path:inset(50%)]'
</script>

<template>
  <div
    class="px-1 py-1.5 flex flex-wrap gap-2 max-h-57 overflow-auto -mx-1 -my-1.5"
    :role="multiple ? 'group' : 'radiogroup'"
    :aria-label="label"
  >
    <label v-if="allLabel" :class="LABEL">
      <input
        :class="INPUT"
        type="radio"
        :name="group"
        :checked="!selected.length"
        @change="pick('')"
      /><span :class="[PILL, !selected.length ? ON : OFF]">{{ allLabel }}</span>
    </label>
    <label v-for="tag in tags" :key="tag.id" :class="LABEL">
      <input
        :class="INPUT"
        :type="multiple ? 'checkbox' : 'radio'"
        :name="group"
        :checked="selected.includes(tag.id)"
        @change="pick(tag.id)"
      /><span :class="[PILL, selected.includes(tag.id) ? ON : OFF]">{{
        tag.name
      }}</span>
    </label>
  </div>
</template>
