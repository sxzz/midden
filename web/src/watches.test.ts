import { expect, test } from 'vitest'
import {
  everyText,
  fitCount,
  lastRunStatus,
  nextRunText,
  watchSummary,
  watchTitle,
} from './watches'
import type { Watch } from './api'

const watch = (patch: Partial<Watch> = {}): Watch => ({
  id: 'w',
  target: 'collection',
  target_id: 'c',
  handle: 'cat',
  url: 'https://x.com/cat',
  every: { count: 1, unit: 'day' },
  time_zone: 'Asia/Tokyo',
  options: {
    posts: 'latest',
    count: 100,
    media_only: false,
    include_shared: true,
    capture_references: true,
    relations: false,
  },
  enabled: true,
  next_run_at: '2026-11-27T01:05:00',
  created_at: '2026-11-20T00:00:00',
  ...patch,
})

const now = new Date('2026-11-26T12:00:00')

test('a watch says what, how often and with what', () => {
  expect(watchTitle(watch())).toBe('@cat')
  expect(
    watchTitle(watch({ target: 'folder', name: '猫', url: undefined })),
  ).toBe('收藏夹「猫」')
  expect(watchSummary(watch())).toBe('每天 · 最新100条')
  expect(
    watchSummary(
      watch({
        every: { count: 6, unit: 'hour' },
        options: {
          ...watch().options,
          posts: 'until_existing',
          relations: true,
        },
      }),
    ),
  ).toBe('每6小时 · 抓到已有数据为止 · 抓关系网')
  expect(
    watchSummary(
      watch({
        target: 'folder',
        every: { count: 1, unit: 'week' },
        options: { ...watch().options, capture_references: false },
      }),
    ),
  ).toBe('每周 · 不抓原帖')
})

test('an interval reads as said: one of a unit, or a number of them', () => {
  expect(
    (
      [
        [1, 'hour'],
        [6, 'hour'],
        [30, 'minute'],
        [1, 'day'],
        [3, 'day'],
        [1, 'week'],
        [2, 'week'],
        [1, 'month'],
        [3, 'month'],
        [1, 'year'],
        [2, 'year'],
      ] as const
    ).map(([count, unit]) => everyText({ count, unit })),
  ).toEqual([
    '每小时',
    '每6小时',
    '每30分钟',
    '每天',
    '每3天',
    '每周',
    '每2周',
    '每月',
    '每3个月',
    '每年',
    '每2年',
  ])
})

test('a typed count is made one the server takes', () => {
  expect(fitCount(0, 'day')).toBe(1)
  expect(fitCount(2.6, 'week')).toBe(3)
  expect(fitCount(5000, 'hour')).toBe(1000)
  expect(fitCount(NaN, 'month')).toBe(1)
  // At least 5 minutes.
  expect(fitCount(1, 'minute')).toBe(5)
  expect(fitCount(15, 'minute')).toBe(15)
})

test('its next and last run', () => {
  expect(nextRunText(watch(), now)).toBe('下次明天01:05')
  expect(nextRunText(watch({ enabled: false }), now)).toBe('已关闭')
  const run = {
    id: 'u',
    state: 'queued',
    done: false,
    created_at: '2026-11-26T01:05:00',
  }
  // The page puts the run's <time> before its status.
  expect(lastRunStatus(run).label).toBe('正在更新')
  expect(lastRunStatus({ ...run, paused: true }).label).toBe('已暂停')
  expect(lastRunStatus({ ...run, state: 'complete', done: true }).label).toBe(
    '已完成',
  )
})
