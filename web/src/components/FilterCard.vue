<script setup vapor lang="ts">
import { inject, shallowRef } from 'vue'
import { FILTER_CARD } from '../filter-card'
import { FILTER_MODES } from '../filter-mode'
import ConditionChips from './ConditionChips.vue'
import RelationFilter from './RelationFilter.vue'
import ChevronIcon from './ui/ChevronIcon.vue'
import FilterChips from './ui/FilterChips.vue'
import MultiSelect from './ui/MultiSelect.vue'
import OrderToggle from './ui/OrderToggle.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
// What a group of the card is made of; each class appears whole, so UnoCSS
// sees it.
const GROUP = 'grid gap-1.5 px-4 py-2'
const LABEL =
  'flex items-center justify-between text-12 font-semibold text-subtle'
const HINT = 'm-0 text-12 leading-[1.45] text-destructive'
const SELECT = 'relative flex min-w-0 flex-1'
const FIELD =
  'min-h-7.5 w-full appearance-none rounded-lg border-0 bg-fill pl-2.5 pr-6.5 text-13 text-text'
// The sort direction's toggle, a field's size beside the order's picker,
// shaded deeper than its fill under a pointer or a finger.
const TOGGLE =
  'min-h-7.5 flex-1 justify-center rounded-lg bg-fill px-2.5 text-13 text-text not-disabled:active:bg-[color-mix(in_srgb,var(--text)_8%,var(--fill))] not-disabled:hover:bg-[color-mix(in_srgb,var(--text)_8%,var(--fill))]'
const DATE = 'grid gap-0.5 text-12 text-subtle'
const DATE_INPUT =
  'min-h-7.5 min-w-0 rounded-lg border-0 bg-fill px-1.5 text-13 text-text'
// MultiSelect and Relations are rows of their own, edge to edge.
const ROW = 'filter-row text-14 [--inset:1rem]'
/**
 * The list's filters as a card in the sidebar from 1000px: labelled
 * groups of compact controls, the common ones open, the rarer ones under
 * More Filters; every change applies at once, as the column's panel does, and
 * reset clears them all (a folder's go back to what it saved). The form is
 * CollectionFilters' (see filter-card.ts), so the query box in the column
 * says the same.
 */
const {
  form,
  posts,
  shared,
  withinProfile,
  searching,
  orderNames,
  sortModel,
  orderModel,
  tags,
  tagError,
  loadTags,
  managing,
  toggleManaging,
  editTag,
  authors,
  mediaOptions,
  postTypeOptions,
  platformOptions,
  range,
  rangeOptions,
  sourceStateOptions,
  addedByOptions,
  relationSummary,
  clearable,
  clear,
  total,
  openHelp,
  mode,
  modeNote,
  modeKey,
  conditions,
  conflict,
  foldName,
} = inject(FILTER_CARD)!
const all = (options: Record<string, string>) => [
  { value: '', label: '全部' },
  ...Object.entries(options).map(([value, label]) => ({ value, label })),
]
const visibilities = all({ public: '公开', private: '私密' })
const sensitivities = all({ contains: '包含', not_contains: '不含' })
/** More Filters opens by itself when one of its filters is set. */
const moreSet = () =>
  !!(
    form.platforms.length ||
    form.visibility ||
    form.sensitive ||
    form.sourceState ||
    form.addedBy ||
    form.relOf.length
  )
const more = shallowRef(moreSet())
const setSummary = (text: string) => (relationSummary.value = text)
const setRange = (event: Event) =>
  (range.value = (event.target as HTMLSelectElement).value)
</script>

<template>
  <!-- Compact: small labels, tight groups. Not a scroller of its own: the
       sidebar stays in the window and scrolls as one (SidebarFrame), so a
       wheel over the card always moves it and reaches its foot; a card that
       scrolled inside itself would hold the wheel even with nothing to
       scroll. Its heading stays at the top while the card passes. The
       edge, fill and corners are `.aside-box`'s (SidebarFrame), the one
       place that draws a sidebar box. -->
  <section
    class="filter-card aside-box !p-0 !overflow-visible"
    aria-labelledby="filter-card-title"
  >
    <header
      class="px-4 pb-1 pt-3 rounded-t-2xl bg-card flex items-center top-0 justify-between sticky z-1"
    >
      <h2
        id="filter-card-title"
        class="leading-[1.3] font-extrabold m-0 text-19"
      >
        筛选
      </h2>
      <span class="flex gap-1 items-center"
        ><SegmentedControl
          :key="modeKey"
          v-model="mode"
          class="w-24"
          label="筛选模式"
          :options="FILTER_MODES"
        /><button
          type="button"
          class="text-link px-2.5 rounded-full min-h-7 text-14 disabled:(text-subtle opacity-100) not-disabled:pressable"
          :disabled="!clearable"
          @click="clear"
        >
          重置
        </button></span
      >
    </header>

    <p v-if="modeNote" :class="HINT" class="px-4 pb-1" role="status">
      {{ modeNote }}
    </p>
    <!-- The basic mode sums the filters up here, a chip per condition. -->
    <div
      v-if="mode === 'basic' && (conditions.length || conflict)"
      :class="GROUP"
    >
      <ConditionChips v-if="conditions.length" :conditions="conditions" />
      <p v-if="conflict" :class="HINT" role="status">{{ conflict }}</p>
    </div>

    <div :class="GROUP">
      <span :class="LABEL">排序</span>
      <div class="flex gap-1.5">
        <span :class="SELECT"
          ><select v-model="sortModel" :class="FIELD" aria-label="排序">
            <option v-if="searching" value="relevance">相关度</option>
            <option v-if="posts" value="published">发布时间</option>
            <option v-if="!shared" value="saved">添加时间</option>
            <option value="updated">更新时间</option>
            <option v-if="!shared" value="storage">存储空间</option>
            <template v-if="!posts">
              <option value="followers">粉丝数</option>
              <option value="following">关注数</option>
            </template></select
          ><ChevronIcon
            class="pointer-events-none right-2 top-1/2 absolute -translate-y-1/2" /></span
        ><OrderToggle
          v-if="form.sort !== 'relevance'"
          v-model="orderModel"
          :class="TOGGLE"
          :names="orderNames"
        />
      </div>
    </div>

    <template v-if="posts">
      <div :class="GROUP">
        <span :class="LABEL" aria-hidden="true">动态类型</span>
        <!-- A post is one type only, so not one is the others. -->
        <FilterChips
          v-model:include="form.postTypes"
          label="动态类型"
          exhaustive
          :options="postTypeOptions"
        />
      </div>
      <div :class="GROUP">
        <span :class="LABEL" aria-hidden="true">内容</span>
        <FilterChips
          v-model:include="form.media"
          v-model:exclude="form.notMedia"
          label="内容"
          :options="mediaOptions"
        />
      </div>
      <div v-if="!withinProfile" :class="ROW">
        <MultiSelect
          v-model="form.authors"
          label="作者"
          remote
          :options="authors.options.value"
          :names="authors.names.value"
          :loading="authors.loading.value"
          :more="authors.more.value"
          @open="authors.open"
          @search="authors.search"
          @more="authors.load(true)"
        />
        <p v-if="authors.error.value" :class="HINT" role="alert">
          {{ authors.error.value }}
          <button
            type="button"
            class="text-link font-semibold ml-1.5 text-12"
            @click="authors.load()"
          >
            重试
          </button>
        </p>
      </div>
    </template>

    <div v-if="!shared && (tags.length || tagError)" :class="GROUP">
      <span :class="LABEL"
        >标签<button
          v-if="tags.length"
          type="button"
          class="text-link font-semibold text-12"
          :aria-pressed="managing"
          @click="toggleManaging"
        >
          {{ managing ? '完成' : '编辑' }}
        </button></span
      >
      <div
        v-if="managing"
        class="flex flex-wrap gap-1.5"
        role="group"
        aria-label="编辑标签"
      >
        <button
          v-for="tag in tags"
          :key="tag.id"
          type="button"
          class="text-text px-3 rounded-full bg-fill min-h-7 text-13"
          :aria-label="`编辑标签「${tag.name}」`"
          @click="editTag(tag)"
        >
          {{ tag.name }}
        </button>
      </div>
      <template v-else-if="tags.length">
        <FilterChips
          v-model:include="form.tag"
          v-model:exclude="form.notTag"
          label="标签筛选"
          :options="tags"
          :fold="foldName('tags')"
        />
        <SegmentedControl
          v-if="form.tag.length > 1"
          v-model="form.tagMode"
          class="max-w-40"
          label="标签匹配方式"
          :options="[
            { value: '', label: '任一' },
            { value: 'all', label: '全部' },
          ]"
        />
      </template>
      <p v-if="tagError" :class="HINT" role="alert">
        {{ tagError }}
        <button
          type="button"
          class="text-link font-semibold ml-1.5 text-12"
          @click="loadTags"
        >
          重试
        </button>
      </p>
    </div>

    <div v-if="!shared" :class="GROUP">
      <span :class="LABEL">收藏日期</span>
      <span :class="SELECT"
        ><select
          :class="FIELD"
          :value="range"
          aria-label="收藏日期"
          @change="setRange"
        >
          <option value="">全部</option>
          <option
            v-for="option in rangeOptions"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
          <option value="custom">自定义</option></select
        ><ChevronIcon
          class="pointer-events-none right-2 top-1/2 absolute -translate-y-1/2"
      /></span>
      <div
        v-if="range === 'custom'"
        class="gap-1.5 grid grid-cols-2"
        role="group"
        aria-label="自定义收藏日期"
      >
        <label :class="DATE"
          >从<input
            v-model="form.from"
            type="date"
            :class="DATE_INPUT"
            aria-label="收藏开始日期"
        /></label>
        <label :class="DATE"
          >到<input
            v-model="form.to"
            type="date"
            :class="DATE_INPUT"
            :min="form.from"
            aria-label="收藏结束日期"
        /></label>
      </div>
    </div>

    <details
      class="mt-1 border-t border-separator"
      :open="more"
      @toggle="more = ($event.target as HTMLDetailsElement).open"
    >
      <summary
        class="text-text font-semibold px-4 list-none pressable flex min-h-10 cursor-pointer items-center justify-between text-14 focus-visible:outline-offset--2 [&::-webkit-details-marker]:hidden"
      >
        更多条件<ChevronIcon :open="more" />
      </summary>
      <div v-if="!withinProfile" :class="GROUP">
        <span :class="LABEL" aria-hidden="true">平台</span>
        <FilterChips
          v-model:include="form.platforms"
          label="平台"
          exhaustive
          :options="platformOptions"
        />
      </div>
      <div :class="GROUP">
        <span :class="LABEL" aria-hidden="true">{{
          posts ? '作者可见性' : '可见性'
        }}</span>
        <SegmentedControl
          v-model="form.visibility"
          :label="posts ? '作者可见性' : '可见性'"
          :options="visibilities"
        />
      </div>
      <div v-if="posts" :class="GROUP">
        <span :class="LABEL" aria-hidden="true">敏感内容</span>
        <SegmentedControl
          v-model="form.sensitive"
          label="敏感内容"
          :options="sensitivities"
        />
      </div>
      <!-- A picker as the date's, as in the column's panel. -->
      <div :class="GROUP">
        <span :class="LABEL" aria-hidden="true">原站状态</span>
        <span :class="SELECT"
          ><select
            v-model="form.sourceState"
            :class="FIELD"
            aria-label="原站状态"
          >
            <option
              v-for="option in sourceStateOptions"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option></select
          ><ChevronIcon
            class="pointer-events-none right-2 top-1/2 absolute -translate-y-1/2"
        /></span>
      </div>
      <!-- What one brought into the pool (Q129): only oneself. -->
      <div v-if="!shared" :class="GROUP">
        <span :class="LABEL" aria-hidden="true">添加者</span>
        <SegmentedControl
          v-model="form.addedBy"
          label="添加者"
          :options="addedByOptions"
        />
      </div>
      <div v-if="!shared" :class="ROW">
        <RelationFilter
          v-model:rel-of="form.relOf"
          v-model:rel="form.rel"
          v-model:rel-min="form.relMin"
          :fold="foldName('relations')"
          @summary="setSummary"
        />
      </div>
    </details>

    <footer
      class="text-subtle px-4 pb-3 pt-2.5 border-t border-separator flex gap-2 items-center justify-between tabular-nums text-13"
    >
      <span class="total">{{ total }}</span>
      <button
        v-if="!shared && mode === 'advanced'"
        type="button"
        class="text-link text-13"
        @click="openHelp"
      >
        查询语法
      </button>
    </footer>
  </section>
</template>

<style scoped>
/* MultiSelect's and RelationFilter's own summaries: content of other
   components, which a utility on this side cannot outrank. */
.filter-row :deep(summary) {
  min-height: 2.25rem;
  font-size: 0.8125rem;
}
/* Its name reads as the other groups' labels. */
.filter-row :deep(summary > span:first-child) {
  color: var(--subtle);
  font-size: 0.75rem;
  font-weight: 600;
}
</style>
