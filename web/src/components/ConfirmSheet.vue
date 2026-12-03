<script setup vapor lang="ts">
import { computed, shallowRef, useSlots, watch } from 'vue'
import SheetDialog from './ui/SheetDialog.vue'
const props = defineProps<{
  open: boolean
  title: string
  description?: string
  confirmLabel: string
  busy?: boolean
  /** For what cannot be undone: the phrase to type before confirming. */
  phrase?: string
}>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
/**
 * Nothing to fill in, no phrase nor options (the default slot): on a phone
 * an action sheet. Either one makes it a card, whether or not the options
 * show yet (DeleteSheet's appears once the counts are in), so it does not
 * change shape while open.
 */
const slots = useSlots()
const plain = computed(() => !props.phrase && !slots.default)
watch(
  () => props.open,
  () => (typed.value = ''),
)
const typed = shallowRef('')
const ready = computed(
  () => !props.phrase || typed.value.trim() === props.phrase,
)
</script>

<template>
  <SheetDialog
    :open="open"
    :title="title"
    :description="description"
    :dirty="!!typed"
    :action-sheet="plain"
    :page="!!slots.default"
    @cancel="emit('cancel')"
  >
    <!-- Options of the action, between its description and the button. -->
    <slot />
    <label
      v-if="phrase"
      class="text-subtle px-4 pb-4 text-center gap-2 grid text-14 rail:(px-4 py-1 text-left)"
    >
      <span>输入「{{ phrase }}」以确认</span>
      <input
        v-model="typed"
        class="px-3 py-2.5 text-center border-0 rounded-2.5 bg-fill w-full text-16 rail:text-left"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :placeholder="phrase"
      />
    </label>
    <template #actions>
      <button
        type="button"
        class="action primary destructive"
        :disabled="busy || !ready"
        @click="ready && emit('confirm')"
      >
        {{ confirmLabel }}
      </button>
    </template>
  </SheetDialog>
</template>
