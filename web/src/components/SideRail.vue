<script setup vapor lang="ts">
import { computed } from 'vue'
import { PROFILE_PATH, useInstall } from '../composables/useInstall'
import { useTabLinks } from '../composables/useTabLinks'
import { shownTabs } from '../tabbar'
import { darkTheme, toggleTheme } from '../theme'
import { currentUser } from '../user'
import RailUser from './RailUser.vue'
import AppLink from './ui/AppLink.vue'
import TabIcon from './ui/TabIcon.vue'
// The desktop rail, in the bottom bar's place from `rail` (layout.ts): the
// tabs, and who is signed in. Icons only until `xl`, labels beside them
// from there. Its width is style.css's --rail-width.
const { active, links, tap } = useTabLinks()
/** Light or dark, named by what it switches to; none inside Telegram. */
const theme = computed(() => {
  const dark = darkTheme.value
  if (!dark) return undefined
  return dark.value
    ? { dark: true, label: '切换到浅色模式' }
    : { dark: false, label: '切换到深色模式' }
})
// Add to Home Screen beside it: Chrome's install prompt, or iOS Safari's profile.
const { way: installWay, install } = useInstall()
// Shared by the logo and the tabs, and by the small buttons at the foot.
const LINK =
  'flex items-center gap-4.5 rounded-full p-3 text-text transition-colors duration-120 pressable focus-visible:outline-offset--2 motion-reduce:transition-none xl:(self-start pr-6)'
const TOOL =
  'icon-button size-9 flex-none transition-colors duration-120 active:text-text hover:text-text focus-visible:outline-offset--2 motion-reduce:transition-none'
</script>

<template>
  <!-- Sticky itself: it is the row's item, which the whole page's height
       can carry; a sticky element inside it could only move within the
       rail's own height. Above the column's sticky header, for the account
       menu to open over it. -->
  <header
    class="rail flex-none w-[var(--rail-width)] self-start top-[var(--app-inset-top)] sticky z-20"
  >
    <div
      class="px-3 pb-[max(0.75rem,var(--app-inset-bottom))] pt-1 flex flex-col h-[calc(100dvh-var(--app-inset-top))] min-h-120 items-center xl:items-stretch"
    >
      <AppLink
        class="mb-1 mt-0.5"
        :class="LINK"
        :to="links.explore"
        data-tab="explore"
        aria-label="Midden"
        title="Midden"
        @click.capture="tap"
      >
        <span class="i-midden-logo size-7" aria-hidden="true" />
        <span class="tracking-[0.01em] font-bold hidden text-20 xl:inline"
          >Midden</span
        >
      </AppLink>
      <nav
        class="flex flex-col gap-1 items-center xl:items-start"
        aria-label="主导航"
        @click.capture="tap"
      >
        <AppLink
          v-for="tab in shownTabs()"
          :key="tab.value"
          class="leading-6 text-19 aria-[current=page]:font-bold"
          :class="LINK"
          :to="links[tab.value]"
          :data-tab="tab.value"
          :aria-current="active === tab.value ? 'page' : undefined"
          :aria-label="tab.label"
          :title="tab.label"
        >
          <TabIcon
            :name="tab.value"
            :active="active === tab.value"
            class="size-6.5"
          />
          <span class="hidden xl:inline">{{ tab.label }}</span>
        </AppLink>
      </nav>
      <!-- Who is signed in, at the rail's foot, with the theme and Add to
           Home Screen as small icon buttons side by side on their own line
           above the avatar, at every rail width, so the account row keeps
           its whole width for the name. In the narrow rail the pair is
           wider than its padding leaves and, centred, reaches into it. -->
      <div
        class="mt-auto flex flex-col gap-1 items-center xl:(items-stretch self-stretch)"
      >
        <!-- With labels, the first button centred on the avatar's column:
             RailUser's padding plus half its avatar, less half a button. -->
        <div
          v-if="theme || installWay"
          class="flex flex-none gap-1 xl:(ml-3 self-start)"
        >
          <button
            v-if="theme"
            type="button"
            :class="TOOL"
            :aria-label="theme.label"
            :title="theme.label"
            @click="toggleTheme"
          >
            <span
              :class="theme.dark ? 'i-lucide-sun' : 'i-lucide-moon'"
              class="size-5"
              aria-hidden="true"
            />
          </button>
          <button
            v-if="installWay === 'prompt'"
            type="button"
            :class="TOOL"
            aria-label="添加到桌面"
            title="添加到桌面"
            @click="install"
          >
            <span class="i-lucide-square-plus size-5" aria-hidden="true" />
          </button>
          <a
            v-else-if="installWay === 'profile'"
            :class="TOOL"
            :href="PROFILE_PATH"
            aria-label="添加到桌面"
            title="添加到桌面"
          >
            <span class="i-lucide-square-plus size-5" aria-hidden="true" />
          </a>
        </div>
        <RailUser :user="currentUser()" class="xl:min-w-0" />
      </div>
    </div>
  </header>
</template>
