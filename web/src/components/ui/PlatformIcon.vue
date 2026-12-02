<script setup vapor lang="ts">
import { computed } from 'vue'
import { platformOf } from '../../platforms'
defineOptions({ name: 'PlatformIcon' })
// The logo of the platform an account belongs to, in the text's colour and
// size, named for a screen reader: placed before an author's handle (or
// after the name where no handle shows) so every author reads with where
// it lives. Nothing for a platform the app does not know.
const props = defineProps<{
  /** The account's entity type (`telegram.profile`) or platform id. */
  type?: string
}>()
const info = computed(() => (props.type ? platformOf(props.type) : undefined))
</script>

<template>
  <span
    v-if="info"
    class="align-[-0.125em]"
    :class="info.icon"
    role="img"
    :aria-label="info.name"
    :title="info.name"
  />
</template>
