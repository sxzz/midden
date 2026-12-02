<script setup vapor lang="ts">
import { shallowRef, watch } from 'vue'
import SheetDialog from './ui/SheetDialog.vue'
const props = defineProps<{
  open: boolean
  title: string
  confirmLabel: string
  /** The name the field starts with, such as the folder's current one. */
  name?: string
  placeholder?: string
  /** What the field holds, for screen readers. */
  label?: string
  maxlength?: number
  /** For an address rather than a name. */
  url?: boolean
  /** For a whole number. */
  numeric?: boolean
  /** For a number with decimals. */
  decimal?: boolean
  /** May be left empty, which clears it (an admin's note). */
  optional?: boolean
  busy?: boolean
  error?: string
}>()
const emit = defineEmits<{ submit: [name: string]; cancel: [] }>()
const value = shallowRef('')
watch(
  () => props.open,
  (open) => {
    if (open) value.value = props.name ?? ''
  },
)
function submit() {
  const name = value.value.trim()
  if ((name || props.optional) && !props.busy) emit('submit', name)
}
</script>

<template>
  <SheetDialog
    :open="open"
    :error="error"
    :title="title"
    :busy="busy"
    :dirty="value.trim() !== (name ?? '').trim()"
    form
    @cancel="emit('cancel')"
    @submit="submit"
  >
    <label class="px-4 pt-3 block">
      <span class="sr-only">{{ label ?? '名称' }}</span>
      <input
        v-model="value"
        class="leading-[1.55] px-3.25 py-2.75 border-0 rounded-xl bg-fill w-full block text-16 placeholder:text-subtle"
        :maxlength="maxlength ?? 64"
        autocomplete="off"
        :inputmode="
          url ? 'url' : numeric ? 'numeric' : decimal ? 'decimal' : undefined
        "
        :autocapitalize="url ? 'off' : undefined"
        :spellcheck="url ? false : undefined"
        :placeholder="placeholder ?? '收藏夹名称'"
        enterkeyhint="done"
      />
    </label>
    <p
      v-if="error"
      class="text-destructive leading-[1.5] m-0 px-4 pt-3 text-14"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button
        type="submit"
        class="action primary"
        :disabled="busy || (!optional && !value.trim())"
      >
        {{ confirmLabel }}
      </button>
    </template>
  </SheetDialog>
</template>
