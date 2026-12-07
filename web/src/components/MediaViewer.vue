<script setup vapor lang="ts">
import PhotoSwipe from 'photoswipe'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import {
  assetURL,
  errorText,
  safeURL,
  telegramDownload,
  type Asset,
  type Collection,
  type RemovalEffect,
} from '../api'
import { appPath } from '../app-path'
import { toast } from '../composables/useToast'
import { darkHostChrome, host } from '../host'
import {
  bottomBudget,
  captionLines,
  mediaInsets,
  type Chrome,
} from '../media-fit'
import { mediaRemoved } from '../media-removals'
import { navigatesHere } from '../navigation'
import {
  imageSource,
  keptSource,
  mediaKind,
  posterSource,
} from '../platform-media'
import { isRemoved, isRestoring, keptStatus } from '../presentation'
import { collectionHref, shareSlug } from '../share'
import { showSheet } from '../sheet-focus'
import { kindOf } from '../titles'
import { can } from '../user'
import { controlsLayout, onVideoControls } from '../video-controls'
import { savesData, VideoSource } from '../video-source'
import { slideCaption } from '../viewer-caption'
import { PRELOAD_SPAN, ViewerPreload } from '../viewer-preload'
import { publishViewer } from '../viewer-restore'
import MediaPreview from './MediaPreview.vue'
import MediaRemovalSheet from './MediaRemovalSheet.vue'
import ViewerDetailButton from './ui/ViewerDetailButton.vue'
import ViewerQuality from './ViewerQuality.vue'
import ViewerRemoved from './ViewerRemoved.vue'
import 'photoswipe/style.css'
// The API carries no dimensions, so an image's natural size is learned when it
// first loads and kept for the next time the same asset is opened.
const naturalSizes = new Map<string, { width: number; height: number }>()
const props = defineProps<{
  assets: Asset[]
  /** Another page of media follows `assets`; `more` asks for it. */
  more?: boolean
  loadingMore?: boolean
  collection?: Collection
  collections?: Collection[]
  initialId: string
  /** The collection the media belongs to, or each item's own. */
  collectionId?: string
  collectionIds?: Record<string, string>
}>()
const emit = defineEmits<{ close: []; more: [] }>()
// Removed media whose platform copy could not be had either: the kept
// thumbnail stands in, and the viewer says so.
const unloadable = shallowRef<ReadonlySet<string>>(new Set())
function cannotLoad(asset: Asset) {
  if (notSaved(asset))
    unloadable.value = new Set([...unloadable.value, asset.id])
}
// What the viewer shows: the media it was given less what it removed, which
// the parent may not yet know to have gone.
const list = shallowRef<Asset[]>([...props.assets])
const removedHere = new Set<string>()
/** The collection of each item removed here, which a page may stop naming. */
const removedFrom = shallowRef<Record<string, string>>({})
const index = shallowRef(
  Math.max(
    0,
    props.assets.findIndex((image) => image.id === props.initialId),
  ),
)
const selected = computed(() => list.value[index.value])
// Going back to this page with the viewer open opens it here again.
publishViewer(() => selected.value?.id)
const selectedCollection = computed(
  () =>
    selected.value &&
    (props.collectionIds?.[selected.value.id] ||
      removedFrom.value[selected.value.id] ||
      props.collectionId),
)
const menuOpen = shallowRef(false)
const removing = shallowRef(false)
/** Not saved here (removed, or downloading after a restore): shown from the platform. */
const notSaved = (asset: Asset) => isRemoved(asset) || isRestoring(asset)
/** Status of an item not saved here: removed or downloading, and load failure. */
const notSavedStatus = computed(() => {
  const asset = selected.value
  if (!asset || !notSaved(asset)) return []
  return [
    keptStatus(asset),
    ...(unloadable.value.has(asset.id) ? ['无法加载'] : []),
  ]
})
/** The post on the platform, for the view on original site action. */
const selectedSource = computed(() => {
  const id = selectedCollection.value
  const source =
    props.collections?.find((entry) => entry.id === id) || props.collection
  return source ? safeURL(source.url) : undefined
})
// The same actions from every page, so what they need is read here rather
// than handed down: the owner's post media can be removed, which a public
// link, a profile picture or banner (the server keeps those) or media without a
// collection to remove it from cannot.
const canRemove = computed(
  () =>
    !shareSlug.value &&
    can.delete &&
    !!selectedCollection.value &&
    !!selected.value &&
    !selected.value.purpose &&
    !isRemoved(selected.value) &&
    !isRestoring(selected.value),
)
function askRemove() {
  menuOpen.value = false
  removing.value = true
}
/** Not removed after all. */
function keepMedia() {
  removing.value = false
}
/**
 * The item is gone from here, and stays where it is with the removed badge:
 * shown from the platform where it has it, else by the thumbnail its
 * removal kept, else as an empty box; restore is in the overflow menu. The viewer
 * neither moves on nor closes. Pages behind it show the item as removed
 * without loading again.
 */
function removed(effect: RemovalEffect) {
  removing.value = false
  toast(`已删除${effect.media}个媒体`)
  const asset = selected.value
  const collection = selectedCollection.value
  const slot = index.value
  if (!asset) return
  if (collection) {
    mediaRemoved.value = { collection, asset: asset.id, effect }
    removedFrom.value = { ...removedFrom.value, [asset.id]: collection }
  }
  // A page behind that lists only what it can show may drop it: it stays.
  removedHere.add(asset.id)
  const gone: Asset = {
    ...asset,
    state: 'removed',
    size: 0,
    url: undefined,
    download_url: undefined,
    recoverable: true,
  }
  list.value = list.value.map((item, at) => (at === slot ? gone : item))
  if (!stage.value) return
  rebuild(stage.value)
  // The confirmation, and the menu that opened it, are gone: focus would be
  // left on nothing, where keys do not reach the viewer.
  void nextTick(() => stage.value?.focus({ preventScroll: true }))
}
// A slide shown before the opening animation ends never gets activated, and
// stays blank; moving waits for the viewer to be open.
const opened = shallowRef(false)
// Media belongs to a post unless its collection is known to be an account.
const detailKind = computed(() =>
  selectedCollection.value
    ? (kindOf(
        selectedCollection.value,
        props.collections?.find(
          (item) => item.id === selectedCollection.value,
        ) || props.collection,
      ) ?? 'post')
    : 'post',
)
watch(index, () => {
  menuOpen.value = false
})
const isVideo = computed(
  () => !!selected.value && mediaKind(selected.value) === 'video',
)
const videos = new Set<HTMLVideoElement>()
// Each video's source, and the one on screen for the quality menu.
const sources = new WeakMap<HTMLVideoElement, VideoSource>()
const playing = shallowRef<VideoSource>()
const dialog = useTemplateRef<HTMLDialogElement>('viewer')
const stage = useTemplateRef<HTMLDivElement>('stage')
const topBar = useTemplateRef<HTMLDivElement>('topBar')
const bottomBar = useTemplateRef<HTMLDivElement>('bottomBar')
const measurer = useTemplateRef<HTMLDivElement>('measurer')
const strip = useTemplateRef<HTMLDivElement>('strip')
const router = useRouter()
const saving = shallowRef(false)
const saveError = shallowRef('')
function save() {
  const image = selected.value
  if (!image || saving.value) return
  saveError.value = ''
  const tg = host()
  if (tg?.initData && tg.downloadFile) {
    if (disposed) return
    const { url, fileName } = telegramDownload(image)
    // Until the user answers Telegram's dialog.
    saving.value = true
    tg.downloadFile(url, fileName)
      .catch((error: unknown) => {
        if (!disposed) saveError.value = errorText(error)
      })
      .finally(() => {
        saving.value = false
      })
  } else {
    const link = document.createElement('a')
    link.href = assetURL(image, false)
    link.download = image.id
    link.target = '_blank'
    link.rel = 'noopener'
    document.body.append(link)
    link.click()
    link.remove()
  }
}
/** The caption of the item at `slot` (`viewer-caption.ts`). */
function captionOf(slot: number) {
  const item = list.value[slot]
  if (!item) return
  const id = props.collectionIds?.[item.id] || props.collectionId
  const source =
    props.collections?.find((entry) => entry.id === id) || props.collection
  return slideCaption(item, source, id)
}
// How tall each item's caption is at the current width, which the item's
// free area gives up; measured once off screen, as the slide that shows it
// is sized before it has the caption.
const captionHeights = new Map<number, number>()
let captionKey = ''
function captionHeight(slot: number) {
  const known = captionHeights.get(slot)
  if (known !== undefined) return known
  const caption = captionOf(slot)
  let height = 0
  if (caption && measurer.value) {
    measurer.value.append(caption)
    height = Math.ceil(caption.getBoundingClientRect().height)
    caption.remove()
  }
  captionHeights.set(slot, height)
  return height
}
/** A tap on the caption follows its link as AppLink does. */
function captionClick(event: MouseEvent) {
  const link = (event.target as Element).closest('a.post-caption')
  if (!(link instanceof HTMLAnchorElement) || !navigatesHere(event)) return
  event.preventDefault()
  emit('close')
  const path = appPath(link.getAttribute('href')!)
  if (path !== undefined) void router?.push(path)
}

// The strip of thumbnails: scrolling it moves the viewer to the thumbnail
// at its centre, and the viewer moving scrolls it. `scrubbing` is true while
// a hand is on the strip and until its momentum ends, so the strip's own
// scrolling is never taken for the hand's.
let scrubbing = false
let settle: ReturnType<typeof setTimeout> | undefined
const reducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches
function scrubFor(ms?: number) {
  scrubbing = true
  clearTimeout(settle)
  if (ms !== undefined)
    settle = setTimeout(() => {
      scrubbing = false
    }, ms)
}
const pitch = () => {
  const [first, second] = strip.value?.children ?? []
  return first instanceof HTMLElement && second instanceof HTMLElement
    ? second.offsetLeft - first.offsetLeft
    : 0
}
/**
 * The scroll position that puts thumbnail `slot` in the middle of the strip,
 * read from where it is laid out; by the spacing where there is no layout.
 */
function centredLeft(el: HTMLElement, slot: number) {
  const thumb = el.children[slot]
  if (!(thumb instanceof HTMLElement) || !el.clientWidth) return slot * pitch()
  const box = thumb.getBoundingClientRect()
  const frame = el.getBoundingClientRect()
  return Math.max(
    0,
    Math.round(
      el.scrollLeft +
        box.left +
        box.width / 2 -
        (frame.left + el.clientLeft + el.clientWidth / 2),
    ),
  )
}
function stripScrolled() {
  if (!scrubbing || !opened.value || !strip.value) return
  scrubFor(160)
  const step = pitch()
  if (!step) return
  const slot = Math.min(
    list.value.length - 1,
    Math.max(0, Math.round(strip.value.scrollLeft / step)),
  )
  if (slot !== index.value) photoSwipe?.goTo(slot)
}
function followStrip(smooth: boolean) {
  if (scrubbing || !strip.value) return
  const left = centredLeft(strip.value, index.value)
  // (A document without layout, as in tests, cannot scroll smoothly.)
  if (smooth && !reducedMotion() && 'scrollTo' in strip.value)
    strip.value.scrollTo({ left, behavior: 'smooth' })
  else strip.value.scrollLeft = left
}
// A mouse drags the strip as a finger would.
let drag: { x: number; left: number; moved: boolean } | undefined
// Set when a drag ended: the click that may follow it is not a tap on a
// thumbnail. Cleared by the next press, so a browser that sends no such click
// cannot make a later, real one count for nothing.
let dragged = false
function dragStart(event: PointerEvent) {
  dragged = false
  if (event.pointerType !== 'mouse' || !strip.value) return
  drag = { x: event.clientX, left: strip.value.scrollLeft, moved: false }
}
function dragMove(event: PointerEvent) {
  if (!drag || !strip.value) return
  const delta = event.clientX - drag.x
  if (!drag.moved && Math.abs(delta) > 4) {
    drag.moved = true
    scrubFor()
  }
  if (drag.moved) strip.value.scrollLeft = drag.left - delta
}
function dragEnd() {
  if (!drag) return
  if (drag.moved) {
    scrubFor(160)
    dragged = true
  }
  drag = undefined
}
/**
 * A tap on a thumbnail: the finger that made it set the strip scrubbing,
 * which would keep the strip from following, so it ends here and the strip
 * glides to the thumbnail tapped.
 */
function jump(slot: number) {
  if (!opened.value || dragged) return
  clearTimeout(settle)
  scrubbing = false
  if (slot === index.value) followStrip(true)
  else photoSwipe?.goTo(slot)
}
// What the floating bars take of the stage. Media is fitted in the rest, so at
// its default zoom it never lies under the text, the captions or the buttons.
let chrome: Chrome = { top: 0, bottom: 0, side: 0 }
let photoSwipe: PhotoSwipe | undefined
let resizeObserver: ResizeObserver | undefined
let relayout = 0
let previousOverflow = ''
let opener: HTMLElement | null = null
let disposed = false
// A viewer being replaced by another over the same media is not closing. It
// is told apart by instance, as PhotoSwipe ends one a moment after it is told
// to.
const replaced = new WeakSet<PhotoSwipe>()
function rebuild(el: HTMLElement) {
  if (photoSwipe) {
    replaced.add(photoSwipe)
    photoSwipe.destroy()
  }
  build(el, index.value, false)
  followStrip(false)
}
function close() {
  if (menuOpen.value) {
    menuOpen.value = false
    return
  }
  if (!photoSwipe?.opener.isOpen) emit('close')
  else photoSwipe.close()
}
function move(delta: number) {
  if (!opened.value) return
  photoSwipe?.mainScroll.moveIndexBy(
    delta,
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
}
// ⌘ on a Mac, Ctrl elsewhere, where ⌘ is the system's key.
const mac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
// Where the browser draws a video's native control bars.
const controls = controlsLayout(navigator.userAgent, navigator.maxTouchPoints)
/**
 * ⌘←/⌘→ (Ctrl elsewhere) move to the previous or next item, on a video as
 * well. It runs in the capture phase, ahead of the video's own controls,
 * which would seek, and is consumed so the browser does not take it for going
 * back in its history.
 */
function chord(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  if (event.altKey || event.shiftKey) return
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
    return
  event.preventDefault()
  event.stopPropagation()
  if (!removing.value) move(event.key === 'ArrowLeft' ? -1 : 1)
}
function keydown(event: KeyboardEvent) {
  if (event.target instanceof HTMLVideoElement) {
    // Escape leaves the player's keys, a second one closes the viewer.
    if (event.key === 'Escape') {
      event.preventDefault()
      stage.value?.focus({ preventScroll: true })
    }
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    move(event.key === 'ArrowLeft' ? -1 : 1)
  }
}
// Reads the bars' sizes and how much text the room allows. Returns whether
// the free area changed since the last reading.
function measure(el: HTMLElement) {
  const top = topBar.value
  const bottom = bottomBar.value
  if (!top || !bottom) return false
  const height = el.clientHeight || window.innerHeight
  const topHeight = Math.ceil(top.getBoundingClientRect().height)
  const budget = bottomBudget(height, topHeight)
  const lines = captionLines(budget)
  const bottomHeight = Math.ceil(bottom.getBoundingClientRect().height)
  dialog.value?.style.setProperty('--caption-lines', String(lines))
  dialog.value?.style.setProperty('--chrome-bottom', `${bottomHeight}px`)
  if (dialog.value) dialog.value.dataset.lines = String(lines)
  // Captions wrap to the width and clamp to the lines, so a new width or
  // line count measures them again.
  const key = `${el.clientWidth}:${lines}`
  const reflowed = key !== captionKey
  if (reflowed) captionHeights.clear()
  captionKey = key
  const next: Chrome = {
    top: topHeight,
    bottom: bottomHeight,
    // The top bar's side padding already holds the safe areas.
    side: Number.parseFloat(getComputedStyle(top).paddingLeft) || 0,
  }
  const changed =
    reflowed ||
    next.top !== chrome.top ||
    next.bottom !== chrome.bottom ||
    next.side !== chrome.side
  chrome = next
  return changed
}
/**
 * A video holds its connection for as long as it has a source, paused or not,
 * so only the slide on screen has one; the others show the poster.
 */
function stopVideo(video: HTMLVideoElement) {
  const source = sources.get(video)
  if (playing.value === source) playing.value = undefined
  source?.stop()
}
type Slide = {
  src: string
  /** The platform's original of our image, tried when `src` fails. */
  fallback?: string
  type: string
  poster?: string
  alt: string
  width: number
  height: number
}
// What PhotoSwipe reads its slides from: one per item, then one that stands
// for the next page while there is one.
let source: Slide[] = []
function slidesOf(el: HTMLElement) {
  // Slide geometry is decided in `calcSlideSize`; these dimensions only
  // have to be non-zero for PhotoSwipe to treat the item as sized.
  const width = el.clientWidth || window.innerWidth
  const height = el.clientHeight || window.innerHeight
  const slides: Slide[] = list.value.map((image) => {
    // Not saved here, and nothing on the platform to show it from: what its
    // removal kept, or an empty box, the badge saying why.
    if (notSaved(image) && !image.platform) {
      const kept = keptSource(image).src
      return {
        src: kept,
        type: kept ? 'image' : 'kept',
        alt: image.alt_text || '已移除的媒体',
        width,
        height,
      }
    }
    const video = mediaKind(image) === 'video'
    // A video's sources are its VideoSource's; an image is our original,
    // the platform's in its place or when ours fails.
    const { src, fallback } = video
      ? { src: '', fallback: undefined }
      : imageSource(image, 'full')
    return {
      src,
      ...(fallback ? { fallback } : {}),
      type: video ? 'video' : 'image',
      poster: video ? posterSource(image).src || undefined : undefined,
      alt: image.alt_text || (video ? '收藏视频' : '收藏图片'),
      width,
      height,
    }
  })
  if (props.more) slides.push({ src: '', type: 'more', alt: '', width, height })
  return slides
}
/** The next page is asked for a few items before the viewer reaches it. */
const AHEAD = 3
function wantMore() {
  if (
    props.more &&
    !props.loadingMore &&
    index.value >= list.value.length - 1 - AHEAD
  )
    emit('more')
}
/**
 * The items grew, or the last page came: the slides follow without building
 * the viewer again, so a video playing is not restarted.
 */
function syncSlides() {
  const pswp = photoSwipe
  const el = stage.value
  if (!pswp || !el) return
  const sentinel = source.at(-1)?.type === 'more'
  const real = sentinel ? source.length - 1 : source.length
  if (real === list.value.length && sentinel === !!props.more) return
  const fresh = slidesOf(el)
  source.length = real
  source.push(...fresh.slice(real))
  // The viewer waited on a page that proved to be empty.
  if (index.value >= fresh.length) {
    index.value = Math.max(0, fresh.length - 1)
    rebuild(el)
    return
  }
  for (const slot of [real, real + 1]) pswp.refreshSlideContent(slot)
  wantMore()
}
/**
 * The viewer over `list`, opened at `start`. Built again, without the opening
 * animation, when a slide is removed, as PhotoSwipe keeps its slides by
 * position and has none to take one out.
 */
function build(el: HTMLElement, start: number, animate: boolean) {
  const dataSource = slidesOf(el)
  source = dataSource
  const pswp = new PhotoSwipe({
    dataSource,
    index: start,
    appendToEl: el,
    // The stage is the viewport, not the window: inside a host webview the two
    // can disagree, and the stage can change size without a window resize.
    getViewportSizeFn: () => ({
      x: el.clientWidth || window.innerWidth,
      y: el.clientHeight || window.innerHeight,
    }),
    loop: false,
    // Two items either side are readied (`viewer-preload.ts` for videos);
    // a visitor saving data gets only what is shown.
    preload: savesData() ? [0, 0] : [PRELOAD_SPAN, PRELOAD_SPAN],
    bgOpacity: 1,
    close: false,
    zoom: false,
    counter: false,
    arrowPrev: false,
    arrowNext: false,
    // The outer native dialog owns focus, keyboard navigation and Vue controls.
    trapFocus: false,
    returnFocus: false,
    escKey: false,
    arrowKeys: false,
    showHideAnimationType: 'fade',
    showAnimationDuration: animate ? 180 : 0,
    hideAnimationDuration: 180,
    imageClickAction: 'zoom',
    tapAction: false,
    doubleTapAction: 'zoom',
    errorMsg: '媒体加载失败',
    // The default (fitted) zoom stays inside this padding; a zoomed image may
    // pan over it. A video has no zoom, so it never leaves it.
    paddingFn: (viewport, item, slot) =>
      mediaInsets(
        { width: viewport.x, height: viewport.y },
        chrome,
        item.type === 'video',
        captionHeight(slot),
      ),
    // A video cannot be pinched larger than its free area; 0 keeps PhotoSwipe's
    // own maximum for images.
    maxZoomLevel: (level) => (level.itemData.type === 'video' ? 1 : 0),
  })
  photoSwipe = pswp
  // The single place a slide gets its size, run again on every viewport
  // change. An image uses its natural size once known. Until then, and always
  // for a video, the slide fills the free area and object-fit contains the
  // media inside it, so nothing is ever shown at a guessed aspect ratio.
  pswp.on('calcSlideSize', ({ slide }) => {
    const asset = list.value[slide.index]
    const size =
      slide.data.type === 'video'
        ? undefined
        : naturalSizes.get(asset?.id || '')
    slide.width = size?.width || slide.panAreaSize.x
    slide.height = size?.height || slide.panAreaSize.y
    slide.zoomLevels.update(slide.width, slide.height, slide.panAreaSize)
  })
  pswp.on('contentLoad', (event) => {
    const { content } = event
    if (content.data.type === 'kept') {
      event.preventDefault()
      const box = document.createElement('div')
      box.className = 'kept-box'
      box.setAttribute('role', 'img')
      box.setAttribute('aria-label', content.data.alt ?? '')
      content.element = box
      content.state = 'loaded'
      return
    }
    if (content.data.type === 'more') {
      // The next page is on its way: the slide is a skeleton until it is in.
      event.preventDefault()
      const pending = document.createElement('div')
      pending.className = 'more-slide skeleton'
      pending.setAttribute('role', 'status')
      pending.setAttribute('aria-label', '正在加载更多')
      content.element = pending
      content.state = 'loaded'
      return
    }
    if (content.data.type !== 'video') return
    event.preventDefault()
    const asset = list.value[content.index]
    const container = document.createElement('div')
    container.className = 'video-slide'
    const video = document.createElement('video')
    if (content.data.poster) video.poster = content.data.poster
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'
    video.setAttribute('aria-label', content.data.alt || '收藏视频')
    // The source is set when the slide is shown (`contentActivate`).
    if (asset)
      sources.set(
        video,
        new VideoSource(video, asset, {
          onFail: () => {
            if (disposed) return
            if (playing.value === sources.get(video)) playing.value = undefined
            // Removed: the platform's copy is gone too; the kept thumbnail
            // stands in, and the badge shows a load failure.
            if (notSaved(asset) && asset.thumbnail_url) {
              const still = document.createElement('img')
              still.className = 'kept-still'
              still.alt = ''
              still.src = asset.thumbnail_url
              container.replaceChildren(still)
              cannotLoad(asset)
              return
            }
            cannotLoad(asset)
            const error = document.createElement('p')
            error.setAttribute('role', 'alert')
            error.textContent = asset.url
              ? '视频无法播放，可保存后观看'
              : '视频无法播放'
            container.replaceChildren(error)
          },
        }),
      )
    videos.add(video)
    container.append(video)
    content.element = container
    content.state = 'loaded'
  })
  // A finger on a video swipes it as it would an image, to page or to close,
  // except on the bars of its native controls, which keep their own drags
  // (scrubbing), and in fullscreen, where the controls are all there is. A
  // mouse leaves the video to its controls altogether.
  pswp.on('pointerDown', (event) => {
    const { originalEvent } = event
    const target = originalEvent.target
    if (target instanceof Element && target.closest('.slide-caption'))
      event.preventDefault()
    else if (
      target instanceof HTMLVideoElement &&
      (originalEvent.pointerType === 'mouse' ||
        document.fullscreenElement === target ||
        onVideoControls(
          originalEvent.clientY,
          target.getBoundingClientRect(),
          controls,
        ))
    )
      event.preventDefault()
  })
  pswp.on('contentActivate', ({ content }) => {
    const video = content.element?.querySelector('video')
    const source = video && sources.get(video)
    if (!source) return
    playing.value = source
    // Only the active slide plays; native controls remain available if blocked.
    source.start()
  })
  // PhotoSwipe loads an image from one address: ours that fails is
  // followed by the platform's before the slide shows the error.
  // Saving data, the neighbours PhotoSwipe lays out wait until shown.
  const deferred = new Map<number, () => void>()
  pswp.on('contentLoadImage', (event) => {
    const { content } = event
    const image = content.element
    const fallback = (content.data as Slide).fallback
    const waits = savesData() && content.index !== pswp.currIndex
    if ((!fallback && !waits) || !(image instanceof HTMLImageElement)) return
    event.preventDefault()
    const load = () => {
      let fellBack = false
      image.referrerPolicy = 'no-referrer'
      image.alt = content.data.alt ?? ''
      content.state = 'loading'
      image.onload = () => content.onLoaded()
      image.onerror = () => {
        if (fellBack || !fallback) return content.onError()
        fellBack = true
        const asset = list.value[content.index]
        if (asset) cannotLoad(asset)
        image.src = fallback
      }
      image.src = content.data.src ?? ''
    }
    if (waits) deferred.set(content.index, load)
    else load()
  })
  // The caption is a child of the slide's holder, so it moves with it.
  pswp.on('afterSetContent', ({ slide }) => {
    const holder = slide.holderElement
    if (!holder) return
    holder.querySelector(':scope > .slide-caption')?.remove()
    const caption = captionOf(slide.index)
    if (caption) holder.append(caption)
  })
  pswp.on('slideDestroy', ({ slide }) => {
    slide.holderElement?.querySelector(':scope > .slide-caption')?.remove()
  })
  pswp.on('contentDeactivate', ({ content }) => {
    const video = content.element?.querySelector('video')
    if (video) stopVideo(video)
  })
  pswp.on('contentDestroy', ({ content }) => {
    const video = content.element?.querySelector('video')
    if (!video) return
    stopVideo(video)
    videos.delete(video)
  })
  pswp.on('close', () => {
    preloader.clear()
    for (const video of videos) stopVideo(video)
  })
  pswp.on('openingAnimationEnd', () => {
    if (disposed) pswp.destroy()
    else opened.value = true
  })
  pswp.on('change', () => {
    const load = deferred.get(pswp.currIndex)
    deferred.delete(pswp.currIndex)
    load?.()
    index.value = pswp.currIndex
    followStrip(true)
    // A video focused for its controls gives arrow keys to its player, and
    // must not keep them for a slide that is no longer shown.
    if (document.activeElement instanceof HTMLVideoElement)
      stage.value?.focus({ preventScroll: true })
    wantMore()
  })
  pswp.on('afterInit', () => {
    pswp.element?.removeAttribute('role')
    pswp.element?.removeAttribute('aria-modal')
  })
  // Resizing a slide during the opening animation lets the opener restore
  // stale zoom geometry, so a size learned meanwhile is applied afterwards.
  const pendingSlides = new Set<number>()
  function resizeSlide(index: number) {
    if (disposed) return
    if (pswp.opener.isOpening) {
      pendingSlides.add(index)
      return
    }
    for (const holder of pswp.mainScroll.itemHolders)
      if (holder.slide?.index === index) holder.slide.resize()
  }
  pswp.on('contentLoadImage', ({ content }) => {
    const image = content.element
    const id = list.value[content.index]?.id
    if (!(image instanceof HTMLImageElement) || !id) return
    const resolveSize = () => {
      if (disposed || !image.naturalWidth) return
      const known = naturalSizes.get(id)
      if (
        known?.width === image.naturalWidth &&
        known.height === image.naturalHeight
      )
        return
      naturalSizes.set(id, {
        width: image.naturalWidth,
        height: image.naturalHeight,
      })
      resizeSlide(content.index)
    }
    // Also covers lazy neighboring slides, whose loadComplete event is not
    // dispatched until they have a slide, and already-cached image responses.
    image.addEventListener('load', resolveSize, { once: true })
    queueMicrotask(() => {
      if (image.complete) resolveSize()
    })
  })
  pswp.on('openingAnimationEnd', () => {
    const indices = [...pendingSlides]
    pendingSlides.clear()
    for (const index of indices) resizeSlide(index)
  })
  pswp.on('destroy', () => {
    if (!disposed && !replaced.has(pswp)) emit('close')
  })
  pswp.init()
}
// Telegram's status bar and controls over black, as in fullscreen they lie
// over the viewer.
let restoreChrome = () => {}
onMounted(() => {
  if (!stage.value) return
  restoreChrome = darkHostChrome()
  opener =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  showSheet(dialog.value)
  stage.value.addEventListener('click', captionClick)
  dialog.value?.addEventListener('keydown', chord, true)
  // A sheet opened here gives focus back to what opened it, a menu item
  // gone by then: the viewer takes it, where the keys work. (Its close
  // event comes after that, so this is the last word.)
  dialog.value?.addEventListener(
    'close',
    (event) => {
      if (disposed || event.target === dialog.value) return
      const active = document.activeElement
      // Still on the sheet just closed, or out of the viewer.
      if (
        !active ||
        (event.target as Element).contains(active) ||
        !dialog.value?.contains(active)
      )
        stage.value?.focus({ preventScroll: true })
    },
    true,
  )
  // A tap anywhere but the menu and its button puts the menu away.
  dialog.value?.addEventListener(
    'pointerdown',
    (event) => {
      if (menuOpen.value && !(event.target as Element).closest('.menu, .more'))
        menuOpen.value = false
      // A click away from the player takes the arrow keys back from it.
      if (
        document.activeElement instanceof HTMLVideoElement &&
        !(event.target as Element).closest('video')
      )
        stage.value?.focus({ preventScroll: true })
    },
    true,
  )
  const el = stage.value
  measure(el)
  build(el, index.value, true)
  if (typeof ResizeObserver !== 'undefined') {
    // The stage follows the window, the host viewport and rotation; the bars
    // follow the text shown. Either one moves the free area.
    // Laying out again resizes what is observed (the bars follow the text
    // lines, the slides the bars), so it waits for the next frame: inside
    // the callback it ends the observer's loop with undelivered
    // notifications, which the browser reports as an error.
    resizeObserver = new ResizeObserver(() => {
      if (relayout || disposed) return
      relayout = requestAnimationFrame(() => {
        relayout = 0
        if (!disposed) photoSwipe?.updateSize(measure(el))
      })
    })
    resizeObserver.observe(el)
    if (topBar.value) resizeObserver.observe(topBar.value)
    if (bottomBar.value) resizeObserver.observe(bottomBar.value)
  }
  followStrip(false)
})
// Videos around the item shown get their beginning; the rest let go.
const preloader = new ViewerPreload()
watch(
  () => [list.value, index.value] as const,
  ([items, at]) => preloader.update(items, at),
  { immediate: true },
)
onBeforeUnmount(() => {
  restoreChrome()
  preloader.clear()
  disposed = true
  for (const video of videos) sources.get(video)?.stop()
  videos.clear()
  playing.value = undefined
  resizeObserver?.disconnect()
  cancelAnimationFrame(relayout)
  photoSwipe?.destroy()
  dialog.value?.close()
  document.body.style.overflow = previousOverflow
  if (opener?.isConnected) opener.focus({ preventScroll: true })
})
// More media than were given goes on, and so does what this viewer removed,
// which a page behind may no longer list; other media close it. Items are
// matched by id, their state taken as the page has it now.
watch(
  () => [props.assets, props.more] as const,
  ([next]) => {
    const given = new Map(next.map((asset) => [asset.id, asset]))
    const others = list.value.filter((asset) => !removedHere.has(asset.id))
    const rest = next.filter((asset) => !removedHere.has(asset.id))
    if (
      rest.length < others.length ||
      !others.every((asset, at) => asset.id === rest[at]!.id)
    ) {
      emit('close')
      return
    }
    const kept = [
      ...list.value.map((asset) => given.get(asset.id) ?? asset),
      ...rest.slice(others.length),
    ]
    // The same items, or more: their state may have changed (a restore,
    // its download done); a slide whose media did is built again.
    const changed = list.value.some(
      (asset, at) =>
        asset.state !== kept[at]!.state || asset.url !== kept[at]!.url,
    )
    list.value = kept
    if (changed && stage.value) {
      rebuild(stage.value)
      return
    }
    syncSlides()
    // A page without media of the kinds shown leaves the end as near as before.
    wantMore()
  },
)
// The capsule's round buttons: shaded while pressed or while their menu is open.
const BAR_BUTTON =
  'viewer-button aria-expanded:bg-white/16 not-disabled:active:(scale-90 bg-white/16) disabled:opacity-50'
</script>

<template>
  <dialog
    ref="viewer"
    class="viewer dark-theme text-white m-0 p-0 overscroll-contain border-0 bg-black max-w-[100vw] w-screen [color-scheme:dark] inset-0 fixed h-dvh max-h-dvh backdrop:bg-black open:block"
    :aria-label="isVideo ? '视频预览' : '图片预览'"
    @cancel.prevent="close"
    @close="emit('close')"
    @keydown="keydown"
  >
    <!-- The dialog's initial focus lands on the canvas, not the close button:
         opening by tap must not leave a focus ring sitting on "close". Tab
         still reaches the controls, and their rings stay visible. -->
    <div
      ref="stage"
      class="stage [touch-action:pan-y_pinch-zoom] inset-0 absolute overflow-hidden focus:outline-none"
      tabindex="-1"
      autofocus
    />

    <div
      ref="topBar"
      class="chrome chrome-top pb-3 pl-[calc(var(--app-inset-left)+0.875rem)] pr-[calc(var(--app-inset-right)+0.875rem)] pt-[calc(var(--app-inset-top)+0.75rem)] gap-3 grid grid-cols-[1fr_auto_1fr] pointer-events-none items-center inset-x-0 top-0 absolute"
    >
      <button
        type="button"
        class="glass viewer-button col-start-1 pointer-events-auto justify-self-start active:scale-90"
        :aria-label="isVideo ? '关闭视频' : '关闭图片'"
        @click="close"
      >
        <span class="i-lucide-x size-5.25" aria-hidden="true" />
      </button>
      <div
        class="middle flex gap-2 col-start-2 min-w-0 pointer-events-none items-center"
      >
        <p
          v-if="list.length > 1"
          class="counter glass text-[rgba(255,255,255,0.92)] tracking-[0.02em] font-semibold m-0 px-3.25 rounded-full flex min-h-8 pointer-events-none items-center tabular-nums text-13"
          role="status"
          aria-live="polite"
        >
          {{ Math.min(index + 1, list.length) }} / {{ list.length }}
        </p>
        <!-- Not saved here: a label of what it is, not a control. -->
        <p v-if="notSavedStatus.length" class="not-saved m-0 flex gap-1">
          <span
            v-for="label in notSavedStatus"
            :key="label"
            class="text-white px-1.5 py-0.25 rounded-md bg-black/60 whitespace-nowrap shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.24)] text-11"
            >{{ label }}</span
          >
        </p>
      </div>
      <!-- One capsule of icon buttons, as in the iOS toolbar. -->
      <div
        class="glass text-white p-0.75 rounded-full flex gap-0.5 col-start-3 pointer-events-auto items-center justify-self-end relative"
        role="toolbar"
        aria-label="操作"
      >
        <ViewerDetailButton
          v-if="selectedCollection"
          :href="collectionHref(selectedCollection)"
          :kind="detailKind"
          @navigate="emit('close')"
        />
        <ViewerQuality
          v-if="isVideo && playing && playing.state.value.choices.length > 1"
          :source="playing"
        />
        <button
          v-if="selected?.url"
          type="button"
          :class="BAR_BUTTON"
          :disabled="saving"
          :aria-label="saving ? '准备中…' : '下载'"
          :aria-busy="saving"
          :title="saving ? '准备中…' : '下载'"
          @click="save"
        >
          <span
            class="size-5.25"
            :class="saving ? 'i-lucide-ellipsis' : 'i-lucide-download'"
            aria-hidden="true"
          />
        </button>
        <button
          v-if="canRemove"
          type="button"
          class="more"
          :class="BAR_BUTTON"
          aria-label="更多"
          title="更多"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click="menuOpen = !menuOpen"
        >
          <span class="i-lucide-ellipsis size-5.25" aria-hidden="true" />
        </button>
        <ViewerRemoved
          v-if="selected && notSaved(selected)"
          :asset="selected"
          :collection="selectedCollection"
          :source="selectedSource"
        />
        <div
          v-if="menuOpen"
          class="menu viewer-menu min-w-44 right-0 top-[calc(100%+0.625rem)] absolute"
          role="menu"
          aria-label="更多"
        >
          <button
            type="button"
            role="menuitem"
            class="text-destructive px-3 viewer-menu-item gap-2.5"
            @click="askRemove"
          >
            <span class="i-lucide-trash-2 size-5.25" aria-hidden="true" />
            删除此媒体
          </button>
        </div>
      </div>
    </div>
    <p
      v-if="saveError"
      class="px-3.5 py-2.5 text-center rounded-xl bg-black/80 left-[calc(var(--app-inset-left)+0.875rem)] right-[calc(var(--app-inset-right)+0.875rem)] top-[calc(var(--app-inset-top)+4rem)] absolute"
      role="alert"
    >
      {{ saveError }}
    </p>

    <!-- Always in the page, so the room it leaves is always read: the strip of
         thumbnails when there are several items, else just the safe area. -->
    <div
      ref="bottomBar"
      class="chrome chrome-bottom pb-[calc(var(--app-inset-bottom)+0.5rem)] pl-[var(--app-inset-left)] pr-[var(--app-inset-right)] pt-2.5 bg-black/55 pointer-events-none inset-x-0 bottom-0 absolute"
    >
      <div
        v-if="list.length > 1"
        ref="strip"
        class="strip px-[calc(50%-1.125rem)] py-1 overscroll-x-contain flex gap-1 cursor-grab pointer-events-auto select-none [scrollbar-width:none] [touch-action:pan-x] overflow-x-auto snap-x snap-mandatory [&::-webkit-scrollbar]:hidden"
        role="group"
        aria-label="媒体缩略图"
        @scroll.passive="stripScrolled"
        @touchstart.passive="scrubFor()"
        @touchend.passive="scrubFor(300)"
        @touchcancel.passive="scrubFor(300)"
        @wheel.passive="scrubFor(300)"
        @pointerdown="dragStart"
        @pointermove="dragMove"
        @pointerup="dragEnd"
        @pointercancel="dragEnd"
      >
        <button
          v-for="(item, slot) in list"
          :key="item.id"
          type="button"
          class="thumb rounded-md bg-[#1c1c1e] flex-none h-12 w-9 [transition:opacity_200ms_ease] relative overflow-hidden snap-center focus-visible:outline-white after:(rounded-[inherit] pointer-events-none content-empty inset-0 absolute) disabled:cursor-default motion-reduce:transition-none"
          :class="[
            slot === index
              ? 'on opacity-100 after:shadow-[inset_0_0_0_2px_#fff,inset_0_0_0_3px_rgba(0,0,0,0.45)]'
              : 'opacity-55 after:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)]',
            { removed: isRemoved(item) },
          ]"
          :disabled="!opened"
          :aria-label="`第${slot + 1}项，共${list.length}项`"
          :aria-current="slot === index || undefined"
          @click="jump(slot)"
        >
          <MediaPreview :asset="item" thumbnail />
        </button>
      </div>
    </div>
    <!-- Off screen: captions are measured here before their slides exist. -->
    <div
      ref="measurer"
      class="invisible pointer-events-none inset-x-0 bottom-0 absolute"
      aria-hidden="true"
    />

    <MediaRemovalSheet
      v-if="selectedCollection && selected"
      :open="removing"
      :target="{ collection: selectedCollection, asset: selected.id }"
      title="删除此媒体？"
      @removed="removed"
      @cancel="keepMedia"
    />
  </dialog>
</template>

<style scoped>
/* The page's theme tokens, retinted for the viewer: `.dark-theme` sets the
   same variables, and a utility would only tie with it. Shared skeleton
   tokens, so loading never flashes light grey. */
.viewer {
  --fill: #1c1c1e;
  --card: #2c2c2e;
  --subtle: rgba(235, 235, 245, 0.6);
}

/* PhotoSwipe's DOM and the slides built into it. */
.stage :deep(.pswp) {
  position: absolute;
  z-index: 0;
}
.stage :deep(.pswp__img) {
  max-width: none;
  object-fit: contain;
  -webkit-touch-callout: default;
}
.stage :deep(.pswp__img--placeholder) {
  background: linear-gradient(100deg, #1c1c1e 25%, #2c2c2e 45%, #1c1c1e 65%);
  background-size: 240% 100%;
  animation: skeleton-shimmer 1.5s ease-in-out infinite;
}
.stage :deep(.pswp__preloader) {
  display: none;
}
.stage :deep(.pswp__error-msg) {
  color: var(--subtle);
  font-size: 0.875rem;
}

.stage :deep(.video-slide) {
  display: grid;
  /* A definite track: an auto one grows to the video's own height, so a clip
     taller than the slide would overflow it instead of being contained. */
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  color: var(--subtle);
}
.stage :deep(.more-slide) {
  width: 100%;
  height: 100%;
}
/* Removed, with nothing kept to show: a quiet box where it was. */
.stage :deep(.kept-box) {
  width: 100%;
  height: 100%;
  border-radius: 0.75rem;
  background: rgb(255 255 255 / 0.06);
}
.stage :deep(.video-slide video),
.stage :deep(.video-slide .kept-still) {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

/* The thumbnails' images are the preview component's own DOM. */
.thumb :deep(.media-preview) {
  height: 100%;
}
.thumb :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}
/* Media removed to save space shows by the thumbnail it kept, dimmed. */
.thumb.removed :deep(img) {
  filter: grayscale(1) brightness(0.7);
}

/* One glass family: a tinted pane, a specular top edge and a lifted shadow. */
.glass {
  background-color: rgba(18, 18, 20, 0.58);
  background-image: linear-gradient(
    to bottom,
    rgba(255, 255, 255, 0.14),
    rgba(255, 255, 255, 0.02) 48%,
    rgba(255, 255, 255, 0.08)
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.26),
    inset 0 0 0 0.5px rgba(255, 255, 255, 0.1),
    0 0.5rem 1.75rem rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(1.625rem) saturate(180%);
  -webkit-backdrop-filter: blur(1.625rem) saturate(180%);
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
@supports not (
  (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))
) {
  .glass {
    background-color: rgba(18, 18, 20, 0.86);
  }
}
</style>

<style>
/* The caption is built as DOM inside each slide, so scoped styles cannot
   reach it. */
.viewer .slide-caption {
  display: grid;
  gap: 0.25rem;
  justify-items: center;
  padding: 1.5rem calc(var(--app-inset-right) + 0.875rem) 0.5rem
    calc(var(--app-inset-left) + 0.875rem);
  color: #fff;
}
.viewer .pswp__item > .slide-caption {
  position: absolute;
  right: 0;
  bottom: var(--chrome-bottom, 0px);
  left: 0;
  z-index: 2;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.55), transparent);
}
.viewer .post-caption {
  display: flex;
  gap: 0.625rem;
  width: min(100%, 47.5rem);
  color: #fff;
  text-align: left;
  text-decoration: none;
  pointer-events: auto;
}
.viewer .caption-avatar {
  display: grid;
  place-items: center;
  align-self: start;
  flex-shrink: 0;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 50%;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.15);
}
.viewer .caption-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.viewer .caption-content {
  flex: 1;
  min-width: 0;
}
.viewer .caption-author {
  display: block;
  overflow: hidden;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.viewer .caption-author span {
  color: rgba(235, 235, 245, 0.6);
  font-weight: 400;
}
/* A few lines of the post, ended by an ellipsis; the post has the rest. The
   count follows the room left (see captionLines). */
.viewer .caption-body {
  display: -webkit-box;
  -webkit-line-clamp: var(--caption-lines, 3);
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin-top: 0.125rem;
  font-size: 0.875rem;
  line-height: 1.45;
}
.viewer .slide-caption .alt {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  max-width: 40rem;
  margin: 0;
  overflow: hidden;
  color: rgba(235, 235, 245, 0.78);
  font-size: 0.8125rem;
  line-height: 1.45;
  text-align: center;
  text-shadow: 0 0.0625rem 0.1875rem rgba(0, 0, 0, 0.55);
  pointer-events: auto;
}
/* In a short viewport the post's text is all there is room for. */
.viewer[data-lines='1'] .slide-caption .alt {
  display: none;
}
</style>
