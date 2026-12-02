<script setup vapor lang="ts">
import { mediaKind } from '../platform-media'
import MediaPreview from './MediaPreview.vue'
import EyeIcon from './ui/EyeIcon.vue'
import TightText from './ui/TightText.vue'
import type { Asset } from '../api'
export type AlbumTile = {
  key: string
  asset: Asset
  hidden: boolean
  /** Set while the album is selecting: the tile's post is selected. */
  selected?: boolean
  caption?: {
    labels: string
    text: string
    /** Languages, where known, for `lang`. */
    lang?: string
    quote: string
    quoteLang?: string
    quoteAuthor?: string
    quoteAuthorLang?: string
  }
}
defineProps<{ tiles: AlbumTile[]; loading?: boolean }>()
const emit = defineEmits<{ select: [key: string] }>()
const isVideo = (asset: Asset) => mediaKind(asset) === 'video'
function label(tile: AlbumTile) {
  // A checkbox's name says what it is; its state says the rest.
  if (tile.selected !== undefined)
    return tile.hidden ? '敏感内容' : isVideo(tile.asset) ? '视频' : '图片'
  if (tile.hidden) return '敏感内容，点按显示'
  return isVideo(tile.asset) ? '播放视频' : '放大图片'
}
// The skeleton stands in for a full screen of tiles, not for the real count.
const placeholders = 12
</script>

<template>
  <div
    class="album gap-0.5 grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] md:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]"
    :aria-busy="loading || undefined"
  >
    <button
      v-for="tile in tiles"
      :key="tile.key"
      type="button"
      class="tile text-left media-hairline bg-fill w-full aspect-square block overflow-hidden focus-visible:(outline-offset--3 rounded-none)"
      :class="{ blurred: tile.hidden, selected: tile.selected }"
      :data-key="tile.key"
      :role="tile.selected !== undefined ? 'checkbox' : undefined"
      :aria-checked="tile.selected"
      :aria-label="label(tile)"
      @click="emit('select', tile.key)"
    >
      <span class="media aspect-square block relative overflow-hidden">
        <MediaPreview :asset="tile.asset" thumbnail />
        <span
          v-if="isVideo(tile.asset)"
          class="play text-white size-4.5 pointer-events-none [filter:drop-shadow(0_1px_2px_rgba(0,0,0,0.6))] bottom-1.25 right-1.25 absolute"
          aria-hidden="true"
        >
          <span class="i-midden-play-filled size-full" />
        </span>
        <span
          v-if="tile.hidden"
          class="veil text-white bg-black/25 grid pointer-events-none inset-0 place-items-center absolute"
          aria-hidden="true"
          ><EyeIcon
        /></span>
        <span
          v-if="tile.selected !== undefined"
          class="check text-white rounded-full grid size-5.5 pointer-events-none shadow-[inset_0_0_0_1.5px_#fff,0_1px_3px_rgba(0,0,0,0.35)] right-1.5 top-1.5 place-items-center absolute"
          :class="tile.selected ? 'bg-link' : 'bg-black/20'"
          aria-hidden="true"
          ><span v-if="tile.selected" class="i-lucide-bold-check size-3.5"
        /></span>
      </span>
      <span
        v-if="tile.caption"
        class="caption text-white leading-[1.3] px-1.5 pb-1.25 pt-3.5 bg-[linear-gradient(transparent,rgba(0,0,0,0.8))] gap-0.5 grid pointer-events-none bottom-0 left-0 right-0 absolute text-11"
        :title="
          [
            tile.caption.labels,
            tile.caption.text,
            [tile.caption.quoteAuthor, tile.caption.quote]
              .filter(Boolean)
              .join('：'),
          ]
            .filter(Boolean)
            .join(' · ')
        "
      >
        <span v-if="tile.caption.labels" class="relation-label font-semibold">{{
          tile.caption.labels
        }}</span>
        <span
          class="caption-text [overflow-wrap:anywhere] line-clamp-1"
          :lang="tile.caption.lang"
          ><TightText :text="tile.caption.text"
        /></span>
        <span
          v-if="tile.caption.quote"
          class="quote opacity-90 [overflow-wrap:anywhere] line-clamp-1"
          ><span class="font-semibold mr-1">引用的帖子</span
          ><span
            v-if="tile.caption.quoteAuthor"
            class="quote-author font-semibold"
            :lang="tile.caption.quoteAuthorLang"
            >{{ tile.caption.quoteAuthor }}：</span
          ><span :lang="tile.caption.quoteLang">{{
            tile.caption.quote
          }}</span></span
        >
      </span>
    </button>
    <template v-if="loading">
      <span
        v-for="i in placeholders"
        :key="`loading-${i}`"
        class="tile skeleton skeleton-delayed media-hairline bg-fill w-full aspect-square block overflow-hidden !rounded-none !bg-none"
        :role="i === 1 ? 'status' : undefined"
        :aria-label="i === 1 ? '正在加载收藏' : undefined"
        :aria-hidden="i !== 1 || undefined"
      />
    </template>
  </div>
</template>

<style scoped>
/* The preview's own DOM: it fills the tile, and gives under the finger. */
.tile :deep(.image-shell) {
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: cover;
  transition: transform 180ms cubic-bezier(0.32, 0.72, 0, 1);
}
.tile :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tile:active :deep(.image-shell) {
  transform: scale(0.97);
}
.tile.blurred :deep(img) {
  filter: blur(1rem);
  transform: scale(1.25);
}
@media (prefers-reduced-motion: reduce) {
  .tile:active :deep(.image-shell) {
    transform: none;
  }
}
</style>
