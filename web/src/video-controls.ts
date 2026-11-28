/**
 * Where a browser draws a `<video controls>` element's native control bars,
 * so a finger that lands on one is left to it (a scrub on the progress bar is
 * not a swipe). Both engines lay their bars over the element's box, whatever
 * part of it `object-fit` leaves the picture in, at fixed heights:
 *
 * - Chromium (desktop and Android share Blink's media controls): a button row
 *   of 48px (`-internal-media-controls-button-panel`) above a timeline of 24px
 *   (`-webkit-media-controls-timeline`), flush with the element's bottom edge;
 *   nothing along the top. Read from the controls' shadow DOM over CDP in
 *   Chromium 155 at 390×844, 320×568, 844×390 and 1280×800; e2e/video-viewer
 *   checks the numbers against the browser it runs in.
 * - WebKit (Safari, and every browser on iOS and iPadOS): the bottom bar is
 *   `--inline-controls-bar-height` (31px) tall, `--inline-controls-inside-
 *   margin` (6px) above the bottom edge; the top-left (fullscreen, picture in
 *   picture) and top-right (mute) bars sit 6px from the top, 19px tall on iOS
 *   (`.media-controls.inline.ios > .controls-bar.top-left/.top-right`) and
 *   the full 31px on macOS. The bars are laid out in the size of the element's
 *   content box (`MediaController._updateControlsSize`). Source:
 *   WebKit/Source/WebCore/Modules/modern-media-controls (media-controls.css,
 *   ios-inline-media-controls.css, inline-media-controls.js,
 *   media/media-controller.js), as of commit eaebfd17 (2026-11-21).
 *
 * Bands are read against the element's box at the moment of the press, so
 * they follow resizing and rotation.
 */
export type ControlsLayout = 'chromium' | 'webkit-ios' | 'webkit-mac' | 'other'

/** A control bar, placed against the element's top or bottom edge. */
interface Band {
  edge: 'top' | 'bottom'
  /** Distance of the band's near side from the edge. */
  inset: number
  height: number
}

const CHROMIUM: Band[] = [{ edge: 'bottom', inset: 0, height: 48 + 24 }]
const WEBKIT_BOTTOM: Band = { edge: 'bottom', inset: 6, height: 31 }
const LAYOUTS: Record<ControlsLayout, Band[]> = {
  chromium: CHROMIUM,
  'webkit-ios': [WEBKIT_BOTTOM, { edge: 'top', inset: 6, height: 19 }],
  'webkit-mac': [WEBKIT_BOTTOM, { edge: 'top', inset: 6, height: 31 }],
  // Another engine (Firefox): what either of the known ones would cover.
  other: [...CHROMIUM, { edge: 'top', inset: 6, height: 31 }],
}

/** Room around each bar for a finger that lands a little off it. */
export const TOUCH_MARGIN = 8

const IOS = /iPhone|iPad|iPod/
const MAC = /Macintosh/
const CHROMIUM_UA = /Chrome\/|Chromium\//
const FIREFOX = /Firefox\//
const SAFARI = /AppleWebKit\/.*Safari\//

/** Which engine draws the controls, from the user agent. */
export function controlsLayout(
  userAgent: string,
  maxTouchPoints: number,
): ControlsLayout {
  // Every browser on iOS is WebKit; iPadOS presents itself as a Mac with touch.
  if (IOS.test(userAgent) || (MAC.test(userAgent) && maxTouchPoints > 1))
    return 'webkit-ios'
  if (CHROMIUM_UA.test(userAgent)) return 'chromium'
  if (FIREFOX.test(userAgent)) return 'other'
  if (SAFARI.test(userAgent)) return 'webkit-mac'
  return 'other'
}

/**
 * The spans of the element's height (`[top, bottom]`, page coordinates) taken
 * by its control bars, each widened by the touch margin and kept inside it.
 */
export function controlBands(
  element: { y: number; height: number },
  layout: ControlsLayout,
): [number, number][] {
  const top = element.y
  const bottom = element.y + element.height
  return LAYOUTS[layout].map((band) => {
    const [from, to] =
      band.edge === 'top'
        ? [top + band.inset, top + band.inset + band.height]
        : [bottom - band.inset - band.height, bottom - band.inset]
    return [
      Math.max(top, from - TOUCH_MARGIN),
      Math.min(bottom, to + TOUCH_MARGIN),
    ]
  })
}

/** Whether a press at `y` lands on (or just by) one of the control bars. */
export function onVideoControls(
  y: number,
  element: { y: number; height: number },
  layout: ControlsLayout,
) {
  return controlBands(element, layout).some(
    ([from, to]) => y >= from && y <= to,
  )
}
