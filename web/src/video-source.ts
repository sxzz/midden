// Which source a viewer's video plays from (platform media in docs/architecture.md):
// our saved file by default (the highest quality), the platform's rendition
// that fits the screen when the visitor saves data, or the one picked in
// the quality menu. A source that errors or sends nothing for a few seconds
// gives way to the other side (ours to the platform's largest, the
// platform's to ours). Switching keeps the playback position.
import { shallowRef } from 'vue'
import {
  chooseSource,
  fallbackSource,
  videoChoices,
  type Screen,
  type VideoChoice,
  type VideoMode,
} from './platform-media'
import type { Asset } from './api'

/** How long a platform source may send nothing before ours takes over. */
export const STALL_MS = 5000

export interface VideoState {
  choices: VideoChoice[]
  mode: VideoMode
  active?: VideoChoice
}

interface Connection {
  saveData?: boolean
  effectiveType?: string
}

/**
 * Whether the visitor saves data (their browser's Data Saver, or a slow
 * connection): auto then plays the platform's rendition that fits the
 * screen instead of our full-quality file. Browsers that do not say (Safari)
 * take the usual default.
 */
export function savesData(
  connection = (globalThis.navigator as { connection?: Connection } | undefined)
    ?.connection,
): boolean {
  if (!connection) return false
  return (
    connection.saveData === true ||
    ['slow-2g', '2g', '3g'].includes(connection.effectiveType ?? '')
  )
}

// The quality picked in the menu, kept for the next video while the page
// is open; until then the default.
let preferred: VideoMode | undefined
const defaultMode = (): VideoMode =>
  preferred ?? (savesData() ? 'auto' : 'saved')
/** Forget the quality picked (tests start from the default). */
export function forgetPreference(): void {
  preferred = undefined
}

const screenNow = (): Screen => ({
  width: window.screen?.width || window.innerWidth,
  height: window.screen?.height || window.innerHeight,
  // eslint-disable-next-line baseline-js/use-baseline -- in every browser; Baseline lists it as limited for a Safari zoom quirk.
  ratio: window.devicePixelRatio || 1,
})

/**
 * The source a video starts from, as its VideoSource would pick it now:
 * what the viewer preloads the beginning of (`viewer-preload.ts`).
 */
export function startSource(
  asset: Asset,
  screen: () => Screen = screenNow,
): VideoChoice | undefined {
  return chooseSource(videoChoices(asset), defaultMode(), screen())
}

/** The source of one `<video>` in the viewer. */
export class VideoSource {
  readonly state = shallowRef<VideoState>({ choices: [], mode: 'saved' })
  readonly #video: HTMLVideoElement
  readonly #onFail: () => void
  readonly #screen: () => Screen
  #stall: ReturnType<typeof setTimeout> | undefined
  #running = false
  /** Sources that failed here, by key: never gone back to on their own. */
  readonly #failedKeys = new Set<string>()

  constructor(
    video: HTMLVideoElement,
    asset: Asset,
    options: {
      /** Nothing left to play: every source failed. */
      onFail: () => void
      screen?: () => Screen
    },
  ) {
    this.#video = video
    this.#onFail = options.onFail
    this.#screen = options.screen ?? screenNow
    this.state.value = {
      choices: videoChoices(asset),
      mode: defaultMode(),
    }
    // Media elements follow the page's referrer policy, which is
    // no-referrer; the attribute says so where browsers read it.
    video.setAttribute('referrerpolicy', 'no-referrer')
    video.addEventListener('error', () => this.#failed(true))
    video.addEventListener('loadeddata', () => this.#clearStall())
  }

  /** The slide is shown: play from the source for the mode. */
  start(): void {
    if (this.#running) return
    this.#running = true
    this.#play(this.state.value.active ?? this.#pick(), { autoplay: true })
  }

  /** The slide is gone: the request ends, the source picked stays. */
  stop(): void {
    this.#running = false
    this.#clearStall()
    const video = this.#video
    video.pause()
    if (!video.hasAttribute('src')) return
    // Dropping the source and loading again is what ends the request.
    video.removeAttribute('src')
    video.load()
  }

  /** The quality menu picked `mode`: play from it where the video is. */
  select(mode: VideoMode): void {
    preferred = mode
    // Picked again: worth another try.
    this.#failedKeys.clear()
    const next = chooseSource(this.state.value.choices, mode, this.#screen())
    this.state.value = { ...this.state.value, mode }
    if (!next || next === this.state.value.active) return
    this.#play(next, { keep: true })
  }

  #pick(): VideoChoice | undefined {
    return chooseSource(
      this.state.value.choices,
      this.state.value.mode,
      this.#screen(),
    )
  }

  #play(
    choice: VideoChoice | undefined,
    { keep = false, autoplay = false } = {},
  ) {
    this.#clearStall()
    if (!choice) {
      this.#onFail()
      return
    }
    const video = this.#video
    const time = keep ? video.currentTime : 0
    const playing = keep ? !video.paused : autoplay
    this.state.value = { ...this.state.value, active: choice }
    if (video.getAttribute('src') !== choice.url) {
      video.src = choice.url
      if (time > 0)
        video.addEventListener(
          'loadedmetadata',
          () => {
            video.currentTime = time
          },
          { once: true },
        )
    }
    if (playing) void video.play().catch(() => {})
    this.#stall = setTimeout(() => this.#failed(false), STALL_MS)
  }

  #clearStall() {
    clearTimeout(this.#stall)
    this.#stall = undefined
  }

  /**
   * The source in use errored, or sent nothing in time: the other side
   * takes over where it was. One that errors with the other side tried
   * (or none here, as for removed media) goes on to the platform's next
   * size, so the menu stays while any can play. With nothing left, an
   * error is the end; a slow source is waited for.
   */
  #failed(error: boolean) {
    if (!this.#running) return
    const active = this.state.value.active
    if (!active) return
    this.#failedKeys.add(active.key)
    const { choices } = this.state.value
    const next =
      fallbackSource(choices, active, this.#failedKeys) ??
      (error
        ? choices.find(
            (choice) => !choice.saved && !this.#failedKeys.has(choice.key),
          )
        : undefined)
    if (next) this.#play(next, { keep: true, autoplay: true })
    else {
      this.#clearStall()
      if (error) this.#onFail()
    }
  }
}
