<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { assetURL, type Asset, type Collection } from '../api'
import { useSensitiveMedia } from '../composables/useSensitiveMedia'
import { layoutMedia, ratioOf, track, type LayoutItem } from '../media-layout'
import { isShown, isViewable, keptSource, mediaKind } from '../platform-media'
import {
  isRemoved,
  isRestoring,
  mediaNotice,
  removedLabel,
} from '../presentation'
import { useViewerReopen } from '../viewer-restore'
import MediaPreview from './MediaPreview.vue'
import MediaViewer from './MediaViewer.vue'
import EyeIcon from './ui/EyeIcon.vue'
import LoadingImage from './ui/LoadingImage.vue'
const props = defineProps<{
  assets: Asset[]
  showSensitive?: boolean
  collection?: Collection
}>()
const selected = shallowRef<Asset>()
function view(asset: Asset) {
  selected.value = asset
}
const { covered, hidden, reveal, revealAll } = useSensitiveMedia(
  () => props.assets,
  () => props.showSensitive,
)
const isMedia = (asset: Asset) => !!mediaKind(asset)
// Removed media, and media a restore downloads again, is not saved here: it
// shows by its kept thumbnail (or the platform's) with a small badge, and
// opens in the viewer, where restore and view on original site are.
const notSaved = (asset: Asset) => isRemoved(asset) || isRestoring(asset)
const notSavedLabel = (asset: Asset) =>
  isRestoring(asset) ? '下载中' : removedLabel(asset)
// Shapes read from the media once it loads, for what the server has no size.
const measured = shallowRef<Record<string, number>>({})
function measure(event: Event) {
  const target = event.target
  const id =
    target instanceof Element
      ? target.closest<HTMLElement>('[data-asset]')?.dataset.asset
      : undefined
  const ratio =
    target instanceof HTMLImageElement
      ? ratioOf({ width: target.naturalWidth, height: target.naturalHeight })
      : undefined
  if (id && ratio && measured.value[id] !== ratio)
    measured.value = { ...measured.value, [id]: ratio }
}
interface Slot extends LayoutItem {
  asset: Asset
}
// The box is reserved from the stored size, so nothing moves as media loads.
const rows = computed(() =>
  layoutMedia(
    props.assets.map((asset): Slot => ({
      asset,
      box: notSaved(asset) || (isShown(asset) && isMedia(asset)),
      ratio: ratioOf(asset) ?? measured.value[asset.id],
    })),
  ),
)
// The group is as wide as its widest row, so the veil over it covers the
// media and not the empty width beside a narrowed box.
const groupRatio = computed(() =>
  Math.max(0, ...rows.value.map((row) => row.ratio ?? 0)),
)
// Opening the viewer is itself the decision to look, so it carries the whole
// group: paging from an uncovered image must not dead-end on a missing one.
const previews = computed(() => props.assets.filter(isViewable))
watch(
  () => props.showSensitive,
  (show) => {
    if (!show && selected.value?.sensitive) selected.value = undefined
  },
)
useViewerReopen(
  () => previews.value,
  (id) => (selected.value = previews.value.find((asset) => asset.id === id)),
)
</script>

<template>
  <div
    v-if="assets.length"
    class="media-group"
    :class="{ sized: groupRatio }"
    :style="groupRatio ? { '--group-ratio': groupRatio } : undefined"
  >
    <!-- While one veil covers the group, nothing beneath it may be tabbed to. -->
    <div
      class="media"
      :class="{ many: assets.length > 4 }"
      :inert="covered || undefined"
      @load.capture="measure"
    >
      <div
        v-for="row in rows"
        :key="row.cells[0]!.item.asset.id"
        class="row"
        :class="{ boxed: row.ratio }"
        :style="
          row.ratio
            ? {
                '--row-ratio': row.ratio,
                gridTemplateColumns: row.cells
                  .map((cell) => track(cell.flex))
                  .join(' '),
              }
            : undefined
        "
      >
        <figure
          v-for="{ item, flex } in row.cells"
          :key="item.asset.id"
          class="item"
          :class="{ boxed: row.ratio }"
          :style="row.ratio ? { '--cell-ratio': flex } : undefined"
          :data-asset="item.asset.id"
        >
          <component
            :is="isViewable(item.asset) ? 'button' : 'div'"
            v-if="notSaved(item.asset)"
            :type="isViewable(item.asset) ? 'button' : undefined"
            class="frame"
            :class="{ sensitive: hidden(item.asset) }"
            :aria-label="
              hidden(item.asset) && !covered
                ? '敏感内容，点按显示'
                : isViewable(item.asset)
                  ? `${notSavedLabel(item.asset)}，${mediaKind(item.asset) === 'video' ? '播放视频' : '放大图片'}`
                  : notSavedLabel(item.asset)
            "
            @click="
              !isViewable(item.asset)
                ? undefined
                : hidden(item.asset)
                  ? reveal(item.asset.id)
                  : view(item.asset)
            "
          >
            <LoadingImage
              v-if="keptSource(item.asset).src"
              class="kept"
              :class="{ blurred: hidden(item.asset) }"
              :src="keptSource(item.asset).src"
              :fallback="keptSource(item.asset).fallback"
              :alt="item.asset.alt_text || ''"
            />
            <span class="not-saved" aria-hidden="true">{{
              isRestoring(item.asset) ? '下载中' : '已移除'
            }}</span>
            <span v-if="hidden(item.asset) && !covered" class="sensitive-label"
              ><EyeIcon
            /></span>
          </component>
          <!-- Still downloading, it shows from the platform where it can. -->
          <p v-else-if="!isShown(item.asset)" class="notice">
            {{ mediaNotice(item.asset) }}
          </p>
          <button
            v-else-if="isMedia(item.asset)"
            type="button"
            class="frame"
            :class="{ sensitive: hidden(item.asset) }"
            :aria-label="
              hidden(item.asset) && !covered
                ? '敏感内容，点按显示'
                : mediaKind(item.asset) === 'video'
                  ? '播放视频'
                  : '放大图片'
            "
            @click="
              hidden(item.asset) ? reveal(item.asset.id) : view(item.asset)
            "
          >
            <MediaPreview
              :asset="item.asset"
              fit="contain"
              eager
              :alt="item.asset.alt_text"
              :class="{ blurred: hidden(item.asset) }"
            />
            <span v-if="hidden(item.asset) && !covered" class="sensitive-label"
              ><EyeIcon
            /></span>
            <span
              v-else-if="
                !hidden(item.asset) && mediaKind(item.asset) === 'video'
              "
              class="play"
              aria-hidden="true"
              >▶</span
            >
          </button>
          <a v-else class="download" :href="assetURL(item.asset, false)"
            >下载文件</a
          >
        </figure>
      </div>
    </div>
    <button
      v-if="covered"
      type="button"
      class="group-veil"
      aria-label="敏感内容，点按显示"
      @click.stop="revealAll"
    >
      <EyeIcon />
    </button>
  </div>
  <MediaViewer
    v-if="selected"
    :assets="previews"
    :initial-id="selected.id"
    :collection="collection"
    :collection-id="collection?.id"
    @close="selected = undefined"
  />
</template>

<style scoped>
.media-group {
  /* A row is as tall as its media's shape makes it, and no taller than the
     tallest single box would be: a tall one is narrowed to keep its shape. */
  --media-max-height: min(480px, 70vh);
  position: relative;
  margin-top: 12px;
  max-width: 640px;
}
.media-group.sized {
  width: min(100%, calc(var(--media-max-height) * var(--group-ratio)));
}
.media {
  display: grid;
  gap: 4px;
}
/* Past four items the group scrolls instead of running down the page. */
.media.many {
  max-height: var(--media-max-height);
  overflow-y: auto;
}
.row {
  display: grid;
  gap: 4px;
}
.row.boxed {
  width: min(100%, calc(var(--media-max-height) * var(--row-ratio)));
}
/* One veil for the whole group, sized to it, so the label has room to read. */
.group-veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  width: 100%;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.35);
  color: #fff;
  font-size: 14px;
}
.group-veil:focus-visible {
  outline: 2px solid #fff;
  outline-offset: -4px;
}
.item {
  margin: 0;
  min-width: 0;
  min-height: 0;
}
/* Each cell is the shape its width share is, so a row of two has no gap's
   worth of bars. */
.item.boxed {
  aspect-ratio: var(--cell-ratio);
}
.frame {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  overflow: hidden;
  border-radius: 8px;
  background: var(--fill);
}
/* A hairline inside each tile's own rounded edge, so dark media stays apart
   from a dark page and from its neighbour across the gap. */
.frame::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--media-edge);
  pointer-events: none;
}
.frame .blurred {
  transform: scale(1.12);
}
.frame :deep(.blurred img) {
  filter: blur(18px);
}
.play,
.sensitive-label {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: rgba(0, 0, 0, 0.55);
  color: white;
  pointer-events: none;
}
.play {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
}
.sensitive-label {
  width: max-content;
  max-width: 95%;
  padding: 8px;
  border-radius: 20px;
  font-size: 12px;
}
/* The kept thumbnail, dimmed under what became of the media. */
.kept {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.kept :deep(img) {
  object-fit: contain;
}
/* Not saved here: a small badge in a corner, as the list's tiles have. */
.not-saved {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
  white-space: nowrap;
  pointer-events: none;
}
.notice,
.download {
  display: block;
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  background: var(--fill);
  color: var(--subtle);
  font-size: 14px;
}
</style>
