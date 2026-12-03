import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { haptic } from '../haptics'
import { textSize } from '../text-size'
import TextSizeSlider from './TextSizeSlider.vue'

vi.mock('../haptics', () => ({ haptic: vi.fn() }))

let app: ReturnType<typeof createVaporApp>
let slider: HTMLInputElement

beforeEach(() => {
  textSize.value = 16
  vi.mocked(haptic).mockClear()
  const root = document.createElement('div')
  document.body.append(root)
  app = createVaporApp(TextSizeSlider)
  app.mount(root)
  slider = root.querySelector('input')!
})
afterEach(() => {
  app.unmount()
  document.body.replaceChildren()
  localStorage.clear()
})

const pointer = (type: string) =>
  slider.dispatchEvent(
    new MouseEvent(type, { bubbles: true, button: 0 }) as PointerEvent,
  )
async function move(step: number) {
  slider.value = String(step)
  slider.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
/** What the slider shows: its step, its text and the dots filled. */
const shown = () => [
  slider.value,
  slider.getAttribute('aria-valuetext'),
  document.querySelectorAll('i.bg-link').length,
]

it('follows a drag and applies the size on release', async () => {
  pointer('pointerdown')
  await move(8)
  await move(9)
  expect(shown()).toEqual(['9', '118.75%', 10])
  expect(textSize.value).toBe(16)
  expect(haptic).toHaveBeenCalledTimes(2)
  pointer('pointerup')
  slider.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  expect(textSize.value).toBe(19)
  expect(shown()).toEqual(['9', '118.75%', 10])
})

it('applies at once without a drag', async () => {
  await move(7)
  expect(textSize.value).toBe(17)
  expect(shown()).toEqual(['7', '106.25%', 8])
})

it('restores the step when the pointer is cancelled', async () => {
  pointer('pointerdown')
  await move(2)
  pointer('pointercancel')
  slider.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  expect(textSize.value).toBe(16)
  expect(shown()).toEqual(['6', '100%', 7])
})

it('restores the step on Escape and ignores the rest of the drag', async () => {
  pointer('pointerdown')
  await move(2)
  slider.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  )
  await nextTick()
  expect(shown()).toEqual(['6', '100%', 7])
  await move(3)
  pointer('pointerup')
  await nextTick()
  expect(textSize.value).toBe(16)
  expect(shown()).toEqual(['6', '100%', 7])
  // The next one is a drag of its own.
  pointer('pointerdown')
  await move(8)
  pointer('pointerup')
  expect(textSize.value).toBe(18)
})
