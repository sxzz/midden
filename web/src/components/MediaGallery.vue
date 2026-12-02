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
// A tile of the group: the media's frame, with its hairline.
const FRAME =
  'frame media-hairline block size-full overflow-hidden rounded-lg bg-fill p-0'
// The glyph in the middle of a tile, over it.
const CENTERED =
  'pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-black/55 text-white'
const LABEL = `sensitive-label ${CENTERED} w-max max-w-[95%] rounded-5 p-2 text-12`
const NOTICE = 'm-0 block rounded-lg bg-fill p-3.5 text-14 text-subtle'
</script>

<template>
  <div
    v-if="assets.length"
    class="media-group mt-3 max-w-160 [--media-max-height:min(30rem,70vh)] relative"
    :class="
      groupRatio
        ? 'w-[min(100%,calc(var(--media-max-height)*var(--group-ratio)))]'
        : undefined
    "
    :style="groupRatio ? { '--group-ratio': groupRatio } : undefined"
  >
    <!-- While one veil covers the group, nothing beneath it may be tabbed to. -->
    <div
      class="media gap-1 grid"
      :class="
        assets.length > 4
          ? 'max-h-[var(--media-max-height)] overflow-y-auto'
          : undefined
      "
      :inert="covered || undefined"
      @load.capture="measure"
    >
      <div
        v-for="row in rows"
        :key="row.cells[0]!.item.asset.id"
        class="row gap-1 grid"
        :class="
          row.ratio
            ? 'w-[min(100%,calc(var(--media-max-height)*var(--row-ratio)))]'
            : undefined
        "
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
          class="m-0 min-h-0 min-w-0"
          :class="row.ratio ? 'aspect-[var(--cell-ratio)]' : undefined"
          :style="row.ratio ? { '--cell-ratio': flex } : undefined"
          :data-asset="item.asset.id"
        >
          <component
            :is="isViewable(item.asset) ? 'button' : 'div'"
            v-if="notSaved(item.asset)"
            :type="isViewable(item.asset) ? 'button' : undefined"
            :class="[FRAME, { sensitive: hidden(item.asset) }]"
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
              class="kept size-full block !min-h-0"
              :class="hidden(item.asset) ? 'blurred scale-112' : undefined"
              :src="keptSource(item.asset).src"
              :fallback="keptSource(item.asset).fallback"
              :alt="item.asset.alt_text || ''"
            />
            <span
              class="not-saved text-white px-1.5 py-0.25 rounded-md bg-black/60 pointer-events-none whitespace-nowrap bottom-1.5 right-1.5 absolute text-11"
              aria-hidden="true"
              >{{ isRestoring(item.asset) ? '下载中' : '已移除' }}</span
            >
            <span v-if="hidden(item.asset) && !covered" :class="LABEL"
              ><EyeIcon
            /></span>
          </component>
          <!-- Still downloading, it shows from the platform where it can. -->
          <p v-else-if="!isShown(item.asset)" class="notice" :class="NOTICE">
            {{ mediaNotice(item.asset) }}
          </p>
          <button
            v-else-if="isMedia(item.asset)"
            type="button"
            :class="[FRAME, { sensitive: hidden(item.asset) }]"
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
              :class="hidden(item.asset) ? 'blurred scale-112' : undefined"
            />
            <span v-if="hidden(item.asset) && !covered" :class="LABEL"
              ><EyeIcon
            /></span>
            <span
              v-else-if="
                !hidden(item.asset) && mediaKind(item.asset) === 'video'
              "
              class="play rounded-full grid size-12 place-items-center"
              :class="CENTERED"
              aria-hidden="true"
              >▶</span
            >
          </button>
          <a v-else :class="NOTICE" :href="assetURL(item.asset, false)"
            >下载文件</a
          >
        </figure>
      </div>
    </div>
    <button
      v-if="covered"
      type="button"
      class="group-veil text-white rounded-lg bg-black/35 grid w-full inset-0 place-items-center absolute text-14 focus-visible:(outline-white outline-offset--4)"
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
/* The media's own DOM: what the preview and the image component render. */
.frame :deep(.blurred img) {
  filter: blur(1.125rem);
}
.kept :deep(img) {
  object-fit: contain;
}
</style>
