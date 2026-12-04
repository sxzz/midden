<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client, errorText, type TelegramStorage } from '../api'
import { toastFailure } from '../composables/useToast'
import FolderNameSheet from './FolderNameSheet.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'

// Settings -> Admin Panel -> Telegram: the storage chat. A post sent in
// inline mode may carry only pictures and videos Telegram already has; with
// a storage chat, those nobody sent through the bot yet go there first,
// silently. The chats offered are those the admin made the bot an
// administrator of (the server learns them as it happens); any other is
// entered by its id, @username or a message link. Choosing one saves it once
// the server checked the bot can post there.
const props = defineProps<{ storage: TelegramStorage }>()
const emit = defineEmits<{ saved: [storage: TelegramStorage] }>()
const busy = shallowRef(false)
const entering = shallowRef(false)
const error = shallowRef('')

const KIND = { channel: '频道', group: '群组', supergroup: '群组' } as const

type Chat = TelegramStorage['chats'][number]
/** What to choose from: the chats offered, and the saved one if not among them. */
const chats = computed((): Chat[] => {
  const { chat, chats } = props.storage
  if (!chat || chats.some((c) => c.id === chat.id)) return chats
  const { problem, ...saved } = chat
  return [{ ...saved, can_post: !problem }, ...chats]
})
const hint = (chat: Chat) =>
  [
    KIND[chat.type],
    chat.username && `@${chat.username}`,
    !chat.can_post && '机器人不能发送图片',
  ]
    .filter(Boolean)
    .join(' · ')

async function save(chat: string | null) {
  busy.value = true
  try {
    emit(
      'saved',
      await call(client.instance['telegram-storage'].$put({ json: { chat } })),
    )
  } finally {
    busy.value = false
  }
}
async function choose(chat: string | null) {
  const saved = props.storage.chat
  // The one chosen again is checked again only when it had a problem.
  if (busy.value || ((saved?.id ?? null) === chat && !saved?.problem)) return
  try {
    await save(chat)
  } catch (e) {
    toastFailure(e)
  }
}
function open() {
  error.value = ''
  entering.value = true
}
async function enter(text: string) {
  if (busy.value) return
  error.value = ''
  try {
    await save(text)
    entering.value = false
  } catch (e) {
    error.value = errorText(e)
  }
}
</script>

<template>
  <ListSection
    title="存图频道"
    footnote="内联模式发出的动态只能带Telegram已有的图片和视频。选择一个私有频道或群组后，没有经机器人发送过的图片和视频会先静默发到那里，请不要删除那里的消息。把机器人设为频道或群组的管理员后，它会出现在这里。"
  >
    <p
      v-if="storage.chat?.problem"
      class="text-destructive leading-[1.5] m-0 px-inset py-3.5 hairline-between [--hairline-start:var(--inset)] text-15"
      role="alert"
    >
      {{ storage.chat.problem }}内联结果暂时不带新的图片和视频。
    </p>
    <ListButton
      label="不使用"
      :trailing="storage.chat ? '' : '✓'"
      :disabled="busy"
      @select="choose(null)"
    />
    <ListButton
      v-for="chat in chats"
      :key="chat.id"
      class="chat"
      :label="chat.title"
      :hint="hint(chat)"
      :trailing="storage.chat?.id === chat.id ? '✓' : ''"
      :disabled="busy"
      @select="choose(chat.id)"
    />
    <ListButton label="填写ID或链接" chevron :disabled="busy" @select="open" />
  </ListSection>
  <FolderNameSheet
    :open="entering"
    title="存图频道"
    confirm-label="保存"
    placeholder="-100开头的ID、@用户名或消息链接"
    label="频道或群组"
    :maxlength="256"
    url
    :busy="busy"
    :error="error"
    @submit="enter"
    @cancel="entering = false"
  />
</template>
