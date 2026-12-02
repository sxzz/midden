<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { menuOpener, type MenuOpener } from '../action-menu'
import { toast } from '../composables/useToast'
import { can } from '../user'
import MediaRemovalSheet from './MediaRemovalSheet.vue'
import SelectionMenuSheet from './SelectionMenuSheet.vue'
import AppLink from './ui/AppLink.vue'
import UpdateSheet from './UpdateSheet.vue'
import type { RemovalEffect } from '../api'
const props = defineProps<{
  selected: string[]
  /** Every collection currently listed, for selecting them all at once. */
  listed: string[]
  /** The selected accounts' keys, which may be compared. */
  profiles?: string[]
}>()
const emit = defineEmits<{
  select: [ids: string[]]
  /** The update is running: selection ends, this bar stays to link to it. */
  started: []
  /** Asks to delete the selection; the list confirms it. */
  delete: []
  close: []
  /** Media of the selection was removed: sizes changed. */
  mediaRemoved: []
}>()
const ACTION =
  'grid min-h-11 place-items-center whitespace-nowrap rounded-lg px-2 text-15 text-link disabled:text-subtle not-disabled:pressable'
const ACTION_ICON = ACTION.replace('px-2', 'px-0')
const STATUS = 'm-0 min-w-0 flex-1 text-14 leading-[1.4] text-subtle'
const sheet = shallowRef(false)
const removing = shallowRef(false)
const menu = shallowRef(false)
/** How the ⋯ menu was last opened (see action-menu.ts). */
const opener = shallowRef<MenuOpener>()
function openMenu(event: MouseEvent) {
  opener.value = menuOpener(event)
  menu.value = true
}
// The menu closes first: each choice is confirmed by its own sheet.
function openFromMenu(choice: 'media' | 'delete') {
  menu.value = false
  if (choice === 'media') removing.value = true
  else emit('delete')
}
function removed(effect: RemovalEffect) {
  removing.value = false
  toast(`已删除${effect.media}个媒体`)
  emit('mediaRemoved')
}
/** Without the deletions, the menu has the comparison alone. */
const comparing = computed(() => (props.profiles?.length ?? 0) > 1)
/** The started update's record and how many it covers. */
const started = shallowRef<{ record: string; count: number }>()
const allSelected = computed(
  () =>
    props.listed.length > 0 &&
    props.listed.every((id) => props.selected.includes(id)),
)
// The update is one record: its page follows the progress, not this bar.
function onStarted(record: string) {
  sheet.value = false
  started.value = { record, count: props.selected.length }
  emit('started')
}
</script>

<template>
  <div
    class="toolbar mx-gutter p-1 rounded bg-card flex gap-0.5 shadow-[0_0_0_1px_var(--separator),0_0.25rem_1rem_rgba(0,0,0,0.12)] items-center bottom-[max(0.5rem,var(--app-inset-bottom))] sticky z-5"
    role="region"
    aria-label="多选"
  >
    <template v-if="started">
      <p :class="`${STATUS} px-1.5`" role="status">
        已开始更新{{ started.count }}项
      </p>
      <button type="button" :class="ACTION" @click="emit('close')">关闭</button>
      <AppLink
        class="font-semibold"
        :class="ACTION"
        :to="{ name: 'capture', params: { id: started.record } }"
        @navigate="emit('close')"
      >
        查看进度
      </AppLink>
    </template>
    <template v-else>
      <button type="button" :class="ACTION" @click="emit('close')">取消</button>
      <p :class="`${STATUS} flex flex-wrap items-center justify-center`">
        <span class="text-text whitespace-nowrap"
          >已选{{ selected.length }}项</span
        >
        <button
          type="button"
          class="text-link px-1 rounded-lg min-h-11 whitespace-nowrap text-13 disabled:text-subtle not-disabled:pressable"
          :disabled="!listed.length"
          @click="emit('select', allSelected ? [] : listed)"
        >
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
      </p>
      <button
        v-if="can.capture"
        type="button"
        class="font-semibold"
        :class="ACTION"
        :disabled="!selected.length"
        @click="sheet = true"
      >
        更新
      </button>
      <button
        type="button"
        class="min-w-10"
        :class="ACTION_ICON"
        aria-label="更多操作"
        title="更多操作"
        :disabled="!selected.length || (!can.delete && !comparing)"
        aria-haspopup="menu"
        :aria-expanded="menu"
        @click="openMenu"
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5.5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18.5" cy="12" r="1.6" />
        </svg>
      </button>
    </template>
  </div>
  <UpdateSheet
    v-if="can.capture"
    :open="sheet"
    :target="{ target: 'many', ids: selected }"
    @started="onStarted"
    @cancel="sheet = false"
  />
  <SelectionMenuSheet
    :open="menu"
    :opener="opener"
    :count="selected.length"
    :profiles="profiles"
    @navigate="menu = false"
    @remove-media="openFromMenu('media')"
    @delete="openFromMenu('delete')"
    @cancel="menu = false"
  />
  <MediaRemovalSheet
    v-if="can.delete"
    :open="removing"
    :target="{ ids: selected }"
    :title="`删除${selected.length}项的媒体？`"
    @removed="removed"
    @cancel="removing = false"
  />
</template>
