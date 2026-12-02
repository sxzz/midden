<script setup vapor lang="ts">
import { useTemplateRef, watch } from 'vue'
import { useFold } from '../../composables/useFold'
import FoldToggle from './FoldToggle.vue'
/**
 * Choices a list filters by (tags, media) as pills with three states:
 * wanted, excluded, neither. Choices that cover everything and exclude
 * one another (post types, platforms) are `exhaustive`: two states, since
 * excluding one is wanting the others, and wanting all is no filter.
 */
const props = defineProps<{
  /** Names the group for assistive tech; the heading stays outside. */
  label: string
  /** `icon`: a presetIcons class drawn before the name. */
  options: { id: string; name: string; icon?: string }[]
  /**
   * Every item is one of the options, and one only: a pill is wanted or
   * not, and all of them wanted is none (`全部`).
   */
  exhaustive?: boolean
  /**
   * Folded to two rows under this name of the entry's state (useFold);
   * without it, all of them always.
   */
  fold?: string
}>()
/** Choices it should have. */
const include = defineModel<string[]>('include', { required: true })
/** Choices it must not have. */
const exclude = defineModel<string[]>('exclude', { default: () => [] })
// The models change only once the parent renders again; picks made before
// that build on the last one instead of the stale models.
type Lists = { include: string[]; exclude: string[] }
let pending: Lists | undefined
watch([include, exclude], () => (pending = undefined))
const stateIn = (lists: Lists, id: string) =>
  lists.include.includes(id)
    ? 'include'
    : lists.exclude.includes(id)
      ? 'exclude'
      : ''
/** What a chip shows, read from the models so it renders again with them. */
const state = (id: string) =>
  stateIn({ include: include.value, exclude: exclude.value }, id)
/** Each tap moves a choice on: wanted, then excluded, then neither. */
function cycle(id: string) {
  const now = pending ?? { include: include.value, exclude: exclude.value }
  const was = stateIn(now, id)
  if (props.exhaustive) {
    const wanted = props.options
      .map((option) => option.id)
      .filter((item) => (item === id ? !was : now.include.includes(item)))
    pending = {
      include: wanted.length === props.options.length ? [] : wanted,
      exclude: [],
    }
    include.value = pending.include
    if (exclude.value.length) exclude.value = []
    return
  }
  pending = {
    include:
      was === ''
        ? [...now.include, id]
        : now.include.filter((item) => item !== id),
    exclude:
      was === 'include'
        ? [...now.exclude, id]
        : now.exclude.filter((item) => item !== id),
  }
  include.value = pending.include
  exclude.value = pending.exclude
}
function clear() {
  pending = { include: [], exclude: [] }
  include.value = []
  exclude.value = []
}
// The same pills as the tag picker elsewhere, with a third state. Excluded
// is struck through in the destructive colour, so the name alone says it
// without a word before it.
const CHIP =
  'min-h-8.5 max-w-full inline-flex items-center rounded-full px-3.25 py-1.5 text-start text-14 leading-[1.3] [overflow-wrap:anywhere] [transition:background-color_.15s_ease,box-shadow_.15s_ease,scale_.12s_ease] active:scale-97 motion-reduce:(transition-none active:scale-100)'
const ON =
  'bg-link/16 text-link font-semibold shadow-[inset_0_0_0_1.5px_var(--link)]'
const OFF = 'bg-fill'
const STATES = {
  include: ON,
  exclude:
    'bg-destructive/12 text-destructive font-semibold line-through decoration-[1.5px] shadow-[inset_0_0_0_1.5px_var(--destructive)]',
  '': OFF,
}
const stateNames = { include: '包含', exclude: '排除', '': '不限' }
const list = useTemplateRef<HTMLElement>('list')
const folding = useFold(list, props.fold, () => props.options)
</script>

<template>
  <div
    ref="list"
    class="px-1 py-1.5 flex flex-wrap gap-2 -mx-1 -my-1.5"
    :style="folding.style.value"
    role="group"
    :aria-label="label"
    @focusin="folding.reveal"
  >
    <button
      type="button"
      :class="[CHIP, !include.length && !exclude.length ? ON : OFF]"
      :aria-pressed="!include.length && !exclude.length"
      @click="clear"
    >
      全部
    </button>
    <button
      v-for="option in options"
      :key="option.id"
      type="button"
      :class="[state(option.id), CHIP, STATES[state(option.id)]]"
      :aria-label="
        exhaustive
          ? undefined
          : `${option.name}：${stateNames[state(option.id)]}`
      "
      :aria-pressed="exhaustive ? state(option.id) === 'include' : undefined"
      @click="cycle(option.id)"
    >
      <span
        v-if="option.icon"
        class="mr-1.5 size-4"
        :class="option.icon"
        aria-hidden="true"
      />{{ option.name }}
    </button>
  </div>
  <FoldToggle
    v-if="folding.overflows.value"
    :expanded="folding.expanded.value"
    :count="options.length"
    @toggle="folding.toggle"
  />
</template>
