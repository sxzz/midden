import { afterEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('style')
  vi.resetModules()
})

it("sizes the root in percent of the browser's default, nothing at the standard step", async () => {
  const { applyTextSize, textSize } = await import('./text-size')
  applyTextSize()
  const root = document.documentElement
  expect(root.style.getPropertyValue('--text-scale')).toBe('')
  textSize.value = 18
  await nextTick()
  expect(root.style.getPropertyValue('--text-scale')).toBe('112.5%')
  expect(localStorage.getItem('midden.textSize')).toBe('18')
  textSize.value = 16
  await nextTick()
  expect(root.style.getPropertyValue('--text-scale')).toBe('')
  expect(localStorage.getItem('midden.textSize')).toBeNull()
})

it('starts at the stored step, and at the standard one for anything else', async () => {
  localStorage.setItem('midden.textSize', '15')
  expect((await import('./text-size')).textSize.value).toBe(15)
  vi.resetModules()
  localStorage.setItem('midden.textSize', '9')
  const { textSize } = await import('./text-size')
  expect(textSize.value).toBe(16)
  textSize.value = 30
  expect(textSize.value).toBe(16)
})
