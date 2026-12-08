<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { useRoute } from 'vue-router'
import { call, client } from '../api'
import { PROFILE_PATH, useInstall } from '../composables/useInstall'
import { toastFailure } from '../composables/useToast'
import { hapticsAvailable, hapticsEnabled } from '../haptics'
import { host } from '../host'
import { hasSidebar, isRail } from '../layout'
import { showSensitive } from '../sensitive'
import { buildFacts, REPOSITORY } from '../settings'
import {
  ADMIN_GROUP,
  GENERAL_GROUP,
  searchSettings,
  shownSections,
  splitMatch,
} from '../settings-sections'
import { darkTheme } from '../theme'
import { can, currentUser } from '../user'
import AdminView from './AdminView.vue'
import ApiTokens from './ApiTokens.vue'
import LoginMethods from './LoginMethods.vue'
import NicknameSheet from './NicknameSheet.vue'
import SessionList from './SessionList.vue'
import ShareList from './ShareList.vue'
import TextSizeSlider from './TextSizeSlider.vue'
import AppLink from './ui/AppLink.vue'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'
import TimeText from './ui/TimeText.vue'
import UsersView from './UsersView.vue'

// Settings, laid out like X's: the list of sections, then the chosen section (its
// line and its entries), then an entry, at most two levels. From 1000px
// (layout.ts) the list stays on the left and what is chosen shows on its
// right, the first section when none is; narrower, each is a page of its
// own, which Back leaves.
const emit = defineEmits<{
  /** Everything saved was deleted (存储用量, development only). */
  cleared: []
}>()
const route = useRoute()
const split = hasSidebar
/** From 700px the rail has the theme's button; on a phone it is here. */
const rail = isRail
const themeShown = computed(() => !rail.value && !!darkTheme.value)
const dark = computed(() => !!darkTheme.value?.value)
function setDark(event: Event) {
  const theme = darkTheme.value
  if (theme) theme.value = (event.target as HTMLInputElement).checked
}
function setSensitive(event: Event) {
  showSensitive.value = (event.target as HTMLInputElement).checked
}
/** Haptics in Appearance only on a device that has a motor. */
const haptics = hapticsAvailable()
/** This user's sections: anyone else has none of the admin's (user.ts). */
const sections = shownSections(can.admin, haptics)
const section = computed(() => {
  const value = String(
    route.params.section || (split.value ? sections[0]!.value : ''),
  )
  return sections.find((s) => s.value === value)
})
const entry = computed(() =>
  section.value?.entries?.find(
    (e) => e.value === String(route.params.entry || ''),
  ),
)
/** What the narrow layout shows: one level at a time. */
const level = computed(() =>
  entry.value ? 'entry' : section.value ? 'section' : 'list',
)
const query = shallowRef('')
const found = computed(() => searchSettings(query.value, sections))
/**
 * The sections found, in their groups: everyone's under 「通用」, then the
 * admin's under 「管理」; a group with none found is left out. Without the
 * admin's group the list is one group, and has no heading.
 */
const groups = computed(() =>
  [
    {
      heading: can.admin ? GENERAL_GROUP : '',
      sections: found.value.sections.filter((s) => !s.admin),
    },
    {
      heading: ADMIN_GROUP,
      sections: found.value.sections.filter((s) => s.admin),
    },
  ].filter((group) => group.sections.length),
)
const sectionLink = (value: string) => ({
  name: 'settings-section',
  params: { section: value },
})
const entryLink = (sectionValue: string, value: string) => ({
  name: 'settings-entry',
  params: { section: sectionValue, entry: value },
})
const about = buildFacts(__BUILD_VERSION__, __BUILD_TIME__)
// Inside Telegram the Mini App signs in again on every open; only a browser
// session is worth ending by hand.
const browser = !host()?.initData
const busy = shallowRef(false)
const naming = shallowRef(false)
// Add to Home Screen under Dark Mode on a phone (the rail has it from 700px):
// Chrome's install prompt, or iOS Safari's home screen profile.
const { way: installWay, install } = useInstall()
const installShown = computed(() => !rail.value && !!installWay.value)
async function logout() {
  busy.value = true
  try {
    await call(client.session.$delete())
    location.reload()
  } catch (e) {
    toastFailure(e)
    busy.value = false
  }
}

// `row` and `row-label` stay for the e2e specs, `fact` (a section's
// ListRow) for the tests, which select them; they carry no style of their own.
/** A row of the list of sections, shaded under the pointer and by touch. */
const ROW =
  'row relative flex min-h-13 items-center gap-3.5 py-2.5 pl-heading pr-inset text-left text-15 pressable focus-visible:outline-offset--2'
/** A row in the text colour: every one but Log Out, in red. */
const TEXT_ROW = `${ROW} text-text`
/** The switches and the rows below them, joined as iOS's settings. */
const ROW_BELOW =
  'mt-2 shadow-[inset_0_1px_0_var(--separator)] [.switch-row+&]:mt-0'
const HINT = 'text-13 leading-[1.4] text-subtle'
/** A group's heading in the list (「管理」), as a grouped section's title. */
const GROUP_HEADING =
  'group-heading m-0 px-heading pb-2 pt-5 text-15 font-semibold text-subtle'
/** The chosen section: shaded, with a bar at its right edge, as X's. */
const ON =
  'bg-fill after:(content-empty absolute inset-y-0 right-0 w-0.5 bg-link)'
const MARK =
  'rounded-0.75 bg-[color-mix(in_srgb,var(--link)_30%,transparent)] text-inherit'
const CHEVRON = 'flex-none text-20 leading-none text-subtle'
const SWITCH =
  'relative m-0 h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill transition-colors duration-160 after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_0.0625rem_0.1875rem_rgba(0,0,0,0.25)] transition-transform duration-160) checked:(bg-[#34c759] after:translate-x-4.5) focus-visible:outline-offset-2 motion-reduce:(transition-none after:transition-none)'
const COLUMN_HEAD =
  'sticky top-[var(--app-inset-top)] z-5 min-h-[3.3125rem] flex items-center gap-3 bg-page/85 px-inset py-1 frosted-[0.75rem]'
const HEADING = 'm-0 truncate text-19 font-bold'
const ENTRY_ICONS = {
  devices: 'i-lucide-monitor-smartphone',
}
</script>

<template>
  <div
    :class="
      split
        ? 'grid grid-cols-[minmax(17.5rem,22.5rem)_minmax(0,1fr)] min-h-[calc(100dvh-var(--app-inset-top))]'
        : ''
    "
  >
    <!-- The list of sections. -->
    <section
      v-if="split || level === 'list'"
      :class="
        split
          ? 'sticky top-[var(--app-inset-top)] max-h-[calc(100dvh-var(--app-inset-top))] self-start overflow-y-auto overflow-x-hidden pb-[var(--app-inset-bottom)] [scrollbar-width:none]'
          : ''
      "
      aria-label="设置"
    >
      <header v-if="split" :class="COLUMN_HEAD">
        <h1 :class="HEADING">设置</h1>
      </header>
      <form
        class="text-subtle mx-gutter mb-3 mt-1 flex items-center relative"
        role="search"
        @submit.prevent
      >
        <span
          class="i-lucide-search size-4.5 pointer-events-none left-3.5 absolute"
          aria-hidden="true"
        />
        <input
          v-model="query"
          class="text-text pl-10 pr-3.5 border border-transparent rounded-full bg-fill h-10 w-full text-15 placeholder:text-subtle focus:(outline-none border-link bg-page)"
          type="search"
          placeholder="搜索设置"
          aria-label="搜索设置"
          enterkeyhint="search"
        />
      </form>
      <nav class="rows mb-5.5 flex flex-col" aria-label="设置的分区">
        <template v-for="group in groups" :key="group.heading">
          <h2 v-if="group.heading" :class="GROUP_HEADING">
            {{ group.heading }}
          </h2>
          <AppLink
            v-for="item in group.sections"
            :key="item.value"
            :class="[TEXT_ROW, split && section?.value === item.value && ON]"
            :to="sectionLink(item.value)"
            :aria-current="
              split && section?.value === item.value ? 'page' : undefined
            "
          >
            <span class="flex-1 gap-0.5 grid min-w-0">
              <span class="row-label wrap-anywhere"
                ><template
                  v-for="(part, i) in splitMatch(item.label, query)"
                  :key="i"
                  ><mark v-if="part.hit" :class="MARK">{{ part.text }}</mark
                  ><template v-else>{{ part.text }}</template></template
                ></span
              >
              <small v-if="query && item.hint" :class="HINT">{{
                item.hint
              }}</small>
            </span>
            <span :class="CHEVRON" aria-hidden="true">›</span>
          </AppLink>
        </template>
        <AppLink
          v-for="{ section: owner, entry: item } in found.entries"
          :key="`${owner.value}/${item.value}`"
          :class="[
            TEXT_ROW,
            split &&
              section?.value === owner.value &&
              entry?.value === item.value &&
              ON,
          ]"
          :to="entryLink(owner.value, item.value)"
        >
          <span class="flex-1 gap-0.5 grid min-w-0">
            <span class="row-label wrap-anywhere"
              ><template
                v-for="(part, i) in splitMatch(item.label, query)"
                :key="i"
                ><mark v-if="part.hit" :class="MARK">{{ part.text }}</mark
                ><template v-else>{{ part.text }}</template></template
              ></span
            >
            <small :class="HINT"
              >{{ owner.label
              }}<template v-if="item.hint"> · {{ item.hint }}</template></small
            >
          </span>
          <span :class="CHEVRON" aria-hidden="true">›</span>
        </AppLink>
        <p
          v-if="query && !found.sections.length && !found.entries.length"
          class="text-subtle m-0 px-heading py-3 text-15"
        >
          没有找到「{{ query.trim() }}」
        </p>
        <label
          v-if="themeShown && !query"
          class="switch-row cursor-pointer"
          :class="[TEXT_ROW, ROW_BELOW]"
        >
          <span class="flex-1 gap-0.5 grid min-w-0"
            ><span class="row-label wrap-anywhere">深色模式</span></span
          >
          <input
            type="checkbox"
            role="switch"
            :class="SWITCH"
            :checked="dark"
            @change="setDark"
          />
        </label>
        <label
          v-if="!query"
          class="switch-row cursor-pointer"
          :class="[TEXT_ROW, ROW_BELOW]"
        >
          <span class="flex-1 gap-0.5 grid min-w-0"
            ><span class="row-label wrap-anywhere">显示敏感内容</span></span
          >
          <input
            type="checkbox"
            role="switch"
            :class="SWITCH"
            :checked="showSensitive"
            @change="setSensitive"
          />
        </label>
        <button
          v-if="installShown && installWay === 'prompt' && !query"
          type="button"
          class="install-row"
          :class="[TEXT_ROW, ROW_BELOW]"
          @click="install"
        >
          <span class="flex-1 gap-0.5 grid min-w-0"
            ><span class="row-label wrap-anywhere">添加到桌面</span></span
          >
        </button>
        <a
          v-else-if="installShown && installWay === 'profile' && !query"
          class="install-row"
          :class="[TEXT_ROW, ROW_BELOW]"
          :href="PROFILE_PATH"
        >
          <span class="flex-1 gap-0.5 grid min-w-0"
            ><span class="row-label wrap-anywhere">添加到桌面</span></span
          >
        </a>
        <button
          v-if="browser && !query"
          type="button"
          class="logout text-destructive [.install-row+&]:mt-0"
          :class="[ROW, ROW_BELOW]"
          :disabled="busy"
          @click="logout"
        >
          <span class="flex-1 gap-0.5 grid min-w-0"
            ><span class="row-label wrap-anywhere">退出登录</span></span
          >
        </button>
      </nav>
    </section>

    <!-- The chosen section, or one of its entries. With the list beside it,
         a line between the two runs the whole height, over both columns'
         sticky headings, which would otherwise cover its top. -->
    <section
      v-if="section && (split || level !== 'list')"
      class="pane"
      :class="
        split &&
        'relative min-w-0 pb-[calc(2rem+var(--app-inset-bottom))] before:(content-empty absolute inset-y-0 left-0 z-10 w-px bg-separator)'
      "
      :aria-label="entry?.label ?? section.label"
    >
      <header v-if="split" :class="COLUMN_HEAD">
        <AppLink
          v-if="entry"
          class="text-text rounded-full pressable grid size-9 place-items-center -ml-2"
          :to="sectionLink(section.value)"
          :aria-label="`返回${section.label}`"
          :title="section.label"
        >
          <span class="i-lucide-arrow-left size-5" aria-hidden="true" />
        </AppLink>
        <h2 :class="HEADING">{{ entry?.label ?? section.label }}</h2>
      </header>
      <p
        v-if="entry ? entry.hint : section.hint"
        class="pane-hint text-subtle leading-[1.5] mb-4 mt-0 px-heading text-14"
      >
        {{ entry ? entry.hint : section.hint }}
      </p>
      <template v-if="entry">
        <SessionList v-if="entry.value === 'sessions'" />
      </template>
      <template v-else>
        <nav
          v-if="section.entries"
          class="rows mb-5.5 flex flex-col -mt-1"
          :aria-label="section.label"
        >
          <AppLink
            v-for="item in section.entries"
            :key="item.value"
            :class="TEXT_ROW"
            :to="entryLink(section.value, item.value)"
          >
            <span
              class="text-text flex-none size-5.5"
              :class="ENTRY_ICONS[item.icon]"
              aria-hidden="true"
            />
            <span class="flex-1 gap-0.5 grid min-w-0">
              <span class="row-label wrap-anywhere">{{ item.label }}</span>
              <small v-if="item.hint" :class="HINT">{{ item.hint }}</small>
            </span>
            <span :class="CHEVRON" aria-hidden="true">›</span>
          </AppLink>
        </nav>
        <ListSection v-if="section.value === 'account'">
          <ListRow class="fact" label="昵称" @select="naming = true">
            <template #trailing
              ><span class="text-subtle shrink-0 text-15">{{
                currentUser().name
              }}</span
              ><span :class="CHEVRON" aria-hidden="true">›</span></template
            >
          </ListRow>
        </ListSection>
        <LoginMethods v-else-if="section.value === 'login'" />
        <ApiTokens v-else-if="section.value === 'tokens'" bare />
        <ShareList v-else-if="section.value === 'shares'" />
        <UsersView v-else-if="section.value === 'users'" />
        <AdminView
          v-else-if="section.admin"
          :page="section.value"
          @cleared="emit('cleared')"
        />
        <template v-else-if="section.value === 'interface'">
          <ListSection title="字号">
            <TextSizeSlider />
          </ListSection>
          <ListSection v-if="haptics">
            <ListRow as="label" class="fact cursor-pointer" label="触感反馈">
              <template #trailing>
                <input
                  v-model="hapticsEnabled"
                  type="checkbox"
                  role="switch"
                  :class="SWITCH"
                />
              </template>
            </ListRow>
          </ListSection>
        </template>
        <ListSection v-else-if="section.value === 'about'">
          <ListRow class="fact" :href="about.url">
            <!-- The page is another site's, the version in the link colour;
                 what the row is stays in the text colour. -->
            <span class="text-text">版本</span>
            <template #trailing
              ><span class="text-link shrink-0 text-15"
                ><code
                  class="font-[ui-monospace,SFMono-Regular,Menlo,monospace] text-14"
                  >{{ about.version }}</code
                >
                ↗</span
              ></template
            >
          </ListRow>
          <ListRow v-if="about.builtAt" as="div" class="fact" label="构建时间">
            <template #trailing
              ><span class="text-subtle shrink-0 text-15"
                ><TimeText :at="about.builtAt" form="long" /></span
            ></template>
          </ListRow>
          <ListRow class="fact" :href="REPOSITORY">
            <span class="text-text">源代码</span>
            <template #trailing
              ><span class="text-link shrink-0 text-15"
                >github.com/sxzz/midden ↗</span
              ></template
            >
          </ListRow>
        </ListSection>
      </template>
    </section>
    <NicknameSheet :open="naming" @done="naming = false" />
  </div>
</template>
