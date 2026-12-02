<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import {
  briefFetchNote,
  defaultRelMin,
  fetchNote,
  perspectiveName,
  relationChip,
  RELS,
  type Rel,
} from '../relation-filter'
import PerspectivePicker from './PerspectivePicker.vue'
import type { Perspective } from '../api'
// The relations section of the filters: whose follows, which of them, and with
// several accounts, how many of them an account must relate to.
defineProps<{
  /** The accounts folded to two rows, kept under this name (useFold). */
  fold?: string
}>()
const relOf = defineModel<string[]>('relOf', { required: true })
const rel = defineModel<Rel | ''>('rel', { required: true })
/** The threshold; 0 for the default. */
const relMin = defineModel<number>('relMin', { required: true })
const emit = defineEmits<{
  /** The filter in the summary's words, empty without one. */
  summary: [text: string]
}>()
const known = shallowRef<Record<string, Perspective>>({})
const selected = computed({
  get: () => relOf.value,
  set(value: string[]) {
    // Picking an account starts from whom it follows.
    rel.value = value.length ? rel.value || 'following' : ''
    // A threshold beyond the accounts left falls back to the default.
    if (relMin.value > value.length || value.length < 2) relMin.value = 0
    relOf.value = value
  },
})
const min = computed(() => relMin.value || defaultRelMin(relOf.value.length))
function step(by: number) {
  const value = Math.min(relOf.value.length, Math.max(1, min.value + by))
  relMin.value = value === defaultRelMin(relOf.value.length) ? 0 : value
}
const nameOf = (key: string) => perspectiveName(key, known.value[key])
const notes = computed(() => {
  const mode = rel.value
  if (!mode) return []
  if (relOf.value.length === 1) {
    const one = known.value[relOf.value[0]!]
    return one ? [fetchNote(one, mode)] : []
  }
  return relOf.value.flatMap((key) =>
    known.value[key]
      ? [briefFetchNote(nameOf(key), known.value[key], mode)]
      : [],
  )
})
watch(
  () =>
    relOf.value.length && rel.value
      ? relationChip(rel.value, relOf.value.map(nameOf), min.value)
      : '',
  (text) => emit('summary', text),
  { immediate: true },
)
</script>

<template>
  <div class="relation">
    <PerspectivePicker
      v-model="selected"
      label="关系"
      :fold="fold"
      @known="(value) => (known = value)"
    />
    <div v-if="relOf.length" class="px-inset pb-3">
      <!-- Five ways in two rows: either way and both, then one way only. -->
      <div
        class="p-0.5 rounded-2.25 bg-fill gap-0.5 grid grid-cols-6"
        role="radiogroup"
        aria-label="关系方向"
      >
        <label
          v-for="(option, i) in RELS"
          :key="option.value"
          :class="i < 3 ? 'col-span-2' : 'col-span-3'"
          class="cursor-pointer relative"
          ><input
            v-model="rel"
            type="radio"
            class="peer m-0 size-px [clip-path:inset(50%)] absolute overflow-hidden"
            :value="option.value"
          /><span
            class="px-2 py-1.5 text-center rounded-1.75 block whitespace-nowrap text-13 peer-checked:(font-semibold bg-card shadow-[0_1px_2px_rgba(0,0,0,0.12)]) peer-focus-visible:(outline-offset-1 [outline:2px_solid_var(--link)])"
            >{{ option.label }}</span
          ></label
        >
      </div>
      <div
        v-if="relOf.length > 1"
        class="mt-2.5 flex gap-2 items-center text-14"
        role="group"
        aria-label="至少几人"
      >
        <span class="text-subtle">至少</span>
        <button
          type="button"
          class="text-text leading-none rounded-full bg-fill grid size-8 place-items-center text-18 disabled:opacity-35"
          aria-label="减少"
          :disabled="min <= 1"
          @click="step(-1)"
        >
          −
        </button>
        <output
          class="font-semibold text-center min-w-[1.5em] tabular-nums"
          aria-live="polite"
          >{{ min }}</output
        >
        <button
          type="button"
          class="text-text leading-none rounded-full bg-fill grid size-8 place-items-center text-18 disabled:opacity-35"
          aria-label="增加"
          :disabled="min >= relOf.length"
          @click="step(1)"
        >
          +
        </button>
        <span class="text-subtle">人 / 共{{ relOf.length }}人</span>
      </div>
      <ul
        v-if="notes.length"
        class="note text-subtle leading-[1.5] mx-0 mb-0 mt-2 p-0 list-none text-12"
      >
        <li v-for="note in notes" :key="note">{{ note }}</li>
      </ul>
    </div>
  </div>
</template>
