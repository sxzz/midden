<script setup vapor lang="ts">
// A query, or a term of one, coloured by its grammar (`highlight`): keys
// and `#` in the accent colour, their values grey, operators apart.
import { computed } from 'vue'
import { highlight } from '../query'
const props = defineProps<{ text: string }>()
const tokens = computed(() => highlight(props.text))
// By the token's kind; the `token-*` class is only the hook the e2e specs read.
const KINDS: Record<string, string> = {
  key: 'text-link',
  value: 'text-subtle',
  op: 'font-semibold text-[color-mix(in_srgb,var(--destructive)_75%,var(--text))]',
  word: 'text-text',
  space: '',
}
</script>

<template>
  <code
    class="text-[0.92em] whitespace-pre [font-family:var(--mono,ui-monospace,'SF_Mono',Menlo,monospace)]"
    ><span
      v-for="(token, i) in tokens"
      :key="i"
      :class="`token-${token.kind} ${KINDS[token.kind]}`"
      >{{ token.text }}</span
    ></code
  >
</template>
