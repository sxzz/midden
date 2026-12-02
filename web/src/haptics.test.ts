import { afterEach, expect, it, vi } from 'vitest'
import {
  choiceFeedback,
  haptic,
  hapticsAvailable,
  hapticsEnabled,
} from './haptics'
import { fakeHost } from './testing/host'
import type { Host } from './host'

const telegram = vi.hoisted(() => ({ host: undefined as Host | undefined }))
vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
  host: () => telegram.host,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  telegram.host = undefined
  hapticsEnabled.value = true
})

function inTelegram(platform: string) {
  const native = {
    impactOccurred: vi.fn(),
    selectionChanged: vi.fn(),
    notificationOccurred: vi.fn(),
  }
  telegram.host = fakeHost({ platform, haptics: native })
  return native
}

it("uses Telegram's feedback on a phone, never the browser's", () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  const native = inTelegram('ios')
  expect(hapticsAvailable()).toBe(true)
  haptic('impact')
  haptic('selection')
  haptic('error')
  expect(native.impactOccurred).toHaveBeenCalledWith('medium')
  expect(native.selectionChanged).toHaveBeenCalledTimes(1)
  expect(native.notificationOccurred).toHaveBeenCalledWith('error')
  expect(vibrate).not.toHaveBeenCalled()
})

it('has none in Telegram on a computer', () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  const native = inTelegram('tdesktop')
  expect(hapticsAvailable()).toBe(false)
  haptic('selection')
  expect(native.selectionChanged).not.toHaveBeenCalled()
  expect(vibrate).not.toHaveBeenCalled()
})

it('pulses in a browser, and not at all once turned off', () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  haptic('selection')
  haptic('error')
  hapticsEnabled.value = false
  haptic('selection')
  expect(vibrate.mock.calls).toEqual([[8], [[20, 45, 20]]])
  vi.stubGlobal('navigator', {})
  hapticsEnabled.value = true
  expect(() => haptic('selection')).not.toThrow()
})

it('ticks for a switch and a segment, not for a checkbox or a lone radio', () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  document.body.innerHTML = `
    <input id="box" type="checkbox">
    <input id="switch" type="checkbox" role="switch">
    <input id="lone" type="radio" name="a">
    <div role="radiogroup"><input id="segment" type="radio" name="b"></div>`
  document.addEventListener('change', choiceFeedback)
  for (const id of ['box', 'switch', 'lone', 'segment'])
    document.querySelector<HTMLInputElement>(`#${id}`)!.click()
  document.removeEventListener('change', choiceFeedback)
  document.body.replaceChildren()
  expect(vibrate.mock.calls).toEqual([[8], [8]])
})

it("a failure's toast gives the error feedback", async () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  const { toastFailure, toastState } = await import('./composables/useToast')
  toastFailure(new Error('不行'))
  expect(vibrate.mock.calls).toEqual([[[20, 45, 20]]])
  expect(toastState.value?.text).toBeTruthy()
})
