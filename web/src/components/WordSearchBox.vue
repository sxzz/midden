<script setup vapor lang="ts">
import { computed } from 'vue'
import { composing } from '../composing'
import { useLinkSearch } from '../link-search'
import { looksLikeSyntax } from '../query'
// The basic mode's search box: words for the full-text search, nothing
// more. No completion, help or reading of syntax: what looks like a term
// (`is:repost`, `from:@a`) is searched as the words it is, and a line under
// the box offers the advanced mode, where it would be a term.
const text = defineModel<string>({ required: true })
const emit = defineEmits<{
  submit: [text: string]
  /** Switch to the advanced mode, the text going into its query box. */
  advanced: []
}>()
const syntax = computed(() => looksLikeSyntax(text.value))
// A link opens what it names, when saved (link-search.ts).
const links = useLinkSearch(text)
function enter(event: KeyboardEvent) {
  // The input method's Enter picks its text; it searches nothing yet.
  if (composing(event)) return
  event.preventDefault()
  links.submit(text.value, (value) => emit('submit', value))
}
function clear() {
  text.value = ''
  emit('submit', '')
}
</script>

<template>
  <div class="word-search" role="search">
    <div
      class="pl-3 pr-1 rounded bg-fill flex gap-1 min-h-10 items-center focus-within:outline-offset--2 focus-within:[outline:2px_solid_var(--link)]"
    >
      <span
        class="i-lucide-search text-subtle mr-1 size-4.5"
        aria-hidden="true"
      />
      <input
        v-model="text"
        type="search"
        class="border-0 bg-transparent flex-1 min-h-10 min-w-0 text-16 placeholder:text-subtle focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
        placeholder="搜索收藏"
        aria-label="搜索"
        enterkeyhint="search"
        @keydown.enter="enter"
        @input="links.input"
      />
      <button
        v-if="text"
        type="button"
        class="text-subtle rounded-full flex-none grid size-8 place-items-center active:(text-text bg-text/8) hover:(text-text bg-text/8) focus-visible:outline-offset--2"
        aria-label="清空搜索框"
        title="清空搜索框"
        @click="clear"
      >
        <span class="i-lucide-x size-4.5" aria-hidden="true" />
      </button>
    </div>
    <p v-if="syntax" class="text-subtle mx-0.5 mb-0 mt-1 text-13">
      按文字搜索，不解析查询语法。<button
        type="button"
        class="text-link"
        @click="emit('advanced')"
      >
        切换到高级
      </button>
    </p>
  </div>
</template>
