import { describe, expect, it } from 'vitest'
import {
  clockTime,
  duration,
  isoTime,
  longDay,
  longTime,
  relativeTime,
  shortDay,
  shortTime,
  timeTitle,
  toDate,
  zoneName,
} from './time'

// Local times, so every case holds in whatever zone the tests run in.
const NOW = new Date(2026, 10, 29, 3, 29, 12)
const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
  new Date(y, m, d, h, min, s)
const SECOND = 1000
const MINUTE = 60 * SECOND

describe('shortDay', () => {
  it('names today, yesterday and tomorrow, around midnight too', () => {
    expect(shortDay(local(2026, 10, 29, 0, 0, 0), NOW)).toBe('今天')
    expect(shortDay(local(2026, 10, 29, 23, 59, 59), NOW)).toBe('今天')
    expect(shortDay(local(2026, 10, 28, 23, 59, 59), NOW)).toBe('昨天')
    expect(shortDay(local(2026, 10, 28, 0, 0, 0), NOW)).toBe('昨天')
    expect(shortDay(local(2026, 10, 30, 0, 0, 0), NOW)).toBe('明天')
    expect(shortDay(local(2026, 10, 27, 23, 59), NOW)).toBe('11-27')
    expect(shortDay(local(2026, 11, 1), NOW)).toBe('12-01')
  })

  it('writes MM-DD this year and YYYY-MM-DD in another', () => {
    expect(shortDay(local(2026, 0, 5), NOW)).toBe('01-05')
    expect(shortDay(local(2025, 10, 27), NOW)).toBe('2025-11-27')
    expect(shortDay(local(2027, 2, 2), NOW)).toBe('2027-03-02')
  })

  it('counts yesterday and tomorrow across a year change', () => {
    const newYear = local(2027, 0, 1, 0, 10)
    expect(shortDay(local(2026, 11, 31, 23, 50), newYear)).toBe('昨天')
    expect(shortDay(local(2026, 11, 30, 12), newYear)).toBe('2026-12-30')
    const eve = local(2026, 11, 31, 23, 50)
    expect(shortDay(local(2027, 0, 1, 0, 10), eve)).toBe('明天')
    expect(shortDay(local(2027, 0, 2), eve)).toBe('2027-01-02')
  })

  it('reads a bare calendar day as that day, not as UTC midnight', () => {
    expect(shortDay('2026-11-29', NOW)).toBe('今天')
    expect(shortDay('2026-11-26', NOW)).toBe('11-26')
    expect(toDate('2026-11-26')?.getDate()).toBe(26)
  })

  it('says nothing for a missing or unreadable time', () => {
    expect(shortDay(undefined, NOW)).toBe('')
    expect(shortDay('', NOW)).toBe('')
    expect(shortDay('not a time', NOW)).toBe('')
  })
})

describe('clockTime', () => {
  it('is 24-hour, padded, with seconds only when asked', () => {
    expect(clockTime(local(2026, 10, 29, 3, 5, 9))).toBe('03:05')
    expect(clockTime(local(2026, 10, 29, 23, 10, 0))).toBe('23:10')
    expect(clockTime(local(2026, 10, 29, 3, 5, 9), true)).toBe('03:05:09')
    expect(clockTime(local(2026, 10, 29, 0, 0, 0), true)).toBe('00:00:00')
  })
})

describe('relativeTime', () => {
  const at = (ms: number) => new Date(+NOW + ms)

  it('counts seconds, then minutes, past and future', () => {
    expect(relativeTime(at(-12 * SECOND), NOW)).toBe('12秒前')
    expect(relativeTime(at(12 * SECOND), NOW)).toBe('12秒后')
    expect(relativeTime(at(0), NOW)).toBe('1秒前')
    expect(relativeTime(at(-59 * SECOND), NOW)).toBe('59秒前')
    expect(relativeTime(at(-MINUTE), NOW)).toBe('1分钟前')
    expect(relativeTime(at(3 * MINUTE + 50 * SECOND), NOW)).toBe('3分钟后')
  })

  it('stops at ten minutes either way', () => {
    expect(relativeTime(at(-10 * MINUTE + 1), NOW)).toBe('9分钟前')
    expect(relativeTime(at(10 * MINUTE - 1), NOW)).toBe('9分钟后')
    expect(relativeTime(at(-10 * MINUTE), NOW)).toBeUndefined()
    expect(relativeTime(at(10 * MINUTE), NOW)).toBeUndefined()
  })
})

describe('shortTime', () => {
  it('is relative within ten minutes, the clock beyond', () => {
    expect(shortTime(new Date(+NOW - 3 * MINUTE), { now: NOW })).toBe('3分钟前')
    expect(shortTime(new Date(+NOW + 9 * MINUTE), { now: NOW })).toBe('9分钟后')
    expect(shortTime(new Date(+NOW - 10 * MINUTE), { now: NOW })).toBe('03:19')
    expect(shortTime(new Date(+NOW + 10 * MINUTE), { now: NOW })).toBe('03:39')
  })

  it('writes only the clock today, and the day before it otherwise', () => {
    expect(shortTime(local(2026, 10, 29, 0, 0), { now: NOW })).toBe('00:00')
    expect(shortTime(local(2026, 10, 29, 23, 59), { now: NOW })).toBe('23:59')
    expect(
      shortTime(local(2026, 10, 29, 1, 2, 3), { now: NOW, seconds: true }),
    ).toBe('01:02:03')
    // A day standing alone still names today.
    expect(shortDay(local(2026, 10, 29, 1, 2), NOW)).toBe('今天')
  })

  it('puts no space after a Chinese day and one between numbers', () => {
    expect(shortTime(local(2026, 10, 28, 23, 10), { now: NOW })).toBe(
      '昨天23:10',
    )
    expect(shortTime(local(2026, 10, 30, 2, 1), { now: NOW })).toBe('明天02:01')
    expect(shortTime(local(2026, 10, 27, 3, 29), { now: NOW })).toBe(
      '11-27 03:29',
    )
    expect(shortTime(local(2025, 10, 27, 3, 29), { now: NOW })).toBe(
      '2025-11-27 03:29',
    )
  })

  it('shows seconds where asked, and the clock alone under a day heading', () => {
    const at = local(2026, 10, 27, 20, 15, 3)
    expect(shortTime(at, { now: NOW, seconds: true })).toBe('11-27 20:15:03')
    expect(shortTime(at, { now: NOW, day: false })).toBe('20:15')
    expect(shortTime(at, { now: NOW, day: false, seconds: true })).toBe(
      '20:15:03',
    )
    // Within ten minutes it is relative, heading or not.
    expect(
      shortTime(new Date(+NOW - 5 * SECOND), { now: NOW, day: false }),
    ).toBe('5秒前')
  })

  it('takes ISO strings and epoch ms as the API sends them', () => {
    const at = local(2026, 10, 28, 23, 10)
    expect(shortTime(at.toISOString(), { now: NOW })).toBe('昨天23:10')
    expect(shortTime(+at, { now: NOW })).toBe('昨天23:10')
    expect(shortTime(null, { now: NOW })).toBe('')
  })
})

describe('long form', () => {
  const at = local(2026, 10, 29, 3, 29, 12)

  it('writes the date and 24-hour time in full', () => {
    expect(longTime(at)).toBe('2026年11月29日 03:29:12')
    expect(longTime(local(2026, 0, 5, 23, 0, 0))).toBe('2026年1月5日 23:00:00')
    expect(longDay(at)).toBe('2026年11月29日')
    expect(longTime(undefined)).toBe('')
  })

  it('adds the zone in the title, after the time', () => {
    const zone = zoneName(at)
    expect(zone).toMatch(/^GMT(?:[+-]\d{1,2}(?::\d{2})?)?$/)
    expect(timeTitle(at)).toBe(`2026年11月29日 03:29:12 ${zone}`)
    expect(timeTitle('2026-11-29', true)).toBe('2026年11月29日')
  })
})

it('never names a weekday', () => {
  const week = Array.from({ length: 7 }, (_, i) => local(2026, 10, 23 + i, 12))
  for (const at of week)
    for (const text of [
      shortDay(at, NOW),
      shortTime(at, { now: NOW }),
      longTime(at),
      longDay(at),
      timeTitle(at),
    ])
      expect(text).not.toMatch(/星期|周[一二三四五六日天]|礼拜/)
})

it('gives <time> its ISO value, a calendar day as is', () => {
  const at = new Date(Date.UTC(2026, 10, 28, 18, 29, 12))
  expect(isoTime(at)).toBe('2026-11-28T18:29:12.000Z')
  expect(isoTime(+at)).toBe('2026-11-28T18:29:12.000Z')
  expect(isoTime('2026-11-28T18:29:12Z')).toBe('2026-11-28T18:29:12Z')
  expect(isoTime('2026-11-29T03:29:12+09:00')).toBe('2026-11-29T03:29:12+09:00')
  // Without a zone it is local time: written out in UTC.
  expect(isoTime('2026-11-29T03:29:12')).toBe(
    new Date(2026, 10, 29, 3, 29, 12).toISOString(),
  )
  expect(isoTime('2026-11-28')).toBe('2026-11-28')
  expect(isoTime('nope')).toBe('')
})

describe('duration', () => {
  it('says the two largest units, rounded down', () => {
    const HOUR = 60 * MINUTE
    const DAY = 24 * HOUR
    expect(duration(6 * DAY + 23 * HOUR + 5 * MINUTE)).toBe('6天23小时')
    expect(duration(2 * DAY + 30 * MINUTE)).toBe('2天')
    expect(duration(2 * HOUR + 5 * MINUTE)).toBe('2小时5分钟')
    expect(duration(3 * HOUR)).toBe('3小时')
    expect(duration(45 * MINUTE + 10 * SECOND)).toBe('45分钟')
    expect(duration(20 * SECOND)).toBe('不到1分钟')
  })

  it('counts seconds when asked', () => {
    expect(duration(3 * MINUTE + 12 * SECOND, true)).toBe('3分12秒')
    expect(duration(3 * MINUTE, true)).toBe('3分钟')
    expect(duration(45 * SECOND, true)).toBe('45秒')
    expect(duration(400, true)).toBe('不到1秒')
    expect(duration(0, true)).toBe('不到1秒')
  })
})
