<script setup vapor lang="ts">
import { haptic } from '../../haptics'
type Layout = 'feed' | 'album'
const props = defineProps<{ modelValue: Layout }>()
const emit = defineEmits<{ 'update:modelValue': [value: Layout] }>()
// A segmented control: choosing the other one ticks.
function choose(value: Layout) {
  if (value !== props.modelValue) haptic('selection')
  emit('update:modelValue', value)
}
const options: { value: Layout; label: string }[] = [
  { value: 'feed', label: '信息流' },
  { value: 'album', label: '相册' },
]
</script>

<template>
  <div
    class="p-0.5 rounded-full bg-fill inline-flex gap-0.5"
    role="group"
    aria-label="列表样式"
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="font-medium rounded-full flex min-h-7.5 w-9 whitespace-nowrap [transition:background_160ms_ease,color_160ms_ease] items-center justify-center relative text-14 focus-visible:outline-offset-1 before:(content-empty inset-x-0 absolute -inset-y-1.75)"
      :class="
        modelValue === option.value
          ? 'bg-card text-text shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
          : 'text-subtle'
      "
      :aria-pressed="modelValue === option.value"
      :aria-label="option.label"
      :title="option.label"
      @click="choose(option.value)"
    >
      <span
        class="size-4"
        :class="
          option.value === 'feed' ? 'i-lucide-rows-2' : 'i-lucide-layout-grid'
        "
        aria-hidden="true"
      />
    </button>
  </div>
</template>
