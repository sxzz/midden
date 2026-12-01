<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useSensitiveMedia } from '../composables/useSensitiveMedia'
import { layoutMedia, ratioOf, track } from '../media-layout'
import { isShown, isViewable, keptSource, mediaKind } from '../platform-media'
import { isRemoved, isRestoring, removedLabel } from '../presentation'
import { collectionHref } from '../share'
import { detailTitles, kindOf } from '../titles'
import { useViewerReopen } from '../viewer-restore'
import MediaPreview from './MediaPreview.vue'
import MediaViewer from './MediaViewer.vue'
import AppLink from './ui/AppLink.vue'
import EyeIcon from './ui/EyeIcon.vue'
import LoadingImage from './ui/LoadingImage.vue'
import type { Asset, Collection } from '../api'
const props = defineProps<{
  size?: 'small' | 'medium' | 'large'
  desktopSize?: 'small' | 'medium' | 'large'
  assets: Asset[]
  collection?: Collection
  showSensitive?: boolean
  collectionId?: string
}>()
const selected = shallowRef<Asset>()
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
const LIMIT = 4
// Removed media still shows, by the thumbnail its removal kept, as does
// media a restore downloads again.
const kept = (asset: Asset) => isRemoved(asset) || isRestoring(asset)
// Media still downloading shows from the platform, where it has it.
const media = computed(() =>
  props.assets.filter(
    (asset) => isShown(asset) || (kept(asset) && !!keptSource(asset).src),
  ),
)
// Whether the group is uniformly sensitive is a property of the whole row, not
// of the four tiles that happen to fit.
const { covered, hidden, reveal, revealAll } = useSensitiveMedia(
  media,
  () => props.showSensitive,
)
// Opening the viewer is itself the decision to look, so it carries the whole
// group: paging from an uncovered image must not dead-end on a missing one.
// Removed media still on the platform is opened from there.
const previews = computed(() => media.value.filter(isViewable))
const viewable = isViewable
/** What opening a tile does to the media, said after a removed one's label. */
const action = (asset: Asset) =>
  mediaKind(asset) === 'video' ? '播放视频' : '放大图片'
/** What the tiles' link opens, named as that page is. */
const detailLabel = computed(
  () =>
    `查看${detailTitles[(props.collectionId && kindOf(props.collectionId, props.collection)) || 'post']}`,
)
/** A removed media item or a file has nothing to view: it links to its post. */
const tileLink = (asset: Asset) =>
  props.collectionId && !viewable(asset)
    ? collectionHref(props.collectionId)
    : undefined
function view(asset: Asset) {
  if (!viewable(asset)) return
  // Uncovering and looking are two taps, here as in the detail gallery.
  if (hidden(asset)) reveal(asset.id)
  else selected.value = asset
}
// The viewer closes itself when the media it shows changes, but keeps open
// when only what it removed is gone from them.
watch(
  () => props.showSensitive,
  () => {
    selected.value = undefined
  },
)
useViewerReopen(
  () => previews.value,
  (id) => (selected.value = previews.value.find((asset) => asset.id === id)),
)
const tiles = computed(() => media.value.slice(0, LIMIT))
/**
 * One or two tiles take the media's own shape (see `layoutMedia`), so a wide
 * screenshot is not letterboxed in a square. More keep the fixed grid.
 */
const shape = computed(() => {
  if (tiles.value.length > 2) return
  const rows = layoutMedia(
    tiles.value.map((asset) => ({
      asset,
      ratio: ratioOf(asset) ?? measured.value[asset.id],
    })),
  )
  const ratios = rows.map((row) => row.ratio!)
  return {
    // Stacked rows are as tall as their widths make them, one above the other.
    ratio:
      rows.length === 1
        ? ratios[0]!
        : 1 / ratios.reduce((n, r) => n + 1 / r, 0),
    columns: rows[0]!.cells.map((cell) => track(cell.flex)).join(' '),
    rows: rows.map((row) => track(1 / row.ratio!)).join(' '),
  }
})
const overflow = computed(() => media.value.length - tiles.value.length)
</script>

<template>
  <span
    v-if="tiles.length"
    class="thumbs-group"
    :class="[
      `size-${size || 'small'}`,
      `desktop-${desktopSize || 'medium'}`,
      `count-${tiles.length}`,
    ]"
    :style="{ '--preview-ratio': shape?.ratio ?? 2 }"
    @load.capture="measure"
  >
    <!-- While one veil covers the group, nothing beneath it may be tabbed to. -->
    <span
      class="thumbs"
      :class="{ shaped: shape }"
      :style="
        shape
          ? { gridTemplateColumns: shape.columns, gridTemplateRows: shape.rows }
          : undefined
      "
      :inert="covered || undefined"
    >
      <component
        :is="tileLink(asset) ? AppLink : 'button'"
        v-for="(asset, index) in tiles"
        :key="asset.id"
        :type="tileLink(asset) ? undefined : 'button'"
        :href="tileLink(asset)"
        class="tile"
        :aria-label="
          isRestoring(asset)
            ? `下载中，${viewable(asset) ? action(asset) : detailLabel}`
            : isRemoved(asset)
              ? `${removedLabel(asset)}，${viewable(asset) ? action(asset) : detailLabel}`
              : mediaKind(asset) === 'image'
                ? hidden(asset) && !covered
                  ? '敏感内容，点按显示'
                  : '放大图片'
                : mediaKind(asset) === 'video'
                  ? hidden(asset) && !covered
                    ? '敏感内容，点按显示'
                    : '播放视频'
                  : detailLabel
        "
        :class="{ blurred: hidden(asset) }"
        :data-asset="asset.id"
        @click.stop="view(asset)"
      >
        <template v-if="kept(asset)">
          <LoadingImage
            :src="keptSource(asset).src"
            :fallback="keptSource(asset).fallback"
            alt=""
          />
          <span class="removed">{{
            isRestoring(asset) ? '下载中' : '已移除'
          }}</span>
        </template>
        <MediaPreview
          v-else-if="mediaKind(asset)"
          :asset="asset"
          thumbnail
          :fit="tiles.length > 1 ? 'cover' : 'contain'"
        />
        <span v-else class="veil">文件</span>
        <span
          v-if="mediaKind(asset) === 'video' && !hidden(asset)"
          class="play"
          aria-hidden="true"
          >▶</span
        >
        <span v-if="hidden(asset) && !covered" class="sensitive-label"
          ><EyeIcon
        /></span>
        <span v-if="overflow && index === tiles.length - 1" class="more"
          >+{{ overflow }}</span
        >
      </component>
    </span>
    <button
      v-if="covered"
      type="button"
      class="group-veil"
      aria-label="敏感内容，点按显示"
      @click.stop="revealAll"
    >
      <EyeIcon />
    </button>
  </span>
  <MediaViewer
    v-if="selected"
    :assets="previews"
    :initial-id="selected.id"
    :collection-id="collectionId"
    :collection="collection"
    @close="selected = undefined"
  />
</template>

<style scoped>
.size-small {
  --attachment-height: 120px;
}
.size-medium {
  --attachment-height: 180px;
}
.size-large {
  --attachment-height: 260px;
}
@container app (width >= 48em) {
  .desktop-small {
    --attachment-height: 120px;
  }
  .desktop-medium {
    --attachment-height: 180px;
  }
  .desktop-large {
    --attachment-height: 260px;
  }
}
.thumbs-group {
  position: relative;
  display: flex;
  width: min(100%, calc(var(--attachment-height) * var(--preview-ratio)));
  max-width: 100%;
  margin-top: 8px;
}
.thumbs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  width: 100%;
  min-width: 0;
  height: var(--attachment-height);
  grid-auto-rows: minmax(0, 1fr);
  gap: 4px;
}
/* One veil across the strip, so a uniformly sensitive row asks once. */
.group-veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 4px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.35);
  color: #fff;
  font-size: 11px;
  line-height: 1.3;
  text-align: center;
}
.group-veil:focus-visible {
  outline: 2px solid #fff;
  outline-offset: -3px;
}
.thumbs.shaped {
  /* Not stretched to the group: the height comes from the ratio. */
  align-self: flex-start;
  height: auto;
  aspect-ratio: var(--preview-ratio);
}
.count-3 .thumbs {
  grid-template-rows: repeat(2, minmax(0, 1fr));
}
.count-3 .tile:first-child {
  grid-row: span 2;
}
/* A hairline inside each tile's own rounded edge, so dark media stays apart
   from a dark page and from its neighbour across the gap. */
.tile::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--media-edge);
  pointer-events: none;
}
.tile {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-height: 0;
  flex-shrink: 0;
  border-radius: 8px;
  overflow: hidden;
  background: var(--fill);
}
.tile :deep(.image-shell) {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.tile :deep(.image-shell) {
  min-height: 0;
}
/* Several tiles fill their cells, cropped about the centre as X does; a
   single one keeps its own shape (`shape`). The viewer shows it whole. */
.thumbs-group:not(.count-1) .tile :deep(.image-shell) {
  object-fit: cover;
}
.tile.blurred :deep(img) {
  filter: blur(8px);
  transform: scale(1.2);
}
.sensitive-label {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.25);
  color: #fff;
  font-size: 12px;
}
.veil {
  font-size: 12px;
  color: var(--subtle);
}
.play {
  position: absolute;
  color: white;
  pointer-events: none;
  font-size: 16px;
}
.removed {
  position: absolute;
  right: 4px;
  bottom: 4px;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
}
.more {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 14px;
}
</style>
