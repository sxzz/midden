import { describe, expect, test } from 'vitest'
import {
  controlBands,
  controlsLayout,
  onVideoControls,
  TOUCH_MARGIN,
} from './video-controls'

// The viewer's free area on a 390×844 phone: the video element fills it.
const element = { y: 74, height: 675 }
const bottom = element.y + element.height

describe('controlsLayout', () => {
  test.each([
    [
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
      0,
      'chromium',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
      0,
      'chromium',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
      5,
      'webkit-ios',
    ],
    // Chrome on iOS is WebKit underneath.
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/155.0.0.0 Mobile/15E148 Safari/604.1',
      5,
      'webkit-ios',
    ],
    // iPadOS asks for desktop sites as a Mac, but has touch.
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      5,
      'webkit-ios',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      0,
      'webkit-mac',
    ],
    [
      'Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0',
      5,
      'other',
    ],
  ])('%s', (userAgent, touches, layout) => {
    expect(controlsLayout(userAgent, touches)).toBe(layout)
  })
})

describe('controlBands', () => {
  test("Chromium: its 48px buttons and 24px timeline at the element's foot", () => {
    expect(controlBands(element, 'chromium')).toEqual([
      [bottom - 72 - TOUCH_MARGIN, bottom],
    ])
  })
  test('iOS: the 31px bar 6px up, and the 19px top bars 6px down', () => {
    expect(controlBands(element, 'webkit-ios')).toEqual([
      [bottom - 37 - TOUCH_MARGIN, bottom],
      [element.y, element.y + 25 + TOUCH_MARGIN],
    ])
  })
  test('macOS: the top bars are as tall as the bottom one', () => {
    expect(controlBands(element, 'webkit-mac')[1]).toEqual([
      element.y,
      element.y + 37 + TOUCH_MARGIN,
    ])
  })
  test('follow the element when it changes size', () => {
    const turned = { y: 74, height: 221 }
    expect(controlBands(turned, 'chromium')).toEqual([[215, 295]])
  })
})

describe('onVideoControls', () => {
  test('the middle of the video is free for a swipe', () => {
    for (const layout of ['chromium', 'webkit-ios', 'webkit-mac'] as const)
      expect(onVideoControls(element.y + 300, element, layout)).toBe(false)
  })
  test('the timeline, and a finger just above the bar, are the controls', () => {
    expect(onVideoControls(bottom - 12, element, 'chromium')).toBe(true)
    expect(onVideoControls(bottom - 72 - 6, element, 'chromium')).toBe(true)
  })
  test('past the margin is free again', () => {
    expect(onVideoControls(bottom - 72 - 9, element, 'chromium')).toBe(false)
    expect(onVideoControls(bottom - 37 - 9, element, 'webkit-ios')).toBe(false)
    expect(onVideoControls(element.y + 34, element, 'webkit-ios')).toBe(false)
  })
  test('Chromium draws nothing along the top', () => {
    expect(onVideoControls(element.y + 10, element, 'chromium')).toBe(false)
  })
})
