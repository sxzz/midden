import { describe, expect, it } from 'vitest'
import {
  expiryAfter,
  fromLocalInput,
  localInput,
  remaining,
  usageBars,
} from './tokens'

const NOW = Date.parse('2026-11-26T12:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const at = (ms: number) => new Date(NOW + ms).toISOString()

describe('API tokens', () => {
  it('says how long a token has left, in its two largest units', () => {
    expect(remaining(at(6 * DAY + 3 * HOUR + 5 * MINUTE), NOW)).toBe('6天3小时')
    expect(remaining(at(2 * DAY + 30 * MINUTE), NOW)).toBe('2天')
    expect(remaining(at(5 * HOUR + 20 * MINUTE), NOW)).toBe('5小时20分钟')
    expect(remaining(at(45 * MINUTE + 10_000), NOW)).toBe('45分钟')
    expect(remaining(at(20_000), NOW)).toBe('不到1分钟')
    expect(remaining(at(0), NOW)).toBe('已过期')
    expect(remaining(at(-DAY), NOW)).toBe('已过期')
  })

  it('says what follows the expiry: what is left, or that it has passed', () => {
    expect(expiryAfter({ expires_at: null }, NOW)).toBe('永不过期')
    expect(expiryAfter({ expires_at: at(DAY) }, NOW)).toBe('过期 · 剩1天')
    expect(expiryAfter({ expires_at: at(-HOUR) }, NOW)).toBe('已过期')
  })

  it('fills and reads the date-time field in local time', () => {
    const local = localInput(new Date(2026, 10, 26, 9, 5, 30))
    expect(local).toBe('2026-11-26T09:05')
    expect(fromLocalInput(local)).toBe(
      new Date(2026, 10, 26, 9, 5).toISOString(),
    )
    expect(fromLocalInput('')).toBeUndefined()
    expect(fromLocalInput('not a time')).toBeUndefined()
  })

  it('scales days to the busiest one', () => {
    expect(
      usageBars([
        { day: '2026-11-25', count: 0 },
        { day: '2026-11-26', count: 4 },
        { day: '2026-11-27', count: 2 },
      ]).map((d) => d.share),
    ).toEqual([0, 1, 0.5])
    expect(usageBars([{ day: '2026-11-26', count: 0 }])[0]!.share).toBe(0)
  })
})
