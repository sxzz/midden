<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { call, client, errorText, type PreviewChat } from '../api'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { toast, toastFailure } from '../composables/useToast'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings -> Telegram: the groups whose members' links the
// bot previews. Only the admin's /preview on in a group adds one, which
// shows they are there; here they are listed and removed. Removing one is
// undone by /preview on, so it asks nothing first.
const chats = shallowRef<PreviewChat[]>()
const error = shallowRef('')
const busy = shallowRef(false)

async function load() {
  try {
    chats.value = await call(client.instance['telegram-previews'].$get())
    error.value = ''
  } catch (e) {
    error.value = errorText(e)
  }
}
onShown(load)
useRetry(() => !!error.value, load)

async function remove(chat: PreviewChat) {
  if (busy.value) return
  busy.value = true
  try {
    chats.value = await call(
      client.instance['telegram-previews'][':chat'].$delete({
        param: { chat: chat.id },
      }),
    )
    toast(`已移除「${chat.title}」。`)
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <SkeletonRows
    v-if="!chats && !error"
    title
    :rows="1"
    hint
    label="正在读取预览群组"
  />
  <ListSection
    v-else
    title="预览群组"
    footnote="这些群组中成员发送的链接会得到预览，不会保存。在群组中发送/preview on添加，发送/preview off关闭。"
  >
    <p v-if="error" class="list-notice" role="alert">{{ error }}</p>
    <ListRow v-if="error" label="重试" @select="load" />
    <p v-else-if="!chats?.length" class="text-subtle list-notice">
      还没有群组。
    </p>
    <ListRow v-for="chat in chats" :key="chat.id" as="div" class="chat">
      {{ chat.title }}
      <template #hint
        ><template v-if="chat.username">@{{ chat.username }} · </template
        >添加于<TimeText :at="chat.added_at" /><span
          v-if="chat.problem"
          class="text-destructive block"
          >{{ chat.problem }}</span
        ></template
      >
      <template #actions>
        <button
          type="button"
          class="row-action text-destructive"
          :aria-label="`移除${chat.title}`"
          :disabled="busy"
          @click="remove(chat)"
        >
          移除
        </button>
      </template>
    </ListRow>
  </ListSection>
</template>
