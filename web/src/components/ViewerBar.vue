<script setup vapor lang="ts">
import { computed } from 'vue'
import { listsText } from '../graph'
import { perspectiveName } from '../relation-filter'
import PerspectivePicker from './PerspectivePicker.vue'
import ViewerMark from './ViewerMark.vue'
import type { FollowGraph } from '../api'
// Whose follows mark a graph: the account picked, and once any account is
// marked, a chip that fades the rest and how far its lists were read.
const props = defineProps<{
  /** The chosen account's key, or ''. */
  viewer: string
  /** What the graph said about it. */
  info?: FollowGraph['viewer']
  /** How many accounts shown it relates to. */
  marked: number
}>()
const dim = defineModel<boolean>('dim', { required: true })
const emit = defineEmits<{ change: [key: string] }>()
const chosen = computed({
  get: () => (props.viewer ? [props.viewer] : []),
  set: (value: string[]) => emit('change', value[0] ?? ''),
})
const name = computed(() =>
  props.viewer ? perspectiveName(props.viewer, props.info) : '',
)
const lists = computed(() =>
  props.info ? `${name.value} ${listsText(props.info.lists)}` : '',
)
</script>

<template>
  <div class="viewer-bar mt-2 flex flex-wrap gap-x-2 gap-y-1.5 items-center">
    <div class="rounded bg-card flex-[1_1_13.75rem] min-w-0 overflow-hidden">
      <PerspectivePicker v-model="chosen" label="标记账号" single empty="无" />
    </div>
    <template v-if="viewer && marked">
      <button
        type="button"
        class="chip pl-2 pr-3 rounded-4.25 bg-card inline-flex gap-1.5 min-h-8.5 items-center text-14"
        :class="
          dim
            ? 'text-text shadow-[inset_0_0_0_1.5px_currentColor]'
            : 'text-subtle shadow-[inset_0_0_0_1px_var(--separator)]'
        "
        :aria-pressed="dim"
        @click="dim = !dim"
      >
        <ViewerMark relation="mutual" />与 {{ name }} 的关系<span
          class="text-subtle tabular-nums"
          >{{ marked }}</span
        >
      </button>
      <p class="lists text-subtle leading-[1.5] mx-1 my-0 basis-full text-12">
        {{ lists }}
      </p>
    </template>
  </div>
</template>

<style scoped>
/* The badge is another component's root: its size in this chip, no halo. */
.chip :deep(.viewer-mark) {
  width: 1rem;
  height: 1rem;
  box-shadow: none;
}
</style>
