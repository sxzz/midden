import { expect, it } from 'vitest'
import { composing } from './composing'

it('tells keys an input method takes from the page’s', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
  expect(composing(key({ key: 'Enter', isComposing: true }))).toBe(true)
  // Safari's Enter that commits the text.
  expect(composing(key({ key: 'Enter', keyCode: 229 }))).toBe(true)
  expect(composing(key({ key: 'Enter', keyCode: 13 }))).toBe(false)
  expect(composing(key({ key: 'ArrowDown' }))).toBe(false)
})
