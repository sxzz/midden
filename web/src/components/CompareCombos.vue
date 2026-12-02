<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { comboRows } from '../compare'
import { formatCount } from '../trends'
import MiniAvatar from './MiniAvatar.vue'
import type { RelationCompare } from '../api'
import type { GraphNodeView } from '../graph'
// The combination table (UpSet style): each exact subset of the compared
// accounts that has accounts in common, as a row of avatar dots with its
// count, most first. Tapping a row shows only that subset's accounts.
const props = defineProps<{
  data: RelationCompare
  accounts: GraphNodeView[]
  /** The subset shown alone, by its key. */
  selected?: string
}>()
const emit = defineEmits<{ pick: [of: number[] | undefined] }>()
const FIRST = 30
const all = shallowRef(false)
const rows = computed(() => comboRows(props.data))
const shown = computed(() =>
  all.value ? rows.value : rows.value.slice(0, FIRST),
)
const names = (of: number[]) =>
  of.map((i) => props.accounts[i]?.label ?? '').join('、')
</script>

<template>
  <section
    class="combos rounded bg-card shadow-[0_0_0_1px_var(--card-edge)] overflow-x-auto"
    aria-label="组合"
  >
    <ul class="m-0 py-1 list-none">
      <li v-for="row in shown" :key="row.key">
        <button
          type="button"
          class="row px-inset py-1 pressable flex gap-2.5 min-h-9 w-full items-center focus-visible:outline-offset--2"
          :class="{ 'bg-fill': row.key === selected }"
          :aria-pressed="row.key === selected"
          :aria-label="`${names(row.of)}：${row.count}`"
          @click="emit('pick', row.key === selected ? undefined : row.of)"
        >
          <span class="flex flex-none gap-1 items-center" aria-hidden="true">
            <template v-for="(account, i) in accounts" :key="account.key">
              <MiniAvatar
                v-if="row.of.includes(i)"
                :view="account"
                :size="20"
              />
              <span
                v-else
                class="inline-grid size-5 place-items-center before:(rounded-full bg-separator size-1.5 content-empty)"
              />
            </template>
          </span>
          <span
            class="rounded-sm bg-fill flex-1 h-2 min-w-12 overflow-hidden"
            aria-hidden="true"
            ><span
              class="rounded-sm bg-link h-full block"
              :style="{ width: `${Math.max(2, row.share * 100)}%` }"
          /></span>
          <span class="text-right flex-none min-w-[3em] tabular-nums text-14">{{
            formatCount(row.count)
          }}</span>
        </button>
      </li>
    </ul>
    <button
      v-if="rows.length > FIRST && !all"
      type="button"
      class="text-link min-h-10 w-full shadow-[inset_0_1px_0_var(--separator)] text-14 focus-visible:outline-offset--2"
      @click="all = true"
    >
      显示全部{{ rows.length }}种组合
    </button>
  </section>
</template>
