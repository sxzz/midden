<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { call, client, type Collection } from '../api'
import { useCopyLink } from '../composables/useCopyLink'
import { toastFailure } from '../composables/useToast'
import { openOutside } from '../external-media'
import { host, telegramBrowser } from '../host'
import { linkChoices, type LinkChoice } from '../link-choices'
import { shareSlug } from '../share'
import { miniAppBot } from '../start-links'
import { can, telegramBot } from '../user'

/**
 * The links of a post's or an account's ⋯ (ActionMenu), a row each: the
 * row copies; at its end, the original and the public link open (in the
 * Mini App, in the device's browser), and the link alone is shared: in the
 * Mini App through Telegram, in a browser through the system's share sheet
 * where it has one. Telegram's own share, in the Mini App's menu, sends the
 * bot's profile link and cannot be changed. Prepared messages
 * (`shareMessage`) are not used, as each needs the server to make one
 * through the Bot API.
 */
const props = defineProps<{
  collection: Collection
  /** The menu is open: what the links need is read then. */
  open: boolean
  /** ActionMenu's attributes of an item. */
  item: Record<string, unknown>
  /**
   * The menu of the collection's own page, whose card links to the
   * original already: its row copies and shares, and does not open.
   */
  detail?: boolean
}>()
const emit = defineEmits<{ chose: [] }>()

const tg = host()?.initData ? host() : undefined
// Telegram's in-app browser: this site's link is the Mini App's there too,
// which Telegram opens at once, where a page's address would stay in the
// in-app browser, signed out.
const inAppBrowser = !tg && !!telegramBrowser()
/**
 * How a link is shared: Telegram's own in the Mini App (not behind a public
 * link, nor in a client too old for it), else the system's share sheet.
 */
const shares = computed(() =>
  tg
    ? !shareSlug.value && !!tg.shareURL
    : // eslint-disable-next-line baseline-js/use-baseline -- feature-checked: without a share sheet there is no button.
      typeof navigator.share === 'function',
)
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
    if (inAppBrowser && bot.value === undefined)
      void miniAppBot().then((name) => (bot.value = name))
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
    detail: props.detail,
    slug: slug.value,
    bot: shareSlug.value
      ? false
      : tg
        ? bot.value
        : // Without a running bot, a browser's link as anywhere else.
          inAppBrowser && bot.value !== null
          ? bot.value
          : false,
    telegram: shareSlug.value ? undefined : telegram.value,
  }),
)
const copyLink = useCopyLink()
// Read before `chose`, which may let go of the row the menu is for.
function copy({ url, name }: LinkChoice) {
  emit('chose')
  void copyLink(url!, name)
}
async function share({ url }: LinkChoice) {
  emit('chose')
  try {
    if (tg) tg.shareURL!(url!)
    // eslint-disable-next-line baseline-js/use-baseline -- only offered where `shares` found it.
    else await navigator.share({ url: url! })
  } catch (error) {
    // Closing the system's share sheet is no failure.
    if (error instanceof DOMException && error.name === 'AbortError') return
    toastFailure(error)
  }
}
function opened(event: MouseEvent, url: string) {
  openOutside(event, url)
  emit('chose')
}

/** Left and right move between a row's copy, open and share. */
function sideways(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const buttons = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled)',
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
    :data-ends="Number(!!choice.open) + Number(shares)"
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
    <div
      v-if="choice.open || shares"
      class="flex right-2 top-1/2 absolute -translate-y-1/2"
    >
      <template v-if="choice.open">
        <a
          v-if="choice.url"
          class="icon-button size-9 focus-visible:outline-offset--2"
          v-bind="item"
          :href="choice.url"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="choice.open"
          :title="choice.open"
          @click="opened($event, choice.url)"
        >
          <span class="i-lucide-arrow-up-right size-4.5" aria-hidden="true" />
        </a>
        <button
          v-else
          type="button"
          class="icon-button size-9 disabled:opacity-40"
          v-bind="item"
          disabled
          :aria-label="choice.open"
          :title="choice.open"
        >
          <span class="i-lucide-arrow-up-right size-4.5" aria-hidden="true" />
        </button>
      </template>
      <button
        v-if="shares"
        type="button"
        class="icon-button size-9 focus-visible:outline-offset--2 disabled:opacity-40"
        v-bind="item"
        :disabled="!choice.url"
        :aria-label="`分享${choice.name}${tg ? '到Telegram' : ''}`"
        :title="`分享${choice.name}${tg ? '到Telegram' : ''}`"
        @click="share(choice)"
      >
        <span class="i-lucide-share size-4.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
