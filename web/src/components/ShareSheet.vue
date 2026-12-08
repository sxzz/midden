<script setup vapor lang="ts">
import { useClipboard } from '@vueuse/core'
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { call, client, errorText, type Share } from '../api'
import { toast } from '../composables/useToast'
import { shareAddress, shareURL } from '../share'
import { isCustomSlug, normalizeSlug, slugProblem } from '../slug'
import SheetDialog from './ui/SheetDialog.vue'
const props = defineProps<{
  open: boolean
  target: 'folder' | 'collection'
  id: string
  title: string
}>()
const emit = defineEmits<{ changed: []; cancel: [] }>()
const slugId = useId()
const slugHintId = useId()
const field = useTemplateRef<HTMLInputElement>('field')
const share = shallowRef<Share>()
const loading = shallowRef(false)
const busy = shallowRef(false)
const error = shallowRef('')
// Shown readable; copied escaped (`shareURL`).
const link = computed(() => (share.value ? shareAddress(share.value.slug) : ''))
// Anyone can guess a custom slug, so random stays the default.
const custom = computed(() => !!share.value && isCustomSlug(share.value.slug))
const draft = shallowRef('')
const slugError = shallowRef('')
watch(share, (value) => {
  draft.value = value && isCustomSlug(value.slug) ? value.slug : ''
  slugError.value = ''
})
/** The slug being typed, as the server will store it. */
const wanted = computed(() => normalizeSlug(draft.value))
/** What is wrong with the slug being typed, before it is sent. */
const problem = computed(() => (draft.value ? slugProblem(draft.value) : ''))
const savable = computed(
  () =>
    !!draft.value &&
    !problem.value &&
    wanted.value !== share.value?.slug &&
    !busy.value,
)
/** Give the link another slug, or a random one again; the old one stops. */
async function setSlug(slug: string | null) {
  const current = share.value
  if (!current) return
  busy.value = true
  slugError.value = ''
  try {
    share.value = await call(
      client.shares[':id'].$patch({
        param: { id: current.id },
        json: { slug },
      }),
    )
    toast(slug ? '已更新链接' : '已改回随机链接')
    emit('changed')
  } catch (e) {
    slugError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function load() {
  loading.value = true
  error.value = ''
  share.value = undefined
  try {
    const all = await call(client.shares.$get({ query: {} }))
    share.value = all.find(
      (s) => s.target === props.target && s.target_id === props.id,
    )
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
)
async function create() {
  busy.value = true
  error.value = ''
  try {
    share.value = await call(
      client.shares.$post({ json: { target: props.target, id: props.id } }),
    )
    emit('changed')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function revoke() {
  const current = share.value
  if (!current) return
  busy.value = true
  error.value = ''
  try {
    await call(client.shares[':id'].$delete({ param: { id: current.id } }))
    share.value = undefined
    toast('已取消公开')
    emit('changed')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
const { copy: write, copied } = useClipboard()
async function copy() {
  const current = share.value
  if (!current) return
  // Its fallback, execCommand, can throw where it is gone.
  await write(shareURL(current.slug)).catch(() => {})
  if (copied.value) return toast('已复制链接')
  // No clipboard (plain http, some web views): selected, to copy by hand.
  field.value?.select()
  toast('请手动复制链接')
}
/** A custom link typed and not saved yet. */
const dirty = computed(
  () => draft.value !== (custom.value ? share.value!.slug : ''),
)
</script>

<template>
  <SheetDialog
    :open="open"
    :error="error"
    :title="title"
    description="任何拿到链接的人都能查看，无需登录。"
    :busy="busy"
    :dirty="dirty"
    wide
    @cancel="emit('cancel')"
  >
    <p
      v-if="error"
      class="text-destructive leading-[1.5] m-0 px-4 pb-3 text-center text-14"
      role="alert"
    >
      {{ error }}
    </p>
    <template v-if="share">
      <div class="px-4 pb-4 block">
        <input
          ref="field"
          class="text-text px-3 py-2.5 border-0 rounded-2.5 bg-fill w-full text-ellipsis text-14"
          :value="link"
          aria-label="公开链接"
          readonly
          @focus="($event.target as HTMLInputElement).select()"
        />
      </div>
      <form
        class="px-4 pb-4 gap-1.5 grid"
        @submit.prevent="savable && setSlug(wanted)"
      >
        <label class="text-subtle text-13" :for="slugId">自定义链接</label>
        <span class="pl-3 rounded-2.5 bg-fill flex gap-1 items-center"
          ><span class="text-subtle text-14" aria-hidden="true">/s/</span
          ><input
            :id="slugId"
            v-model.trim="draft"
            class="text-text py-2.5 pl-0 pr-3 border-0 rounded-2.5 bg-transparent flex-1 min-w-0 w-full text-ellipsis text-14"
            :placeholder="custom ? '' : '例如my-picks'"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            maxlength="160"
            :aria-invalid="!!(problem || slugError)"
            :aria-describedby="slugHintId"
          /><button
            type="submit"
            class="text-link px-3.5 min-h-10 text-15 disabled:text-subtle"
            :disabled="!savable"
          >
            保存
          </button></span
        >
        <span
          :id="slugHintId"
          class="hint leading-[1.4] text-13"
          :class="problem || slugError ? 'text-destructive' : 'text-subtle'"
          :role="problem || slugError ? 'alert' : undefined"
          >{{
            problem ||
            slugError ||
            (wanted !== draft
              ? `将保存为 /s/${wanted}`
              : '任何语言的文字、数字、表情和 -，2到64个字符，字母不分大小写；改动后旧链接立即失效。')
          }}</span
        >
      </form>
    </template>
    <template #actions>
      <template v-if="share">
        <button
          type="button"
          class="action primary"
          :disabled="busy"
          @click="copy"
        >
          复制链接
        </button>
        <button
          v-if="custom"
          type="button"
          class="action"
          :disabled="busy"
          @click="setSlug(null)"
        >
          改回随机链接
        </button>
        <button
          type="button"
          class="action destructive"
          :disabled="busy"
          @click="revoke"
        >
          取消公开
        </button>
      </template>
      <button
        v-else
        type="button"
        class="action primary"
        :disabled="busy || loading"
        @click="create"
      >
        创建公开链接
      </button>
    </template>
  </SheetDialog>
</template>
