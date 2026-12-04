<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { call, client, type Collection } from '../api'
import { useCopyLink } from '../composables/useCopyLink'
import { toastFailure } from '../composables/useToast'
import { host } from '../host'
import { linkChoices, shareText, type LinkChoice } from '../link-choices'
import { shareSlug } from '../share'
import { can, telegramBot } from '../user'

/**
 * The links of a post's or an account's ⋯ (ActionMenu), a row each: the
 * row copies, and in the Mini App the button at its end sends the link
 * through Telegram. Telegram's own share, in the Mini App's menu, sends the bot's
 * profile link and cannot be changed. Prepared messages (`shareMessage`)
 * are not used, as each needs the server to make one through the Bot API.
 */
const props = defineProps<{
  collection: Collection
  /** The menu is open: what the links need is read then. */
  open: boolean
  /** ActionMenu's attributes of an item. */
  item: Record<string, unknown>
}>()
const emit = defineEmits<{ chose: [] }>()

const tg = host()?.initData ? host() : undefined
// Neither behind a public link nor in a client too old for it.
const send = computed(() => (shareSlug.value ? undefined : tg?.shareURL))
const slug = shallowRef<string>()
const bot = shallowRef<string | null>()
const telegram = shallowRef<string>()

// Read ahead of the choice: a clipboard may refuse a write that waited for
// the network after the press.
watch(
  () => [props.open, props.collection.id] as const,
  ([open, id]) => {
    slug.value = undefined
    if (!open || shareSlug.value) return
    const current = () => props.open && props.collection.id === id
    // Only who may share may list the links.
    if (can.share)
      void (async () => {
        try {
          const links = await call(
            client.shares.$get({ query: { collection: id } }),
          )
          // The rest make it public through a folder or an account.
          const own = links.find(
            (s) => s.target === 'collection' && s.target_id === id,
          )
          if (current()) slug.value = own?.slug
        } catch (error) {
          toastFailure(error)
        }
      })()
    // In a browser, the Mini App's link for someone with Telegram bound;
    // asked once a page, and nothing to say if it can't be.
    if (!tg)
      void telegramBot().then((name) => {
        if (current()) telegram.value = name
      })
    if (tg && !bot.value)
      void (async () => {
        try {
          const answer = await call(client.auth.telegram.$get())
          bot.value = answer!.bot
        } catch (error) {
          toastFailure(error)
        }
      })()
  },
  { immediate: true },
)

const choices = computed(() =>
  linkChoices(props.collection, {
    slug: slug.value,
    bot: tg && !shareSlug.value ? bot.value : false,
    telegram: shareSlug.value ? undefined : telegram.value,
  }),
)
const copyLink = useCopyLink()
// Read before `chose`, which may let go of the row the menu is for.
function copy({ url, name }: LinkChoice) {
  emit('chose')
  void copyLink(url!, name)
}
function share({ url }: LinkChoice) {
  const text = shareText(props.collection)
  const to = send.value!
  emit('chose')
  try {
    to(url!, text)
  } catch (error) {
    toastFailure(error)
  }
}

/** Left and right move between a row's two buttons. */
function sideways(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const buttons = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'button:not(:disabled)',
    ),
  ]
  const next =
    buttons[
      buttons.indexOf(document.activeElement as HTMLElement) +
        (event.key === 'ArrowRight' ? 1 : -1)
    ]
  if (!next) return
  event.preventDefault()
  next.focus()
}
</script>

<template>
  <div
    v-for="choice in choices"
    :key="choice.key"
    class="action-row relative"
    :class="{ sendable: send }"
    @keydown="sideways"
  >
    <button
      type="button"
      class="action"
      v-bind="item"
      :disabled="!choice.url"
      @click="copy(choice)"
    >
      <span :class="choice.icon" class="lead text-subtle" aria-hidden="true" />
      <span
        >复制{{ choice.name
        }}<span v-if="choice.reason" class="text-subtle font-normal">
          · {{ choice.reason }}</span
        ></span
      >
    </button>
    <button
      v-if="send"
      type="button"
      class="send icon-button size-9 right-2 top-1/2 absolute focus-visible:outline-offset--2 disabled:opacity-40 -translate-y-1/2"
      v-bind="item"
      :disabled="!choice.url"
      :aria-label="`分享${choice.name}到Telegram`"
      :title="`分享${choice.name}到Telegram`"
      @click="share(choice)"
    >
      <span class="i-lucide-send size-4.5" aria-hidden="true" />
    </button>
  </div>
</template>
