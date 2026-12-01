<script setup vapor lang="ts">
import { useSlots } from 'vue'
import AppLink from './AppLink.vue'
import type { RouteLocationRaw } from 'vue-router'
// A row of a grouped list: a page of the app (`to`), another site (`href`),
// or an action (`select`).
const props = withDefaults(
  defineProps<{
    label: string
    hint?: string
    trailing?: string
    /** A route of the app: the row is a link to it. */
    to?: RouteLocationRaw
    /** Another site, opened in a new tab. */
    href?: string
    chevron?: boolean
    disabled?: boolean
    variant?: 'link' | 'plain' | 'destructive'
  }>(),
  { variant: 'link' },
)
const emit = defineEmits<{ select: []; navigate: [] }>()
// A hint that holds more than text (a <time>) comes as the slot.
const slots = useSlots()
// `row` stays for the lists that draw a hairline above it themselves
// (`.entry + :deep(.row)::before`) and for tests.
const ROW =
  'row hairline-between flex w-full min-h-12 items-center gap-3 bg-transparent px-inset py-2.75 text-16 [--hairline-start:var(--inset)] not-disabled:active:bg-fill disabled:(text-subtle opacity-100)'
/** The trailing text or chevron: the link's colour on a link row. */
const trailingColour = (enabled = true) =>
  props.variant === 'link' && enabled ? 'text-link' : 'text-subtle'
const COLOUR = {
  link: 'text-link',
  plain: 'text-text',
  destructive: 'text-destructive',
} as const
</script>

<template>
  <AppLink
    v-if="to"
    :class="[ROW, COLOUR[variant]]"
    :to="to"
    @navigate="emit('navigate')"
  >
    <span class="label flex-1 min-w-0"
      >{{ label
      }}<small v-if="hint || slots.hint" class="hint text-subtle block text-13"
        ><slot name="hint">{{ hint }}</slot></small
      ></span
    ><span
      v-if="trailing"
      class="trailing flex-shrink-0 text-15"
      :class="trailingColour()"
      >{{ trailing }}</span
    ><span
      v-else-if="chevron"
      class="trailing chevron leading-none opacity-55 flex-shrink-0 text-22"
      :class="trailingColour()"
      aria-hidden="true"
      >›</span
    >
  </AppLink>
  <AppLink v-else-if="href" :class="[ROW, COLOUR.link]" :href="href">
    <span class="label flex-1 min-w-0">{{ label }}</span>
    <span class="trailing text-link flex-shrink-0 text-15" aria-hidden="true"
      >↗</span
    >
  </AppLink>
  <button
    v-else
    type="button"
    :class="[ROW, COLOUR[variant]]"
    :disabled="disabled"
    @click="emit('select')"
  >
    <span class="label flex-1 min-w-0"
      >{{ label
      }}<small v-if="hint || slots.hint" class="hint text-subtle block text-13"
        ><slot name="hint">{{ hint }}</slot></small
      ></span
    ><span
      v-if="trailing"
      class="trailing flex-shrink-0 text-15"
      :class="trailingColour(!disabled)"
      >{{ trailing }}</span
    ><span
      v-else-if="chevron"
      class="trailing chevron leading-none opacity-55 flex-shrink-0 text-22"
      :class="trailingColour(!disabled)"
      aria-hidden="true"
      >›</span
    >
  </button>
</template>
