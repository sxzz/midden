<script setup vapor lang="ts">
import { computed } from 'vue'
import { profileURL } from '../presentation'
import { authorIdentity, isPostEntity } from '../relations'
import AppLink from './ui/AppLink.vue'
import type { Collection } from '../api'
import type { PhotoTags, PhotoTagUser } from '@midden/shared'

const props = defineProps<{ collection: Collection }>()
const root = computed(() =>
  props.collection.graph?.entities.find(
    (e) => e.key === props.collection.graph?.root,
  ),
)
/**
 * Everyone tagged in the post's photos, once each, in the order first met.
 * X does not really tag a photo apart from the others, so which item a tag
 * was recorded on is left out, and so is the count.
 */
const users = computed(() => {
  if (!isPostEntity(root.value)) return []
  const tags: unknown = root.value?.data.photo_tags
  if (!Array.isArray(tags)) return []
  const seen = new Map<string, PhotoTagUser>()
  for (const group of tags as (PhotoTags | null)[]) {
    if (
      !Number.isInteger(group?.position) ||
      group!.position < 0 ||
      !Array.isArray(group!.users)
    )
      continue
    for (const user of group!.users as (PhotoTagUser | null)[]) {
      if (typeof user?.username !== 'string' || !user.username) continue
      // Handles are case-insensitive on both platforms.
      const key = user.username.toLowerCase()
      if (!seen.has(key)) seen.set(key, user)
    }
  }
  // An account saved here opens its page in the app, with its current avatar
  // (the server's `saved_photo_tags`, by the handle as tagged); any other
  // opens the platform's profile, with no avatar, as a quote's author does.
  const saved = new Map(
    (root.value?.saved_photo_tags ?? []).map((account) => [
      String(account.data.username).toLowerCase(),
      authorIdentity(account),
    ]),
  )
  return [...seen.entries()].map(([key, user]) => {
    const account = saved.get(key)
    return {
      username: user.username,
      name: user.name,
      avatar: account?.href ? account.avatar : undefined,
      href:
        account?.href ??
        profileURL({
          type: root.value!.type,
          username: user.username,
          external_id: user.id,
        }),
    }
  })
})
</script>

<template>
  <!-- One line under the media, with room to stand apart from it; a long
       list wraps rather than overflowing. -->
  <p
    v-if="users.length"
    class="photo-tags text-subtle leading-[1.4] mx-0 mb-0 mt-2.5 flex gap-1 items-start text-13"
  >
    <!-- On the first line's centre: (13px × 1.4 − 14px) / 2. -->
    <span
      class="i-lucide-user mt-0.5 size-3.5"
      role="img"
      aria-label="照片圈人"
    />
    <span class="users min-w-0 [overflow-wrap:anywhere]"
      ><template v-for="(user, index) in users" :key="user.username"
        ><template v-if="index">、</template
        ><AppLink
          :href="user.href"
          :title="user.name"
          class="text-link whitespace-nowrap"
          ><img
            v-if="user.avatar"
            class="mr-0.75 align-[-0.1875rem] rounded-full bg-fill size-4 object-cover"
            :src="user.avatar"
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
          />@{{ user.username }}</AppLink
        ></template
      ></span
    >
  </p>
</template>
