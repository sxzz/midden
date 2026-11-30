<script setup vapor lang="ts">
import { computed } from 'vue'
import { profileURL } from '../presentation'
import { isPostEntity } from '../relations'
import AppLink from './ui/AppLink.vue'
import type { Collection } from '../api'
import type { PhotoTags } from '@midden/shared'

const props = defineProps<{ collection: Collection }>()
const root = computed(() =>
  props.collection.graph?.entities.find(
    (e) => e.key === props.collection.graph?.root,
  ),
)
const groups = computed<PhotoTags[]>(() => {
  if (!isPostEntity(root.value)) return []
  const tags: unknown = root.value?.data.photo_tags
  if (!Array.isArray(tags)) return []
  return tags.filter(
    (group): group is PhotoTags =>
      Number.isInteger(group?.position) &&
      group.position >= 0 &&
      Array.isArray(group.users) &&
      group.users.every(
        (user: PhotoTags['users'][number] | null) =>
          typeof user?.username === 'string',
      ),
  )
})
const multiple = computed(
  () =>
    (props.collection.assets?.filter((asset) => !asset.purpose).length ?? 0) >
    1,
)
</script>

<template>
  <span v-for="group in groups" :key="group.position" class="photo-tags">
    <span>{{ multiple ? `第${group.position + 1}项圈人` : '照片圈人' }}</span>
    <AppLink
      v-for="user in group.users"
      :key="user.username"
      :href="
        profileURL({
          type: root!.type,
          username: user.username,
          external_id: user.id,
        })
      "
      :title="user.name"
      >@{{ user.username }}</AppLink
    >
  </span>
</template>

<style scoped>
.photo-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  margin-top: 4px;
  font-size: 13px;
  color: var(--subtle);
}
.photo-tags a {
  color: var(--link);
}
</style>
