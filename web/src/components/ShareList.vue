<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { call, client, errorText, type ListedShare } from '../api'
import { useCopyLink } from '../composables/useCopyLink'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { toast, toastFailure } from '../composables/useToast'
import { shareURL } from '../share'
import { isCustomSlug } from '../slug'
import ConfirmSheet from './ConfirmSheet.vue'
import ShareSheet from './ShareSheet.vue'
import AppLink from './ui/AppLink.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings → 公开链接: every live public link, what it shares, its address
// (the path alone: the origin is the same for all, and the share sheet
// shows it whole) and when it was made. A row opens the share sheet (custom link, copy,
// back to random, stop); copying, opening and stopping are also on the row.
const items = shallowRef<ListedShare[]>()
const error = shallowRef('')
const busy = shallowRef(false)
/** The link whose share sheet is open. */
const editing = shallowRef<ListedShare>()
const stopping = shallowRef<ListedShare>()
const KINDS = { folder: '收藏夹', account: '账号', post: '动态' } as const
const sheetTitle = (share: ListedShare) =>
  share.kind === 'folder'
    ? `公开分享收藏夹「${share.title}」`
    : share.kind === 'account'
      ? '公开分享这个账号'
      : '公开分享这条收藏'

async function load() {
  try {
    items.value = await call(client.shares.$get({ query: {} }))
    error.value = ''
  } catch (e) {
    error.value = errorText(e)
  }
}
onShown(load)
// Not read: read again when it may work now.
useRetry(() => !!error.value, load)

const copyLink = useCopyLink()
async function stop() {
  const share = stopping.value
  if (!share || busy.value) return
  busy.value = true
  try {
    await call(client.shares[':id'].$delete({ param: { id: share.id } }))
    toast('已取消公开')
    stopping.value = undefined
    await load()
  } catch (e) {
    stopping.value = undefined
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <SkeletonRows
    v-if="!items && !error"
    :rows="3"
    hint
    label="正在读取公开链接"
  />
  <ListSection v-if="items || error">
    <p
      v-if="error"
      class="leading-[1.5] m-0 px-inset py-3.5 text-15"
      role="alert"
    >
      {{ error }}
    </p>
    <ListButton v-if="error" label="重试" @select="load" />
    <p
      v-if="items && !items.length"
      class="text-subtle leading-[1.5] m-0 px-inset py-3.5 text-15"
    >
      还没有公开链接。在收藏夹、账号或动态的菜单中选「公开分享」。
    </p>
    <div
      v-for="s in items"
      :key="s.id"
      class="share-row pl-inset hairline-between flex min-h-14 [--hairline-start:var(--inset)] items-center"
    >
      <button
        type="button"
        class="text-text py-2.5 pr-2 text-left pressable flex-1 min-w-0"
        :aria-label="`${s.title || KINDS[s.kind]}，${KINDS[s.kind]}，管理链接`"
        @click="editing = s"
      >
        <span class="block wrap-anywhere text-16"
          >{{ s.title || KINDS[s.kind]
          }}<span
            class="text-subtle ml-1.5 px-1.5 py-0.25 align-[0.125rem] rounded-md bg-fill inline-block whitespace-nowrap text-12"
            >{{ KINDS[s.kind] }}</span
          ></span
        ><small
          class="share-address text-link leading-[1.45] block wrap-anywhere text-13"
          >/s/{{ s.slug }}</small
        ><small class="text-subtle leading-[1.45] block text-13"
          >{{ isCustomSlug(s.slug) ? '自定义链接' : '随机链接' }} ·
          创建于<TimeText :at="s.created_at"
        /></small>
      </button>
      <button
        type="button"
        class="icon-button flex-none size-9"
        :aria-label="`复制${s.title || KINDS[s.kind]}的链接`"
        @click="copyLink(shareURL(s.slug), '链接')"
      >
        <span class="i-lucide-copy size-4.5" aria-hidden="true" />
      </button>
      <AppLink
        class="icon-button flex-none size-9"
        :href="shareURL(s.slug)"
        :aria-label="`打开${s.title || KINDS[s.kind]}的公开页面`"
      >
        <span class="i-lucide-external-link size-4.5" aria-hidden="true" />
      </AppLink>
      <button
        type="button"
        class="row-action text-destructive"
        :aria-label="`取消公开${s.title || KINDS[s.kind]}`"
        :disabled="busy"
        @click="stopping = s"
      >
        取消公开
      </button>
    </div>
  </ListSection>
  <ShareSheet
    :id="editing?.target_id ?? ''"
    :open="!!editing"
    :target="editing?.target ?? 'collection'"
    :title="editing ? sheetTitle(editing) : ''"
    @changed="load"
    @cancel="editing = undefined"
  />
  <ConfirmSheet
    :open="!!stopping"
    :title="`取消公开${stopping ? stopping.title || KINDS[stopping.kind] : ''}？`"
    description="链接立即失效，再次公开会得到新的链接。"
    confirm-label="取消公开"
    :busy="busy"
    @confirm="stop"
    @cancel="stopping = undefined"
  />
</template>
