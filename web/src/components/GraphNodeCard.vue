<script setup vapor lang="ts">
import { computed } from 'vue'
import { previewURL } from '../api'
import {
  kindLabels,
  nodeType,
  nodeURL,
  viewerLine,
  type GraphKind,
  type GraphNodeView,
} from '../graph'
import { collectionRoute } from '../share'
import { formatCount } from '../trends'
import AppLink from './ui/AppLink.vue'
import LoadingImage from './ui/LoadingImage.vue'
import PlatformIcon from './ui/PlatformIcon.vue'
import ViewerMark from './ViewerMark.vue'
// The account tapped in the graph: who it is, its own counts, and where to
// go from it. Only a saved profile the page may link to has pages here; any
// account with a handle has its page on the platform.
const props = defineProps<{
  view: GraphNodeView
  showSensitive?: boolean
  /** The chosen viewer's name, for the line on how it relates. */
  viewerName?: string
}>()
const emit = defineEmits<{ close: [] }>()
const KIND_COLOR: Record<GraphKind, string> = {
  following: 'text-[#2f7fd8]',
  followers: 'text-[#d9822b]',
  mutual: 'text-[#2e9e5b]',
}
const ACTION =
  'min-h-12 flex-1 px-2 text-center text-16 text-link grid place-items-center pressable focus-visible:outline-offset--2 [&+a]:shadow-[inset_1px_0_0_var(--separator)]'

const node = computed(() => props.view.node)
const original = computed(() => nodeURL(node.value))
const type = computed(() => nodeType(node.value))
// The name line shows the handle itself when there is no name.
const handleShown = computed(() => !!(node.value.name && node.value.username))
const avatar = computed(() =>
  node.value.avatar ? previewURL(node.value.avatar) : '',
)
const blurred = computed(
  () => !!node.value.avatar?.sensitive && !props.showSensitive,
)
/** The kind of a profile's graph; a comparison says more in its slot. */
const kind = computed(() =>
  props.view.kind && props.view.kind in kindLabels
    ? (props.view.kind as GraphKind)
    : undefined,
)
const viewerText = computed(() =>
  props.view.viewer && props.viewerName
    ? viewerLine(props.view.viewer, props.viewerName)
    : '',
)
const counts = computed(() => {
  const parts: string[] = []
  if (node.value.following !== undefined)
    parts.push(`关注${formatCount(node.value.following)}`)
  if (node.value.followers !== undefined)
    parts.push(`粉丝${formatCount(node.value.followers)}`)
  return parts
})
</script>

<template>
  <section
    class="card rounded-3.5 bg-card shadow-[0_4px_24px_rgba(0,0,0,0.18)] overflow-hidden"
    aria-label="账号"
  >
    <div class="py-3.5 pl-inset pr-2 flex gap-3 items-center">
      <span
        class="rounded-full bg-fill flex-none grid size-12 place-items-center overflow-hidden [&_.image-shell]:(size-full object-cover min-h-0!)"
        :class="blurred && '[&_img]:(blur-[0.375rem] scale-120)'"
      >
        <LoadingImage v-if="avatar" :src="avatar" alt="" />
        <span
          v-else
          class="initial font-semibold text-20"
          aria-hidden="true"
          :lang="view.lang"
          >{{ view.initial }}</span
        >
      </span>
      <span class="mr-auto flex flex-col min-w-0">
        <span class="flex min-w-0 items-center"
          ><span
            class="name font-semibold truncate text-16"
            :lang="view.lang"
            >{{ view.label }}</span
          ><PlatformIcon
            v-if="!handleShown"
            :type="type"
            class="text-subtle ml-1 flex-none text-13"
        /></span>
        <span
          v-if="handleShown"
          class="handle text-subtle flex min-w-0 items-center text-13"
          ><span class="min-w-0 truncate">@{{ node.username }}</span
          ><PlatformIcon :type="type" class="ml-[0.25em] flex-none"
        /></span>
        <span
          v-if="counts.length || kind"
          class="meta text-subtle mt-0.5 flex flex-wrap gap-x-2.5 gap-y-1 tabular-nums text-13"
        >
          <span v-if="kind" :class="KIND_COLOR[kind]">{{
            kindLabels[kind]
          }}</span>
          <span v-for="part in counts" :key="part">{{ part }}</span>
        </span>
        <span
          v-if="viewerText"
          class="viewer mt-1 flex gap-1.5 items-center text-13 [&_.viewer-mark]:(size-4! shadow-none!)"
          ><ViewerMark :relation="view.viewer!" />{{ viewerText }}</span
        >
        <slot />
      </span>
      <button
        type="button"
        class="text-subtle rounded-full flex-none grid size-9 self-start place-items-center focus-visible:outline-offset--2 active:bg-fill"
        aria-label="关闭"
        title="关闭"
        @click="emit('close')"
      >
        <span class="i-lucide-x size-4.5" aria-hidden="true" />
      </button>
    </div>
    <div
      v-if="node.collection_id || original"
      class="actions flex shadow-[inset_0_1px_0_var(--separator)]"
    >
      <template v-if="node.collection_id">
        <AppLink
          v-if="!view.center"
          :class="ACTION"
          :to="collectionRoute(node.collection_id, 'graph')"
        >
          以他为中心
        </AppLink>
        <AppLink :class="ACTION" :to="collectionRoute(node.collection_id)"
          >打开详情</AppLink
        >
      </template>
      <AppLink v-if="original" :class="ACTION" :href="original"
        >打开原文</AppLink
      >
    </div>
  </section>
</template>
