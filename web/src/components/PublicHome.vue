<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCollection } from '../composables/useCollection'
import { kindlessAddress, onKind } from '../folders'
import { listsProfiles } from '../presentation'
import CollectionDetail from './CollectionDetail.vue'
import CollectionView from './CollectionView.vue'
import CollectionSkeleton from './ui/CollectionSkeleton.vue'
import ListSection from './ui/ListSection.vue'
import PageTabs from './ui/PageTabs.vue'
import type { PublicShareInfo } from '../api'
// What a public link opens: the shared collection's page, or the shared
// folder's list, with a tab per kind only when it holds both. The visitor's
// filters, order and tab live in the address, so a filtered view can be
// linked; the accounts tab is written as its entity types, as on the home
// page. Filtering and switching tabs replace the address, so Back leaves
// the list rather than step through them.
const props = defineProps<{
  share?: PublicShareInfo
  showSensitive?: boolean
}>()
const route = useRoute()
const router = useRouter()
const tabs = [
  { value: 'post', label: '帖子' },
  { value: 'profile', label: '账号' },
] as const
type Kind = (typeof tabs)[number]['value']
/** The address's query while this page is shown; kept while away from it. */
const address = computed<string>((previous) =>
  route.name === 'share'
    ? route.fullPath.split('?')[1]?.split('#')[0] || ''
    : (previous ?? ''),
)
const onlyProfiles = computed(
  () => !props.share?.posts && !!props.share?.profiles,
)
const both = computed(() => !!props.share?.posts && !!props.share?.profiles)
/** The tab shown: the address's, unless the folder holds one kind alone. */
const kind = computed<Kind>(() => {
  if (props.share && !both.value) return onlyProfiles.value ? 'profile' : 'post'
  return listsProfiles(address.value) ? 'profile' : 'post'
})
/** The list's query: the address, its entity types on the tab shown. */
const query = computed(() =>
  listsProfiles(address.value) === (kind.value === 'profile')
    ? address.value
    : onKind(address.value, kind.value),
)
/** The address with posts or accounts typed in its query on their tab. */
const kindless = computed(() =>
  route.name === 'share' ? kindlessAddress(address.value, false) : undefined,
)
watch(
  kindless,
  (value) => {
    if (value === undefined) return
    const slug = String(route.params.slug)
    void router.replace(`/s/${slug}${value ? `?${value}` : ''}`)
  },
  { immediate: true },
)
const { items, next, total, loading, refreshing, error, load, refresh, more } =
  useCollection()
const folder = computed(() => props.share?.target === 'folder')
// The layout is not part of what is listed.
const listed = computed(() => {
  const q = new URLSearchParams(query.value)
  q.delete('layout')
  return q.toString()
})
watch(
  () => folder.value && kindless.value === undefined && listed.value,
  (value) => {
    if (value !== false) void load(query.value)
  },
  { immediate: true },
)
function search(value: string) {
  const slug = String(route.params.slug)
  void router.replace(`/s/${slug}${value ? `?${value}` : ''}`)
}
/** An order only one kind has (posts' 发帖时间, accounts' counts). */
const SORTS_OF: Record<Kind, string[]> = {
  post: ['published'],
  profile: ['followers', 'following'],
}
/**
 * The other tab keeps the filters, as on the home page and in a folder;
 * an order the other kind has not goes back to its default.
 */
function tabLink(value: Kind) {
  if (value === kind.value) return route.fullPath
  const q = new URLSearchParams(onKind(address.value, value))
  if (SORTS_OF[kind.value].includes(q.get('sort') ?? '')) {
    q.delete('sort')
    q.delete('order')
  }
  const slug = String(route.params.slug)
  return `/s/${slug}${q.size ? `?${q}` : ''}`
}
/** 帖子 and 账号 as X's tabs, as on the owner's library. */
const pageTabs = computed(() =>
  tabs.map((option) => ({
    label: option.label,
    to: tabLink(option.value),
    on: kind.value === option.value,
  })),
)
</script>

<template>
  <ListSection v-if="!share"><CollectionSkeleton detail /></ListSection>
  <CollectionDetail
    v-else-if="share.target === 'collection'"
    :id="share.collection_id!"
    :show-sensitive="showSensitive"
  />
  <template v-else>
    <PageTabs v-if="both" label="类型" :tabs="pageTabs" replace />
    <CollectionView
      :items="items"
      :query="query"
      :loading="loading"
      :error="error"
      :next="next"
      :total="total"
      :show-sensitive="showSensitive"
      :refreshing="refreshing"
      aside-filters
      @search="search"
      @refresh="refresh"
      @more="more"
      @retry="load(query)"
    />
  </template>
</template>
