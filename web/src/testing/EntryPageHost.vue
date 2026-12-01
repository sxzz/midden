<script setup vapor lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { RouterView } from 'vue-router/experimental/vapor'
import EntryPage from '../components/ui/EntryPage.vue'
import { routeComponent, routeProps } from '../route-view'
// The library's outlet in small, for EntryPage.test.
const props = defineProps<{ record: (line: string) => void }>()
const route = useRoute()
const viewProps = computed(() => ({ shown: route.path, record: props.record }))
</script>

<template>
  <RouterView v-slot="{ route: viewRoute }">
    <KeepAlive>
      <EntryPage
        :is="routeComponent(viewRoute)!"
        v-if="routeComponent(viewRoute)"
        :key="viewRoute.path"
        :entry="`entry ${viewRoute.path}`"
        v-bind="{ ...routeProps(viewRoute), ...viewProps }"
      >
        <template #actions><button type="button">action</button></template>
      </EntryPage>
    </KeepAlive>
  </RouterView>
</template>
