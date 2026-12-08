<script setup vapor lang="ts">
import ListRow from './ListRow.vue'
import ListSection from './ListSection.vue'
// What could not be read, and Retry to read it again: every load that fails
// says so here, as an installed app has no reload button of the browser's.
defineProps<{ error: string; busy?: boolean }>()
const emit = defineEmits<{ retry: [] }>()
</script>

<template>
  <ListSection>
    <p class="list-notice" role="alert">{{ error }}</p>
    <ListRow label="重试" :disabled="busy" @select="emit('retry')" />
  </ListSection>
</template>
