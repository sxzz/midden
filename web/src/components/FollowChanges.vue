<script setup vapor lang="ts">
import { computed, onActivated, onUnmounted, shallowRef, watch } from 'vue'
import {
  errorText,
  previewURL,
  type FollowAccount,
  type FollowChanges,
} from '../api'
import { useRetry } from '../composables/useRetry'
import { accountName, followDays } from '../follows'
import { useHeaderRefresh } from '../header-actions'
import { readFollowChanges } from '../reads'
import { collectionRoute } from '../share'
import AppLink from './ui/AppLink.vue'
import LoadError from './ui/LoadError.vue'
import LoadingImage from './ui/LoadingImage.vue'
import PlatformIcon from './ui/PlatformIcon.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
// A compact row of a line's accounts: across the card, the inset as its
// padding, so its shade reaches the card's sides as a ListRow's.
const ROW =
  'account-row min-h-11 w-full flex items-center gap-2.5 px-inset py-1 text-left focus-visible:outline-offset--2'
const AVATAR = 'avatar size-8 flex-none overflow-hidden rounded-full bg-fill'
const props = defineProps<{ id: string; showSensitive?: boolean }>()
const changes = shallowRef<FollowChanges>()
const error = shallowRef('')
const loading = shallowRef(false)
let controller = new AbortController()
async function load() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  try {
    const result = await readFollowChanges(props.id, undefined, signal)
    if (signal.aborted) return
    changes.value = result
    error.value = ''
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
// Nothing else would share its row: refresh goes to the page's header.
useHeaderRefresh(() => ({
  busy: loading.value && !!changes.value,
  refresh: load,
}))
watch(
  () => props.id,
  () => {
    changes.value = undefined
    void load()
  },
  { immediate: true },
)
// Kept in the navigation cache: coming back after an update shows its changes.
let mounted = false
onActivated(() => {
  if (mounted) void load()
  mounted = true
})
onUnmounted(() => controller.abort())
const days = computed(() => followDays(changes.value))
// A sensitive avatar stays blurred unless all sensitive media are shown.
const blurred = (account: FollowAccount) =>
  !!account.avatar?.sensitive && !props.showSensitive
// Not read: read again when it may work now.
useRetry(() => !!error.value && !loading.value, load)
</script>

<template>
  <div class="px-gutter">
    <LoadError v-if="error" :error="error" @retry="load" />
    <template v-if="!changes && loading">
      <SkeletonRows title :rows="3" avatar hint label="正在读取变化" />
      <SkeletonRows title :rows="2" avatar hint />
    </template>
    <section
      v-for="day in days"
      :key="day.label"
      class="day mb-4.5 transition-opacity duration-200"
      :class="loading && 'opacity-60'"
    >
      <h2 class="day-label text-subtle font-semibold mb-2 mt-0 px-1 text-15">
        {{ day.label }}
      </h2>
      <ol class="m-0 p-0 list-none">
        <li
          v-for="entry in day.entries"
          :key="entry.id"
          class="entry change-entry"
        >
          <span
            class="time text-subtle leading-5 mb-1.5 block tabular-nums text-13"
            ><TimeText :at="entry.datetime" form="clock"
          /></span>
          <div class="card-surface overflow-hidden">
            <div
              v-for="line in entry.lines"
              :key="line.type"
              class="line pb-1.5 pt-3 hairline-between [--hairline-start:var(--inset)]"
            >
              <p class="label text-subtle font-medium m-0 px-inset text-13">
                {{ line.label }} {{ line.accounts.length
                }}<span
                  v-if="line.since"
                  class="note font-normal ml-1.5 before:content-['·_']"
                  ><TimeText :at="line.since" />之后</span
                >
              </p>
              <ul class="mx-0 mb-0 mt-1 p-0 list-none">
                <li v-for="account in line.accounts" :key="account.entity_id">
                  <AppLink
                    v-if="account.collection_id"
                    :class="[ROW, 'pressable']"
                    :to="collectionRoute(account.collection_id)"
                  >
                    <span
                      :class="[
                        AVATAR,
                        blurred(account) &&
                          'blurred [&_img]:(scale-120 blur-[0.375rem])',
                      ]"
                    >
                      <LoadingImage
                        v-if="account.avatar"
                        class="size-full object-cover !min-h-0"
                        :src="previewURL(account.avatar)"
                        alt=""
                      />
                    </span>
                    <span class="flex flex-col min-w-0">
                      <span class="flex min-w-0 items-center"
                        ><span
                          class="name truncate text-15"
                          :lang="account.name ? account.lang : undefined"
                          >{{ accountName(account) }}</span
                        ><PlatformIcon
                          v-if="!(account.name && account.username)"
                          :type="account.type"
                          class="text-subtle ml-1 flex-none text-13"
                      /></span>
                      <span
                        v-if="account.name && account.username"
                        class="text-subtle flex min-w-0 items-center text-13"
                        ><span class="min-w-0 truncate"
                          >@{{ account.username }}</span
                        ><PlatformIcon
                          :type="account.type"
                          class="ml-[0.25em] flex-none"
                      /></span>
                    </span>
                  </AppLink>
                  <span v-else :class="ROW">
                    <span
                      :class="[
                        AVATAR,
                        blurred(account) &&
                          'blurred [&_img]:(scale-120 blur-[0.375rem])',
                      ]"
                    >
                      <LoadingImage
                        v-if="account.avatar"
                        class="size-full object-cover !min-h-0"
                        :src="previewURL(account.avatar)"
                        alt=""
                      />
                    </span>
                    <span class="flex flex-col min-w-0">
                      <span class="flex min-w-0 items-center"
                        ><span
                          class="name truncate text-15"
                          :lang="account.name ? account.lang : undefined"
                          >{{ accountName(account) }}</span
                        ><PlatformIcon
                          v-if="!(account.name && account.username)"
                          :type="account.type"
                          class="text-subtle ml-1 flex-none text-13"
                      /></span>
                      <span
                        v-if="account.name && account.username"
                        class="text-subtle flex min-w-0 items-center text-13"
                        ><span class="min-w-0 truncate"
                          >@{{ account.username }}</span
                        ><PlatformIcon
                          :type="account.type"
                          class="ml-[0.25em] flex-none"
                      /></span>
                    </span>
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </li>
      </ol>
    </section>
    <p
      v-if="changes?.truncated"
      class="footnote text-subtle leading-[1.5] m-0 px-1 text-13"
    >
      只列出最近1000条变化。
    </p>
  </div>
</template>
