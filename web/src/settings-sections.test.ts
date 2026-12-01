import { expect, it } from 'vitest'
import { searchSettings, shownSections } from './settings-sections'

it('Appearance names Haptics only where the device has it', () => {
  const hint = (haptics: boolean) =>
    shownSections(true, haptics).find((s) => s.value === 'interface')?.hint
  expect(hint(true)).toBe('字号与触感反馈。')
  expect(hint(false)).toBe('字号。')
  expect(searchSettings('触感', shownSections(true, false)).sections).toEqual(
    [],
  )
})
