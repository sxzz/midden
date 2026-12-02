<script setup vapor lang="ts">
import { computed } from 'vue'
import { formatShare, formatVotes, pollOf, pollSummary } from '../poll'
import type { Collection } from '../api'

const props = defineProps<{
  collection: Collection
  /** A list row: smaller, closer to the text. */
  compact?: boolean
}>()
const poll = computed(() => pollOf(props.collection))
const summary = computed(() => (poll.value ? pollSummary(poll.value) : ''))
</script>

<template>
  <section
    v-if="poll"
    class="poll block"
    :class="compact ? 'mt-2' : 'mt-3'"
    aria-label="投票"
  >
    <p
      v-if="poll.question"
      class="question leading-[1.4] font-semibold mt-0 [overflow-wrap:anywhere]"
      :class="compact ? 'mb-1.5 text-14' : 'mb-2 text-15'"
    >
      {{ poll.question }}
    </p>
    <ol class="m-0 p-0 list-none grid" :class="compact ? 'gap-1' : 'gap-1.5'">
      <!-- The bar is the choice's share of the votes, over a faint track,
           so a choice without votes still reads as one. -->
      <li
        v-for="(choice, i) in poll.choices"
        :key="i"
        class="choice rounded-md bg-[color-mix(in_srgb,var(--text)_4%,transparent)] flex gap-3 items-center relative overflow-hidden"
        :class="
          compact
            ? 'min-h-7 px-2.5 py-1 text-14'
            : 'min-h-8.5 px-3 py-1.5 text-15'
        "
      >
        <span
          class="rounded-md inset-y-0 left-0 absolute"
          :class="
            choice.leading
              ? 'bg-[color-mix(in_srgb,var(--link)_24%,transparent)]'
              : 'bg-[color-mix(in_srgb,var(--text)_9%,transparent)]'
          "
          :style="{ width: `${choice.share * 100}%` }"
          aria-hidden="true"
        />
        <span
          class="leading-[1.35] flex-1 min-w-0 [overflow-wrap:anywhere] relative"
          :class="choice.leading && 'font-semibold'"
          >{{ choice.label }}</span
        >
        <span
          v-if="choice.correct"
          class="correct i-lucide-check text-link shrink-0 size-4 relative"
          role="img"
          aria-label="正确答案"
        />
        <template v-if="poll.counted && poll.total !== undefined">
          <span
            class="text-subtle whitespace-nowrap relative tabular-nums"
            :class="compact ? 'text-12' : 'text-13'"
            >{{ formatVotes(choice.votes ?? 0) }}</span
          >
          <span
            class="font-semibold text-right min-w-[3.25em] whitespace-nowrap relative tabular-nums"
            >{{ formatShare(choice.share) }}</span
          >
        </template>
      </li>
    </ol>
    <p
      v-if="summary"
      class="summary text-subtle mb-0"
      :class="compact ? 'mt-1.5 text-12' : 'mt-2 text-13'"
    >
      {{ summary }}
    </p>
  </section>
</template>
