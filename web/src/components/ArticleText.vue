<script setup vapor lang="ts">
import { computed } from 'vue'
import RichText from './ui/RichText.vue'
import type { ArticleRun } from '../article'
// An article's text (articleRuns): rich text whose runs may be bold,
// italic or struck through, consecutive runs of one style in one span.
const props = defineProps<{ runs: ArticleRun[] }>()
const styleOf = (run: ArticleRun) =>
  [
    run.bold && 'font-bold',
    run.italic && 'italic',
    run.strike && 'line-through',
  ]
    .filter(Boolean)
    .join(' ')
const groups = computed(() => {
  const list: { style: string; parts: ArticleRun[] }[] = []
  for (const run of props.runs) {
    const style = styleOf(run)
    const last = list.at(-1)
    if (last && last.style === style) last.parts.push(run)
    else list.push({ style, parts: [run] })
  }
  return list
})
</script>

<template>
  <template v-for="(group, index) in groups" :key="index"
    ><span v-if="group.style" :class="group.style"
      ><RichText :parts="group.parts" /></span
    ><RichText v-else :parts="group.parts"
  /></template>
</template>
