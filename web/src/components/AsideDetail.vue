<script setup vapor lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { call, client, type CaptureRecord, type Entity } from '../api'
import { recordCounts, recordProgress } from '../captures'
import { present, storageSize } from '../presentation'
import { accountKey, relationQuery, type Rel } from '../relation-filter'
import {
  authoredBy,
  authorIdentity,
  authorLabel,
  isPostEntity,
  isProfileEntity,
} from '../relations'
import { collectionRoute, shareSlug } from '../share'
import { initiatorName } from '../user'
import AppLink from './ui/AppLink.vue'
import TightText from './ui/TightText.vue'
import TimeText from './ui/TimeText.vue'
import type { DetailAside } from '../aside'
// The sidebar beside a collection's page: what the page loaded, as a
// summary with links, and for the owner the update (the page's own sheets
// open from here). A profile's relations, a post's author and the posts
// and accounts it links to, the captures, then its history.
const props = defineProps<{ detail: DetailAside }>()
const collection = computed(() => props.detail.collection)
const root = computed(() =>
  collection.value?.graph?.entities.find(
    (entity) => entity.key === collection.value?.graph?.root,
  ),
)
const profile = computed(() => isProfileEntity(root.value))
const followRows = [
  { rel: 'following', label: '关注' },
  { rel: 'followers', label: '粉丝' },
  { rel: 'mutual', label: '互关' },
] as const
// Behind a public link the counts stay plain numbers and the owner's update
// records stay out, as on the page itself.
const shared = computed(() => !!shareSlug.value)
const actions = computed(() =>
  shared.value ? undefined : props.detail.actions,
)
const relationLink = (rel: Rel) => {
  const entity = root.value
  return !shared.value && entity && isProfileEntity(entity)
    ? { name: 'collections', query: relationQuery(accountKey(entity), rel) }
    : undefined
}
const captures = computed(() => {
  const count = props.detail.points.length
  if (!count) return ''
  return props.detail.morePoints ? `${count}+次` : `${count}次`
})
/** The record's own facts, which the card leaves to the sidebar. */
const facts = computed(() =>
  collection.value ? present(collection.value).details : [],
)
const fact = (key: string) => facts.value.find((f) => f.key === key)
const storage = computed(() =>
  collection.value?.storage_bytes === undefined
    ? ''
    : storageSize(collection.value.storage_bytes),
)
const author = computed(() => {
  const graph = collection.value?.graph
  if (!graph || profile.value) return undefined
  return authorIdentity(authoredBy(graph, graph.root))
})
const asText = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : ''
/**
 * A related post or account in one line. A post reads as its author and its
 * text: its own, or, kept by reference, its saved copy's (`saved_text`);
 * without any text, what it holds (image post, video post). An account reads as
 * its name and handle.
 */
function line(entity: Entity, author?: ReturnType<typeof authorIdentity>) {
  if (isPostEntity(entity)) {
    const who = author?.name || (author?.handle ? `@${author.handle}` : '')
    const text =
      asText(entity.data.text) ||
      asText(entity.saved_text) ||
      asText(entity.saved_summary)
    if (text) return who ? `${who}：${text}` : text
    const kinds = new Set(
      entity.assets
        ?.filter((asset) => asset.state !== 'unavailable')
        .map((asset) => asset.kind),
    )
    const held = kinds.has('video')
      ? '视频动态'
      : kinds.has('image')
        ? '图片动态'
        : '没有文字的动态'
    return who ? `${who}的${held}` : held
  }
  const name = asText(entity.data.name)
  const username = asText(entity.data.username)
  return [name, username && `@${username}`].filter(Boolean).join(' ') || '账号'
}
/** The line's language: its saved collection's, unless the line is ours. */
function lineLang(entity: Entity) {
  const own = isPostEntity(entity)
    ? asText(entity.data.text)
    : asText(entity.data.name) || asText(entity.data.username)
  return own ? entity.saved_lang : undefined
}
const labels: Record<string, string> = {
  quoted: '引用',
  reposted: '转发',
}
/**
 * The saved posts this one quotes or reposts. Those quoting or reposting it
 * have a section of their own under the post, so they are not repeated here.
 */
const related = computed(() => {
  const value = collection.value
  const graph = value?.graph
  if (!value || !graph || profile.value) return []
  const out = graph.relations.flatMap((relation) => {
    if (relation.source !== graph.root || !labels[relation.type]) return []
    const entity = graph.entities.find((item) => item.key === relation.target)
    return entity?.saved_collection_id
      ? [
          {
            key: `out:${relation.type}:${entity.key}`,
            label: labels[relation.type]!,
            id: entity.saved_collection_id,
            text: line(entity, authorIdentity(authoredBy(graph, entity.key))),
            lang: lineLang(entity),
          },
        ]
      : []
  })
  return out
})

/**
 * The running update's record, read every few seconds for its progress
 * while it runs; the page itself only knows that it runs.
 */
const running = shallowRef<CaptureRecord>()
let timer: ReturnType<typeof setTimeout> | undefined
let reading = 0
async function follow() {
  clearTimeout(timer)
  const n = ++reading
  const id =
    actions.value && props.detail.updating ? props.detail.record : undefined
  if (!id) {
    running.value = undefined
    return
  }
  if (running.value?.id !== id) running.value = undefined
  try {
    const found = await call(client.captures[':id'].$get({ param: { id } }))
    if (n === reading) running.value = found
  } catch {
    // The bar waits for the next reading; the link still leads to it.
  }
  if (n === reading && !running.value?.done) timer = setTimeout(follow, 3000)
}
watch(
  () => [props.detail.record, props.detail.updating, !!actions.value],
  follow,
  { immediate: true },
)
onUnmounted(() => {
  ++reading
  clearTimeout(timer)
})
// The facts' rows and cells; `.editable` ones open a sheet as a whole.
const RELATED = 'flex gap-2.5 px-4 py-2.5 text-14 text-text leading-[1.45]'
const FACT = 'flex justify-between gap-3 py-1.25'
const EDITABLE =
  'relative -mx-2 flex justify-between gap-3 rounded-lg px-2 py-1.25 pressable has-[.edit:focus-visible]:[outline:2px_solid_var(--link)]'
const DT = 'flex-none text-subtle'
const DD = 'm-0 min-w-0 truncate text-right tabular-nums'
const EDIT =
  'edit flex max-w-full items-center gap-1 text-link after:(content-empty absolute inset-0) focus-visible:outline-none'
const progress = computed(() =>
  running.value ? recordProgress(running.value) : undefined,
)
const progressText = computed(() =>
  running.value ? recordCounts(running.value) : '',
)
</script>

<template>
  <template v-if="collection">
    <section
      v-if="profile && detail.follows"
      class="aside-box"
      aria-label="关系网"
    >
      <h2>关系网</h2>
      <div class="px-2 pb-2 pt-1 grid grid-cols-[repeat(3,1fr)]">
        <component
          :is="relationLink(row.rel) ? AppLink : 'span'"
          v-for="row in followRows"
          :key="row.rel"
          class="text-text p-2 rounded-2.5 grid justify-items-start"
          :class="relationLink(row.rel) && 'pressable'"
          :to="relationLink(row.rel)"
        >
          <strong class="tabular-nums text-17">{{
            (detail.follows?.[row.rel] ?? 0).toLocaleString('zh-CN')
          }}</strong>
          <span class="text-subtle text-13">{{ row.label }}</span>
        </component>
      </div>
      <AppLink class="aside-more" :to="collectionRoute(detail.id, 'graph')"
        >关系图谱</AppLink
      >
    </section>
    <section v-if="!profile && author" class="aside-box" aria-label="相关">
      <h2>相关</h2>
      <component
        :is="author.href ? AppLink : 'span'"
        :class="[RELATED, author.href && 'pressable']"
        :href="author.href"
      >
        <span class="text-subtle flex-none">作者</span>
        <span class="min-w-0 line-clamp-2" :lang="author.lang">{{
          authorLabel(author)
        }}</span>
      </component>
      <AppLink
        v-for="item in related"
        :key="item.key"
        :class="[RELATED, 'pressable']"
        :to="collectionRoute(item.id)"
      >
        <span class="text-subtle flex-none">{{ item.label }}</span>
        <span class="min-w-0 line-clamp-2" :lang="item.lang"
          ><TightText :text="item.text"
        /></span>
      </AppLink>
    </section>
    <section class="aside-box" aria-label="采集信息">
      <h2>采集</h2>
      <!-- The owner's update: the button, then how far the running one is. -->
      <div v-if="actions" class="px-4 pb-2 pt-1">
        <button
          type="button"
          class="text-white font-bold text-center rounded-full bg-primary-fill min-h-9 w-full text-15 not-disabled:active:bg-[color-mix(in_srgb,var(--primary-fill)_88%,#000)] not-disabled:hover:bg-[color-mix(in_srgb,var(--primary-fill)_88%,#000)]"
          :disabled="actions.disabled || detail.updating"
          @click="actions.update()"
        >
          {{ detail.updating ? '正在更新…' : '更新' }}
        </button>
        <template v-if="detail.updating">
          <progress
            class="aside-progress"
            :value="progress"
            max="1"
            aria-label="更新进度"
          />
          <p
            v-if="progressText"
            class="text-subtle mx-0 mb-0 mt-1 tabular-nums text-13"
          >
            {{ progressText }}
          </p>
        </template>
      </div>
      <AppLink
        v-if="detail.record && actions"
        class="aside-more"
        :to="{ name: 'capture', params: { id: detail.record } }"
        >{{ detail.updating ? '查看进度' : '最近一次更新' }}</AppLink
      >
      <dl class="m-0 px-4 pb-2 text-14">
        <div
          v-for="key in ['published', 'edited']"
          v-show="fact(key)"
          :key="key"
          :class="FACT"
        >
          <dt :class="DT">{{ fact(key)?.label }}</dt>
          <dd :class="DD">
            <TimeText :at="fact(key)?.datetime" form="long" />
          </dd>
        </div>
        <!-- Who brought it into the pool (Q129); a share names nobody. -->
        <div v-if="collection?.added_by !== undefined" :class="FACT">
          <dt :class="DT">添加者</dt>
          <dd :class="[DD, 'added-by']">
            {{ initiatorName(collection.added_by) }}
          </dd>
        </div>
        <div v-if="detail.savedAt" :class="FACT">
          <dt :class="DT">保存于</dt>
          <dd :class="DD"><TimeText :at="detail.savedAt" form="long" /></dd>
        </div>
        <div v-if="detail.lastCaptured" :class="FACT">
          <dt :class="DT">最后抓取</dt>
          <dd :class="DD">
            <TimeText :at="detail.lastCaptured" form="long" />
          </dd>
        </div>
        <div v-if="captures" :class="FACT">
          <dt :class="DT">采集次数</dt>
          <dd :class="DD">{{ captures }}</dd>
        </div>
        <div v-if="storage" :class="FACT">
          <dt :class="DT">占用空间</dt>
          <dd :class="DD">{{ storage }}</dd>
        </div>
        <!-- The owner edits it here; behind a share it is not shown. -->
        <div v-if="profile && actions?.editWatch" :class="EDITABLE">
          <dt :class="DT">定期更新</dt>
          <dd :class="DD">
            <button
              type="button"
              :class="EDIT"
              aria-label="编辑定期更新"
              @click="actions.editWatch()"
            >
              <span class="min-w-0 truncate"
                >{{ detail.watch?.label ?? '未开启'
                }}<template v-if="detail.watch?.hint">
                  · {{ detail.watch.hint }}</template
                ></span
              ><span class="text-subtle flex-none" aria-hidden="true">›</span>
            </button>
          </dd>
        </div>
        <div v-else-if="profile && detail.watch" :class="FACT">
          <dt :class="DT">定期更新</dt>
          <dd :class="DD">
            {{ detail.watch.label
            }}<template v-if="detail.watch.hint">
              · {{ detail.watch.hint }}</template
            >
          </dd>
        </div>
        <!-- Like scheduled updates: the whole row opens the public share sheet. -->
        <div v-if="detail.exposure && actions?.share" :class="EDITABLE">
          <dt :class="DT">公开</dt>
          <dd :class="DD">
            <button
              type="button"
              :class="EDIT"
              aria-label="编辑公开分享"
              @click="actions.share()"
            >
              <span class="min-w-0 truncate" :title="detail.exposure">{{
                detail.exposure
              }}</span><span class="text-subtle flex-none" aria-hidden="true"
                >›</span
              >
            </button>
          </dd>
        </div>
        <div v-else-if="detail.exposure && actions" :class="FACT">
          <dt :class="DT">公开</dt>
          <dd :class="DD" :title="detail.exposure">{{ detail.exposure }}</dd>
        </div>
        <div v-if="fact('lang')" :class="FACT">
          <dt :class="DT">{{ fact('lang')!.label }}</dt>
          <dd :class="DD">{{ fact('lang')!.value }}</dd>
        </div>
        <div
          v-for="key in ['uid', 'uuid']"
          v-show="fact(key)"
          :key="key"
          :class="FACT"
        >
          <dt :class="DT">{{ fact(key)?.label }}</dt>
          <dd
            :class="DD"
            class="[font-family:ui-monospace,SFMono-Regular,Menlo,monospace] text-12"
            :title="fact(key)?.value"
          >
            {{ fact(key)?.value }}
          </dd>
        </div>
      </dl>
      <!-- Behind a share the latest update stays the owner's. -->
      <AppLink
        v-if="detail.record && !actions && !shared"
        class="aside-more"
        :to="{ name: 'capture', params: { id: detail.record } }"
        >{{ detail.updating ? '更新中，查看进度' : '最近一次更新' }}</AppLink
      >
    </section>
    <!-- One entry, no heading: an account's profile, data and follows are the tabs
         of its history; a post has its stats trends. -->
    <section
      v-if="detail.history"
      class="aside-box !py-1"
      :aria-label="profile ? '历史' : '统计趋势'"
    >
      <AppLink
        class="aside-row flex gap-3"
        :to="collectionRoute(detail.id, detail.history)"
        ><span class="aside-row-name">{{ profile ? '历史' : '统计趋势' }}</span
        ><span class="aside-row-count" aria-hidden="true">›</span></AppLink
      >
    </section>
  </template>
</template>
