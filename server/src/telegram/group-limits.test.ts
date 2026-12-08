import { describe, expect, test } from 'vitest'
import { GroupLimits } from './group-limits.ts'

const MINUTE = 60_000

describe('group limits', () => {
  function limits() {
    const clock = { now: 0 }
    return { clock, limits: new GroupLimits(() => clock.now) }
  }
  const room = (l: GroupLimits, chat: string, member: number, link: string) =>
    l.room(chat, member, link, { exempt: false, repeat: true })

  test('five a group in five minutes, twenty in an hour', () => {
    const { clock, limits: l } = limits()
    // Members of their own, so that theirs are not what stops.
    for (let i = 0; i < 5; i++) l.count('g', i, `l${i}`, false)
    expect(room(l, 'g', 99, 'x')).toBe('busy')
    expect(room(l, 'other', 99, 'x')).toBe('ok')
    clock.now = 5 * MINUTE
    expect(room(l, 'g', 99, 'x')).toBe('ok')
    for (let i = 5; i < 20; i++) {
      clock.now += MINUTE + 1
      if (i % 5 === 0) clock.now += 5 * MINUTE
      l.count('g', i, `l${i}`, false)
    }
    clock.now += 5 * MINUTE
    expect(room(l, 'g', 99, 'x')).toBe('busy')
    clock.now = 60 * MINUTE + 1
    expect(room(l, 'g', 99, 'x')).toBe('ok')
  })

  test('five a member in ten minutes, in any group', () => {
    const { clock, limits: l } = limits()
    for (let i = 0; i < 5; i++) l.count(`g${i}`, 1, 'x', false)
    expect(room(l, 'g9', 1, 'y')).toBe('busy')
    expect(room(l, 'g9', 2, 'y')).toBe('ok')
    clock.now = 10 * MINUTE - 1
    expect(room(l, 'g9', 1, 'y')).toBe('busy')
    clock.now = 10 * MINUTE
    expect(room(l, 'g9', 1, 'y')).toBe('ok')
  })

  test('a link previewed in a group is passed over there for a day; the admin is neither stopped nor counted', () => {
    const { clock, limits: l } = limits()
    l.count('g', 1, 'x', false)
    expect(room(l, 'g', 2, 'x')).toBe('seen')
    expect(room(l, 'h', 2, 'x')).toBe('ok')
    expect(l.room('g', 2, 'x', { exempt: false, repeat: false })).toBe('ok')
    expect(l.room('g', 2, 'x', { exempt: true, repeat: true })).toBe('ok')
    // The admin's preview is seen, not counted.
    for (let i = 0; i < 10; i++) l.count('a', 7, `l${i}`, true)
    expect(room(l, 'a', 2, 'l1')).toBe('seen')
    expect(room(l, 'a', 2, 'new')).toBe('ok')
    clock.now = 24 * 60 * MINUTE
    expect(room(l, 'g', 2, 'x')).toBe('ok')
  })

  test('a group become a supergroup keeps its counts and links', () => {
    const { limits: l } = limits()
    for (let i = 0; i < 5; i++) l.count('old', i, `l${i}`, false)
    l.move('old', 'new')
    expect(room(l, 'new', 99, 'x')).toBe('busy')
    expect(room(l, 'old', 99, 'x')).toBe('ok')
    expect(l.room('new', 99, 'l1', { exempt: false, repeat: true })).toBe(
      'seen',
    )
  })
})
