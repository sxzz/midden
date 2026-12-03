<script setup vapor lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue'
import { safeURL, type Collection } from '../api'
import { toast } from '../composables/useToast'
import { isRemoved, isUnavailable, present } from '../presentation'
import { isProfileEntity } from '../relations'
import { shareSlug } from '../share'
import { can } from '../user'
import CollectionAnnotations from './CollectionAnnotations.vue'
import DeleteSheet from './DeleteSheet.vue'
import LinkRows from './LinkRows.vue'
import MediaRemovalSheet from './MediaRemovalSheet.vue'
import ShareSheet from './ShareSheet.vue'
import ActionMenu from './ui/ActionMenu.vue'
import AppLink from './ui/AppLink.vue'
import SheetDialog from './ui/SheetDialog.vue'
import UpdateSheet from './UpdateSheet.vue'
import VideoRemovalSheet from './VideoRemovalSheet.vue'
import type { MenuOpener } from '../action-menu'
/**
 * A list row's ⋯ (CollectionRow): what the collection's own page offers,
 * with the same sheets, as far as the user may (user.ts). One for the whole
 * list (CollectionView), for the row it was opened from.
 */
const props = defineProps<{
  collection?: Collection
  opener?: MenuOpener
}>()
const emit = defineEmits<{
  close: []
  deleted: [ids: string[], withPosts: boolean]
  mediaRemoved: []
}>()
const open = shallowRef(false)
// Mounted by the first ⋯ opened: the menu then sees `open` change.
onMounted(() => (open.value = !!props.opener))
watch(
  () => props.opener,
  (opener) => (open.value = !!opener),
)
type Sheet =
  '' | 'update' | 'annotations' | 'share' | 'media' | 'videos' | 'delete'
const sheet = shallowRef<Sheet>('')
const id = computed(() => props.collection?.id ?? '')
const isProfile = computed(() => {
  const graph = props.collection?.graph
  return isProfileEntity(
    graph?.entities.find((entity) => entity.key === graph.root),
  )
})
const handle = computed(() =>
  props.collection && isProfile.value
    ? present(props.collection).handle
    : undefined,
)
const link = computed(() =>
  props.collection ? safeURL(props.collection.url) : undefined,
)
// Behind a public link a row only reads, as its page does.
const shared = computed(() => !!shareSlug.value)
const updatable = computed(() => !shared.value && can.capture)
const annotatable = computed(() => !shared.value && can.organize)
const shareable = computed(() => !shared.value && can.share)
const deletable = computed(() => !shared.value && can.delete)
const removable = computed(
  () =>
    !isProfile.value &&
    !!props.collection?.assets.some(
      (asset) => !isRemoved(asset) && !isUnavailable(asset),
    ),
)
function close() {
  open.value = false
  emit('close')
}
/** A choice: the menu closes, then the choice opens its own sheet. */
function choose(next: Sheet) {
  open.value = false
  sheet.value = next
}
function done() {
  sheet.value = ''
  emit('close')
}
</script>

<template>
  <ActionMenu
    v-slot="{ item }"
    :open="open"
    :opener="opener"
    :label="isProfile ? '账号操作' : '动态操作'"
    @cancel="close"
  >
    <button
      v-if="updatable"
      type="button"
      class="action"
      v-bind="item"
      @click="choose('update')"
    >
      更新
    </button>
    <AppLink
      v-if="link"
      class="action"
      v-bind="item"
      :href="link"
      @click="close"
    >
      打开原文
    </AppLink>
    <hr v-if="collection" class="separator" />
    <LinkRows
      v-if="collection"
      :collection="collection"
      :open="open"
      :item="item"
      @chose="close"
    />
    <hr v-if="annotatable || shareable" class="separator" />
    <button
      v-if="annotatable"
      type="button"
      class="action"
      v-bind="item"
      @click="choose('annotations')"
    >
      我的整理
    </button>
    <button
      v-if="shareable"
      type="button"
      class="action"
      v-bind="item"
      @click="choose('share')"
    >
      公开分享
    </button>
    <template v-if="deletable">
      <hr class="separator" />
      <button
        v-if="removable"
        type="button"
        class="action destructive"
        v-bind="item"
        @click="choose('media')"
      >
        删除这条动态的所有媒体
      </button>
      <button
        v-if="isProfile"
        type="button"
        class="action destructive"
        v-bind="item"
        @click="choose('videos')"
      >
        删除所有视频
      </button>
      <button
        type="button"
        class="action destructive"
        v-bind="item"
        @click="choose('delete')"
      >
        删除这条收藏
      </button>
    </template>
  </ActionMenu>
  <template v-if="collection">
    <UpdateSheet
      v-if="updatable"
      :open="sheet === 'update'"
      :target="{ target: 'collection', id }"
      :label="handle"
      @started="done"
      @cancel="done"
    />
    <SheetDialog
      v-if="annotatable"
      :open="sheet === 'annotations'"
      title="我的整理"
      @cancel="done"
    >
      <CollectionAnnotations
        v-if="sheet === 'annotations'"
        :id="id"
        :key="id"
        unfolded
      />
    </SheetDialog>
    <ShareSheet
      v-if="shareable"
      :id="id"
      :open="sheet === 'share'"
      target="collection"
      :title="isProfile ? '公开分享这个账号' : '公开分享这条收藏'"
      @cancel="done"
    />
    <MediaRemovalSheet
      v-if="deletable"
      :open="sheet === 'media'"
      :target="{ ids: [id] }"
      title="删除这条动态的所有媒体？"
      @removed="
        (effect) => {
          toast(`已删除${effect.media}个媒体`)
          emit('mediaRemoved')
          done()
        }
      "
      @cancel="done"
    />
    <VideoRemovalSheet
      v-if="deletable && isProfile"
      :id="id"
      :open="sheet === 'videos'"
      @started="done"
      @cancel="done"
    />
    <DeleteSheet
      v-if="deletable"
      :open="sheet === 'delete'"
      :ids="[id]"
      :title="isProfile ? '删除这个账号？' : '删除这条收藏？'"
      @deleted="
        (withPosts) => {
          emit('deleted', [id], withPosts)
          done()
        }
      "
      @cancel="done"
    />
  </template>
</template>
