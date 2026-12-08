<script setup vapor lang="ts">
import { computed, useAttrs, useSlots } from 'vue'
import { appPath } from '../../app-path'
import AppLink from './AppLink.vue'
import type { RouteLocationRaw } from 'vue-router'

/**
 * A row of a list: a page of the app (`to`), another site (`href`), an
 * action (`select`), a switch or field it holds (`as="label"`) or a fact
 * (`as="div"`). Whatever it holds, the row spans its card from edge to edge
 * and carries the inset as padding, so its shade under the pointer and while
 * pressed reaches both sides; its hairline starts at the text.
 *
 * Buttons of its own (`#actions`: a `row-action`, an `icon-button`) sit
 * over its right end as siblings, not inside it: they shade themselves, the
 * row does not shade while the pointer is on them, and the room between them
 * is the row's. The row and its buttons share a grid (the row a subgrid of
 * it), so its text ends where the first button starts, however wide they are.
 *
 * Its label is in the text colour, whatever it does: only a row that deletes
 * is red (`destructive`), and only a link to another site is in the link
 * colour.
 */
const props = withDefaults(
  defineProps<{
    label?: string
    /** A line under the label; more than text (a <time>, several lines) comes as the slot. */
    hint?: string
    /** A value at the row's end, in the secondary colour. */
    trailing?: string
    /** A route of the app: the row is a link to it. */
    to?: RouteLocationRaw
    /** Another site, opened in a new tab; or the app's own address. */
    href?: string
    /** Neither link nor action: a row that holds a control (`label`) or none (`div`). */
    as?: 'button' | 'label' | 'div'
    chevron?: boolean
    disabled?: boolean
    variant?: 'plain' | 'destructive'
  }>(),
  { as: 'button', variant: 'plain' },
)
const emit = defineEmits<{ select: [event: MouseEvent]; navigate: [] }>()
const slots = useSlots()
// With buttons of its own, the row is inside a box that holds them too:
// the box takes the class (a hook of the specs, a list's own spacing), the
// row the rest (its name, `aria-haspopup`).
defineOptions({ inheritAttrs: false })
const attrs = useAttrs()
const rowAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

// An address of the app (`appHref`) is a page of it, not another site.
const external = computed(
  () =>
    props.to === undefined && !!props.href && appPath(props.href) === undefined,
)
const tag = computed(() =>
  props.to !== undefined || props.href ? AppLink : props.as,
)
/** A row that does nothing has no shade. */
const pressable = computed(() => tag.value !== 'div')

// `row` stays for the lists that draw a hairline above it themselves
// (`.entry + :deep(.row)::before`) and for tests.
// Its display is each branch's: a flex row alone, a subgrid beside buttons,
// whose text meets them with no gap (a pill's padding is the room).
const ROW =
  'row w-full min-h-12 items-center bg-transparent px-inset py-2.75 text-left text-16 focus-visible:outline-offset--2 disabled:(text-subtle opacity-100)'
const LINE = 'hairline-between [--hairline-start:var(--inset)]'
const COLOUR = {
  plain: 'text-text',
  destructive: 'text-destructive',
} as const
</script>

<template>
  <div
    v-if="slots.actions"
    :class="[LINE, attrs.class]"
    :style="attrs.style"
    class="list-row grid grid-cols-[minmax(0,1fr)_auto] items-center"
  >
    <component
      :is="tag"
      v-bind="rowAttrs"
      :to="to"
      :href="href"
      :type="tag === 'button' ? 'button' : undefined"
      :disabled="tag === 'button' ? disabled : undefined"
      class="grid col-span-full row-start-1 grid-cols-subgrid self-stretch"
      :class="[
        ROW,
        external ? 'text-link' : COLOUR[variant],
        pressable && 'pressable',
      ]"
      @click="tag === 'button' && emit('select', $event)"
      @navigate="emit('navigate')"
    >
      <span class="flex gap-3 min-w-0 items-center"
        ><slot name="leading" /><span class="label flex-1 min-w-0 wrap-anywhere"
          ><slot>{{ label }}</slot
          ><small
            v-if="hint || slots.hint"
            class="hint text-subtle block text-13"
            ><slot name="hint">{{ hint }}</slot></small
          ></span
        ><slot name="trailing"
          ><span
            v-if="trailing"
            class="trailing text-subtle flex-shrink-0 text-15"
            >{{ trailing }}</span
          ><span
            v-else-if="external"
            class="trailing text-link flex-shrink-0 text-15"
            aria-hidden="true"
            >↗</span
          ><span
            v-else-if="chevron"
            class="trailing chevron text-subtle leading-none opacity-55 flex-shrink-0 text-22"
            aria-hidden="true"
            >›</span
          ></slot
        ></span
      >
    </component>
    <div
      class="row-actions flex col-start-2 row-start-1 pointer-events-none items-center relative *:pointer-events-auto"
    >
      <slot name="actions" />
    </div>
  </div>
  <component
    :is="tag"
    v-else
    v-bind="attrs"
    :to="to"
    :href="href"
    :type="tag === 'button' ? 'button' : undefined"
    :disabled="tag === 'button' ? disabled : undefined"
    class="flex gap-3"
    :class="[
      ROW,
      LINE,
      external ? 'text-link' : COLOUR[variant],
      pressable && 'pressable',
    ]"
    @click="tag === 'button' && emit('select', $event)"
    @navigate="emit('navigate')"
  >
    <slot name="leading" /><span class="label flex-1 min-w-0 wrap-anywhere"
      ><slot>{{ label }}</slot
      ><small v-if="hint || slots.hint" class="hint text-subtle block text-13"
        ><slot name="hint">{{ hint }}</slot></small
      ></span
    ><slot name="trailing"
      ><span
        v-if="trailing"
        class="trailing text-subtle flex-shrink-0 text-15"
        >{{ trailing }}</span
      ><span
        v-else-if="external"
        class="trailing text-link flex-shrink-0 text-15"
        aria-hidden="true"
        >↗</span
      ><span
        v-else-if="chevron"
        class="trailing chevron text-subtle leading-none opacity-55 flex-shrink-0 text-22"
        aria-hidden="true"
        >›</span
      ></slot
    >
  </component>
</template>
