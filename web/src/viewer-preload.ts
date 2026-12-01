// The viewer readies the items around the one shown (platform media in
// docs/architecture.md): two before and two after. Images are PhotoSwipe's own
// `preload`; a video gets the beginning of the source it would start from
// (ours by default, else the platform's) and its poster, so it starts at
// once. Nothing here decides or reports what plays: a preload that fails is
// only a preload. A visitor saving data gets none.
import { mediaKind, posterSource } from './platform-media'
import { savesData, startSource } from './video-source'
import type { Asset } from './api'

/** How far around the item shown the viewer reaches. */
export const PRELOAD_SPAN = 2
/** How much of a video's beginning is fetched: a few seconds of most clips. */
export const VIDEO_HEAD_BYTES = 1.5 * 1024 * 1024

interface Held {
  abort: AbortController
  poster?: HTMLImageElement
}

/** The video preloads of one viewer, kept to the window around the item shown. */
export class ViewerPreload {
  readonly #held = new Map<string, Held>()

  /** Items `index ± PRELOAD_SPAN` of `list` are readied; the rest let go. */
  update(list: readonly Asset[], index: number): void {
    if (savesData()) {
      this.clear()
      return
    }
    const near = new Set<string>()
    for (
      let at = Math.max(0, index - PRELOAD_SPAN);
      at <= Math.min(list.length - 1, index + PRELOAD_SPAN);
      at++
    )
      near.add(list[at]!.id)
    for (const [id, held] of this.#held)
      if (!near.has(id)) this.#release(id, held)
    for (const [at, asset] of list.entries()) {
      // The item shown loads itself; one readied before keeps what it has.
      if (at === index || !near.has(asset.id) || this.#held.has(asset.id))
        continue
      if (mediaKind(asset) === 'video') this.#video(asset)
    }
  }

  /** Every preload let go: the viewer closed. */
  clear(): void {
    for (const [id, held] of this.#held) this.#release(id, held)
  }

  #video(asset: Asset) {
    const source = startSource(asset)
    if (!source) return
    const held: Held = { abort: new AbortController() }
    this.#held.set(asset.id, held)
    // A range of the start, as the player itself asks for one, left in the
    // browser's cache, which may serve the player from it. Its outcome is
    // of no interest here.
    fetch(source.url, {
      headers: { Range: `bytes=0-${VIDEO_HEAD_BYTES - 1}` },
      signal: held.abort.signal,
      referrerPolicy: 'no-referrer',
      priority: 'low',
    })
      .then((response) => response.arrayBuffer())
      .catch(() => {})
    const poster = posterSource(asset).src
    if (!poster) {
      return
    }

    held.poster = new Image()
    held.poster.referrerPolicy = 'no-referrer'
    held.poster.src = poster
  }

  #release(id: string, held: Held) {
    held.abort.abort()
    if (held.poster) held.poster.src = ''
    this.#held.delete(id)
  }
}
