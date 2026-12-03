<script setup vapor lang="ts">
withDefaults(defineProps<{ detail?: boolean; rows?: number }>(), { rows: 3 })
</script>

<template>
  <!-- A list's rows are placed as CollectionRow is, with its hairline. No
       `border-solid` between them: with no reset, it also draws the other
       three sides at the default width. -->
  <div
    class="skeleton-delayed"
    role="status"
    aria-label="正在加载收藏"
    aria-busy="true"
  >
    <div
      v-for="i in detail ? 1 : rows"
      :key="i"
      :class="detail ? 'px-inset py-4' : 'hairline-between px-gutter py-2.75'"
      aria-hidden="true"
    >
      <div class="mb-3.5 flex gap-3 items-center">
        <span
          class="skeleton rounded-full shrink-0"
          :class="detail ? 'size-11' : 'size-10'"
        /><span class="gap-2.25 grid w-3/5"
          ><span class="skeleton rounded-sm h-3 w-3/5 block" /><span
            class="skeleton rounded-sm h-3 block"
        /></span>
      </div>
      <span class="skeleton mt-2.5 rounded-sm h-3 block" /><span
        class="skeleton mt-2.5 rounded-sm h-3 block last:w-3/4"
      />
      <span v-if="detail" class="skeleton mt-4 rounded-lg h-60 block" />
    </div>
  </div>
</template>
