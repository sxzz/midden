<script setup vapor lang="ts">
import { computed, shallowRef, useTemplateRef } from 'vue'
import { useFold } from '../../composables/useFold'
import { composing } from '../../composing'
import ChevronIcon from './ChevronIcon.vue'
import FoldToggle from './FoldToggle.vue'
const props = withDefaults(
  defineProps<{
    label: string
    /**
     * `detail` is a quiet aside, such as a count; it is not announced.
     * `sub` is a second name read with the label, such as a handle.
     */
    options: { value: string; label: string; sub?: string; detail?: string }[]
    searchable?: boolean
    /** The parent searches (`search`) and pages (`more`) the options. */
    remote?: boolean
    /** Labels for selected values that are not among the options. */
    names?: Record<string, string>
    loading?: boolean
    more?: boolean
    /** One value at most: picking replaces it and closes the list. */
    single?: boolean
    /** What the summary reads with nothing picked. */
    empty?: string
    /**
     * The options folded to two rows under this name of the entry's state
     * (useFold); without it, they scroll within a box of their own.
     */
    fold?: string
  }>(),
  { searchable: true, empty: '全部' },
)
const emit = defineEmits<{ search: [query: string]; more: []; open: [] }>()
const selected = defineModel<string[]>({ required: true })
const query = shallowRef('')
const open = shallowRef(false)
const dropdown = useTemplateRef<HTMLDetailsElement>('dropdown')
const choices = computed(() => {
  if (props.remote) return props.options
  const options = [...props.options]
  for (const value of selected.value)
    if (!options.some((option) => option.value === value))
      options.push({ value, label: value })
  if (!props.searchable) return options
  return options.filter((option) =>
    option.label.toLocaleLowerCase().includes(query.value.toLocaleLowerCase()),
  )
})
const summary = computed(
  () =>
    selected.value
      .map(
        (value) =>
          props.options.find((option) => option.value === value)?.label ||
          props.names?.[value] ||
          value,
      )
      .join('、') || props.empty,
)
function toggle(value: string) {
  if (props.single) {
    const picked = !selected.value.includes(value)
    selected.value = picked ? [value] : []
    if (picked && dropdown.value) dropdown.value.open = false
    return
  }
  selected.value = selected.value.includes(value)
    ? selected.value.filter((item) => item !== value)
    : [...selected.value, value]
}
function close(event: KeyboardEvent) {
  // The search field's input method cancelling its text.
  if (composing(event)) return
  event.preventDefault()
  if (dropdown.value) {
    dropdown.value.open = false
    dropdown.value.querySelector('summary')?.focus()
  }
}
const list = useTemplateRef<HTMLElement>('list')
const folding = useFold(list, props.fold, () => [choices.value, props.more])
// Lists that do not fold (authors, the accounts a comparison adds) scroll
// inside a box of their own.
const scrolls = !props.fold
const steps: Record<string, number> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
}
function navigate(event: KeyboardEvent) {
  if (!(event.key in steps) && !['Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const buttons = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(
      '[role="option"]',
    ),
  ]
  let index = buttons.indexOf(event.target as HTMLButtonElement)
  if (event.key === 'Home') index = 0
  else if (event.key === 'End') index = buttons.length - 1
  else index = (index + steps[event.key]! + buttons.length) % buttons.length
  buttons[index]?.focus()
}
</script>

<template>
  <details
    ref="dropdown"
    class="multi-select text-15"
    @keydown.esc="close"
    @toggle="
      (event: Event) => {
        open = (event.target as HTMLDetailsElement).open
        if (open) emit('open')
      }
    "
  >
    <!-- A row of the card it sits in, which clips it: ringed inside. -->
    <summary
      class="px-inset py-0.5 list-none pressable flex gap-3 min-h-11 cursor-pointer items-center focus-visible:(outline-offset--2 rounded) [&::-webkit-details-marker]:hidden"
      :aria-label="label"
    >
      <span>{{ label }}</span><span
        class="text-link ml-auto max-w-[65%] truncate"
        >{{ summary }}</span
      >
      <!-- The value ends where a select's does, 2px before its chevron. -->
      <ChevronIcon class="-ml-2.5" :open="open" />
    </summary>
    <div class="px-inset pb-2.5">
      <!-- Apart from the heading row by what a section's heading leaves
           above its chips (标签, 媒体类型). -->
      <input
        v-if="searchable"
        v-model="query"
        class="mt-2 p-2 border-0 rounded-lg bg-fill min-h-10 w-full"
        type="search"
        :aria-label="`搜索${label}`"
        placeholder="搜索"
        @keydown.enter.prevent
        @input="remote && emit('search', query)"
      />
      <button
        v-if="selected.length"
        type="button"
        class="text-link min-h-10"
        @click="selected = []"
      >
        清空选择
      </button>
      <!-- Tags wrap inline: the whole vocabulary is visible at a glance
           instead of one narrow scrolling column of rows. -->
      <div
        ref="list"
        role="listbox"
        :aria-label="label"
        :aria-multiselectable="!single"
        class="mx-[calc(-1*var(--ring-room))] pb-[var(--ring-room)] pl-[var(--ring-room)] pr-[var(--ring-room)] pt-2 flex flex-wrap gap-2"
        :class="{ 'max-h-55 overflow-y-auto': scrolls }"
        :style="folding.style.value"
        @keydown="navigate"
        @focusin="folding.reveal"
      >
        <button
          v-for="option in choices"
          :key="option.value"
          type="button"
          role="option"
          class="leading-[1.3] px-3.25 py-1.5 text-left rounded-full bg-fill max-w-full min-h-8.5 [overflow-wrap:anywhere] [transition:background-color_.15s_ease] text-14 aria-selected:(text-link font-semibold bg-link/16 shadow-[inset_0_0_0_1.5px_var(--link)]) motion-reduce:transition-none"
          :aria-selected="selected.includes(option.value)"
          @click="toggle(option.value)"
        >
          {{ option.label
          }}<span v-if="option.sub" class="text-subtle font-normal">{{
            ` ${option.sub}`
          }}</span
          ><span
            v-if="option.detail"
            class="text-subtle font-normal ml-1.5 tabular-nums text-12"
            aria-hidden="true"
            >{{ option.detail }}</span
          >
        </button>
        <button
          v-if="more"
          type="button"
          class="text-link px-3.25 py-1.5 min-h-8.5 text-14 disabled:text-subtle"
          :disabled="loading"
          :aria-busy="loading"
          @click="emit('more')"
        >
          加载更多
        </button>
      </div>
      <FoldToggle
        v-if="folding.overflows.value"
        :expanded="folding.expanded.value"
        :count="choices.length"
        @toggle="folding.toggle"
      />
      <div
        v-if="loading && !choices.length"
        class="skeleton pb-0.5 pt-2 flex flex-wrap gap-2"
        role="status"
        :aria-label="`正在加载${label}`"
      >
        <span
          v-for="n in 4"
          :key="n"
          class="rounded-full bg-[length:240%_100%] bg-[linear-gradient(100deg,var(--fill)_25%,var(--card)_45%,var(--fill)_65%)] h-8.5 w-16 animate-[skeleton-shimmer_1.5s_ease-in-out_infinite] motion-reduce:animate-none"
        />
      </div>
      <p v-else-if="!choices.length" class="text-subtle text-13">没有匹配项</p>
    </div>
  </details>
</template>
