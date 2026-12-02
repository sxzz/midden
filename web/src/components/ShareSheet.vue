<script setup vapor lang="ts">
import { useClipboard } from '@vueuse/core'
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { call, client, errorText, type Share } from '../api'
import { toast } from '../composables/useToast'
import { shareURL } from '../share'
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
const link = computed(() => (share.value ? shareURL(share.value.slug) : ''))
// A custom slug: lowercase letters, digits and inner dashes, as the server
// checks; a random one never has this form. Anyone can guess a custom slug,
// so random stays the default.
const CUSTOM = /^[a-z\d][a-z\d-]{1,62}[a-z\d]$/
const custom = computed(() => !!share.value && CUSTOM.test(share.value.slug))
const OTHER_CHARS = /[^a-z\d-]/
const draft = shallowRef('')
const slugError = shallowRef('')
watch(share, (value) => {
  draft.value = value && CUSTOM.test(value.slug) ? value.slug : ''
  slugError.value = ''
})
/** What is wrong with the slug being typed, before it is sent. */
const problem = computed(() => {
  const value = draft.value
  if (!value) return ''
  if (OTHER_CHARS.test(value)) return '只能用小写字母、数字和 -'
  if (value.length < 3) return '至少3个字符'
  if (value.length > 64) return '最多64个字符'
  if (value.startsWith('-') || value.endsWith('-')) return '不能以 - 开头或结尾'
  return ''
})
const savable = computed(
  () =>
    !!draft.value &&
    !problem.value &&
    draft.value !== share.value?.slug &&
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
  // Its fallback, execCommand, can throw where it is gone.
  await write(link.value).catch(() => {})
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
        @submit.prevent="savable && setSlug(draft)"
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
            maxlength="80"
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
            '小写字母、数字和 -，3到64个字符；改动后旧链接立即失效。'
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
