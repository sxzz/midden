<script setup vapor lang="ts">
import ListButton from './ListButton.vue'
import ListSection from './ListSection.vue'
// What could not be read, and Retry to read it again: every load that fails
// says so here, as an installed app has no reload button of the browser's.
defineProps<{ error: string; busy?: boolean }>()
const emit = defineEmits<{ retry: [] }>()
</script>

<template>
  <ListSection>
    <p class="banner" role="alert">{{ error }}</p>
    <ListButton label="重试" :disabled="busy" @select="emit('retry')" />
  </ListSection>
</template>

<style scoped>
.banner {
  margin: 0;
  padding: 14px var(--inset);
  font-size: 15px;
  line-height: 1.5;
}
</style>
