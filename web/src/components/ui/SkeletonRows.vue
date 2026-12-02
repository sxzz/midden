<script setup vapor lang="ts">
// A grouped list still loading: the same card and row heights as ListSection
// with ListButton rows, so nothing moves when the rows arrive. Shown only
// after a moment (`.skeleton-delayed`), so a quick answer shows nothing.
withDefaults(
  defineProps<{
    rows?: number
    /** A bar where the section's title will be. */
    title?: boolean
    /** Rows with a second, smaller line. */
    hint?: boolean
    /** A round picture at the start of each row. */
    avatar?: boolean
    label?: string
  }>(),
  { rows: 3, label: '正在读取' },
)
// Rows of different lengths read as text, not as a striped block.
const WIDTHS = ['62%', '44%', '54%', '36%']
</script>

<template>
  <section
    class="skeleton-delayed mb-5.5"
    role="status"
    aria-busy="true"
    :aria-label="label"
  >
    <span
      v-if="title"
      class="skeleton mx-heading mb-2.75 mt-0.75 rounded-sm h-3.25 w-18 block"
      aria-hidden="true"
    />
    <div
      class="card mx-gutter rounded bg-card overflow-hidden"
      aria-hidden="true"
    >
      <div
        v-for="i in rows"
        :key="i"
        class="row px-inset py-2.75 hairline-between flex gap-3 [--hairline-start:var(--inset)] items-center relative"
        :class="hint ? 'min-h-15.5' : 'min-h-12'"
      >
        <span v-if="avatar" class="skeleton rounded-full flex-none size-9" />
        <span class="flex-1 gap-2 grid">
          <span
            class="skeleton rounded-sm h-3.25 block"
            :style="{ width: WIDTHS[i % 4] }"
          />
          <span v-if="hint" class="skeleton rounded-sm h-2.5 w-[30%] block" />
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* In light a plain list between hairlines, as ListSection's. */
:root:not(.dark) .card:not(.dark-theme *) {
  --inset: calc(var(--gutter) + 0.25rem);
  margin: 0;
  border-radius: 0;
  border-block: 1px solid var(--separator);
}
</style>
