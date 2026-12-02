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
    class="thumbs-group mt-2 flex max-w-full w-[min(100%,calc(var(--attachment-height)*var(--preview-ratio)))] relative"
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
      class="thumbs gap-1 grid auto-rows-[minmax(0,1fr)] grid-cols-[repeat(2,minmax(0,1fr))] min-w-0 w-full"
      :class="[
        shape
          ? 'shaped aspect-[var(--preview-ratio)] self-start'
          : 'h-[var(--attachment-height)]',
        { 'grid-rows-[repeat(2,minmax(0,1fr))]': tiles.length === 3 },
      ]"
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
        class="tile media-hairline rounded-lg bg-fill shrink-0 grid size-full min-h-0 place-items-center overflow-hidden"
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
        :class="{
          blurred: hidden(asset),
          'row-span-2': tiles.length === 3 && index === 0,
        }"
        :data-asset="asset.id"
        @click.stop="view(asset)"
      >
        <template v-if="kept(asset)">
          <LoadingImage
            :src="keptSource(asset).src"
            :fallback="keptSource(asset).fallback"
            alt=""
          />
          <span
            class="removed text-white px-1.5 py-0.25 rounded-md bg-black/60 bottom-1 right-1 absolute text-11"
            >{{ isRestoring(asset) ? '下载中' : '已移除' }}</span
          >
        </template>
        <MediaPreview
          v-else-if="mediaKind(asset)"
          :asset="asset"
          thumbnail
          :fit="tiles.length > 1 ? 'cover' : 'contain'"
        />
        <span v-else class="text-subtle text-12">文件</span>
        <span
          v-if="mediaKind(asset) === 'video' && !hidden(asset)"
          class="play text-white pointer-events-none absolute text-16"
          aria-hidden="true"
          >▶</span
        >
        <span
          v-if="hidden(asset) && !covered"
          class="sensitive-label text-white bg-black/25 grid inset-0 place-items-center absolute text-12"
          ><EyeIcon
        /></span>
        <span
          v-if="overflow && index === tiles.length - 1"
          class="more text-white bg-black/55 grid inset-0 place-items-center absolute text-14"
          >+{{ overflow }}</span
        >
      </component>
    </span>
    <button
      v-if="covered"
      type="button"
      class="group-veil text-white leading-[1.3] p-1 text-center rounded-lg bg-black/35 grid inset-0 place-items-center absolute text-11 focus-visible:(outline-white outline-offset--3)"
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
/* The tile's height is a variable of the group, set by its size class, and
   the desktop's own by the layout's breakpoint. */
.size-small {
  --attachment-height: 7.5rem;
}
.size-medium {
  --attachment-height: 11.25rem;
}
.size-large {
  --attachment-height: 16.25rem;
}
@container app (width >= 48em) {
  .desktop-small {
    --attachment-height: 7.5rem;
  }
  .desktop-medium {
    --attachment-height: 11.25rem;
  }
  .desktop-large {
    --attachment-height: 16.25rem;
  }
}
/* The preview's own DOM. */
.tile :deep(.image-shell) {
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: contain;
}
/* Several tiles fill their cells, cropped about the centre as X does; a
   single one keeps its own shape (`shape`). The viewer shows it whole. */
.thumbs-group:not(.count-1) .tile :deep(.image-shell) {
  object-fit: cover;
}
.tile.blurred :deep(img) {
  filter: blur(0.5rem);
  transform: scale(1.2);
}
</style>
