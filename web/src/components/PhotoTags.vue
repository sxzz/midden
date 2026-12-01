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
  <p v-if="users.length" class="photo-tags">
    <svg
      class="icon"
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      role="img"
      aria-label="照片圈人"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
    <span class="users"
      ><template v-for="(user, index) in users" :key="user.username"
        ><template v-if="index">、</template
        ><AppLink :href="user.href" :title="user.name" class="user"
          ><img
            v-if="user.avatar"
            class="avatar"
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

<style scoped>
/* One line under the media, with room to stand apart from it; a long list
   wraps rather than overflowing. */
.photo-tags {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--subtle);
}
.icon {
  flex: none;
  /* On the first line's centre: (13px × 1.4 − 14px) / 2. */
  margin-top: 2px;
}
.users {
  min-width: 0;
  overflow-wrap: anywhere;
}
.photo-tags a {
  color: var(--link);
}
/* A saved account: its avatar, round and as tall as the line, before the
   handle, both one link. */
.user {
  white-space: nowrap;
}
.avatar {
  width: 16px;
  height: 16px;
  margin-right: 3px;
  border-radius: 50%;
  object-fit: cover;
  vertical-align: -3px;
  background: var(--fill);
}
</style>
