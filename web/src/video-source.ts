// Which source a viewer's video plays from (docs/architecture.md「平台媒体」):
// the platform's rendition that fits the screen, or the one picked in the
// quality menu, switching to our saved file when the platform's errors or
// sends nothing for a few seconds. Switching keeps the playback position.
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

// The quality picked last, kept for the next video while the page is open.
let preferred: VideoMode = 'auto'

const screenNow = (): Screen => ({
  width: window.screen?.width || window.innerWidth,
  height: window.screen?.height || window.innerHeight,
  // eslint-disable-next-line baseline-js/use-baseline -- in every browser; Baseline lists it as limited for a Safari zoom quirk.
  ratio: window.devicePixelRatio || 1,
})

/** The source of one `<video>` in the viewer. */
export class VideoSource {
  readonly state = shallowRef<VideoState>({ choices: [], mode: preferred })
  readonly #video: HTMLVideoElement
  readonly #onFail: () => void
  readonly #screen: () => Screen
  #stall: ReturnType<typeof setTimeout> | undefined
  #running = false

  constructor(
    video: HTMLVideoElement,
    asset: Asset,
    options: {
      /** Nothing left to play: the platform's failed and ours is not saved. */
      onFail: () => void
      screen?: () => Screen
    },
  ) {
    this.#video = video
    this.#onFail = options.onFail
    this.#screen = options.screen ?? screenNow
    this.state.value = {
      choices: videoChoices(asset),
      mode: preferred,
    }
    // Media elements follow the page's referrer policy, which is
    // no-referrer; the attribute says so where browsers read it.
    video.setAttribute('referrerpolicy', 'no-referrer')
    video.addEventListener('error', () => this.#failed())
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
    if (!choice.saved) this.#stall = setTimeout(() => this.#failed(), STALL_MS)
  }

  #clearStall() {
    clearTimeout(this.#stall)
    this.#stall = undefined
  }

  /** The source in use failed: ours takes over, or nothing is left. */
  #failed() {
    if (!this.#running) return
    const active = this.state.value.active
    if (!active) return
    const next = fallbackSource(this.state.value.choices, active)
    if (next) this.#play(next, { keep: true, autoplay: true })
    else {
      this.#clearStall()
      this.#onFail()
    }
  }
}
