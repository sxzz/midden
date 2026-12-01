import { computed, shallowRef } from 'vue'
import { host, miniApp } from './host'

/**
 * The feedback the app gives, and only here:
 * - `selection`: a choice changed (a switch, a segment, a page tab, a step
 *   of text size) or multi-select began;
 * - `impact`: a gesture crossed the point where letting go acts (the edge
 *   swipe back);
 * - `success`, `error`: how something sent came out (a sheet's submission,
 *   links sent to Captures); `error` also for any action that failed.
 * Nothing for cancelling, closing, ordinary buttons, a sheet opening, or a
 * deletion done.
 */
type Feedback = 'selection' | 'impact' | 'success' | 'error'

/** Haptics in Settings: on unless turned off in this browser. */
const KEY = 'midden.hapticsOff'
function read() {
  try {
    return localStorage.getItem(KEY) !== '1'
  } catch {
    return true
  }
}
const stored = shallowRef(read())
export const hapticsEnabled = computed({
  get: () => stored.value,
  set(on: boolean) {
    stored.value = on
    try {
      if (on) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, '1')
    } catch {
      // Storage can be off; the choice then lasts until the page reloads.
    }
  },
})

/** Telegram's own haptics, on a phone (Bot API 6.1); elsewhere they do nothing. */
function telegramHaptics() {
  const tg = miniApp('6.1')
  return tg?.platform === 'ios' || tg?.platform === 'android'
    ? tg.HapticFeedback
    : undefined
}

/**
 * Whether this device can give feedback at all: Telegram on a phone, or a
 * touch browser that can vibrate (Android's; desktop Chrome has the method
 * but no motor, iOS Safari neither). Settings offers the switch only here.
 */
export function hapticsAvailable() {
  if (host()?.initData) return !!telegramHaptics()
  return 'vibrate' in navigator && matchMedia('(pointer: coarse)').matches
}

// A browser sets the strength itself; the pulse's length tells them apart.
const pulses = { selection: 8, impact: 16, success: 14, error: [20, 45, 20] }

export function haptic(kind: Feedback) {
  if (!hapticsEnabled.value) return
  if (host()?.initData) {
    const native = telegramHaptics()
    if (kind === 'selection') native?.selectionChanged()
    else if (kind === 'impact') native?.impactOccurred('medium')
    else native?.notificationOccurred(kind)
    return
  }
  // eslint-disable-next-line baseline-js/use-baseline -- Optional feedback on devices with a vibration motor.
  navigator.vibrate?.(pulses[kind])
}

/**
 * A switch turned (`input[role=switch]`) or a segment chosen (a radio of a
 * `radiogroup`, as SegmentedControl's), as iOS's give a tick: listen to
 * `change` on the document. It bubbles there after the control's own
 * handler, so turning haptics itself on already ticks and turning it off
 * does not.
 */
export function choiceFeedback(event: Event) {
  if (
    event.target instanceof HTMLInputElement &&
    event.target.matches(
      'input[type="checkbox"][role="switch"], [role="radiogroup"] input[type="radio"]',
    )
  )
    haptic('selection')
}
