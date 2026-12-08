import { expect, it } from 'vitest'
import { searchSettings, shownSections } from './settings-sections'

it('gives a line only where the name alone does not say it', () => {
  const hints = Object.fromEntries(
    shownSections(true).map((s) => [s.value, s.hint]),
  )
  expect(hints).toEqual({
    interface: undefined,
    account: undefined,
    login: undefined,
    tokens: '脚本与AI代理读写收藏用的令牌。',
    about: undefined,
    shares: '公开分享的收藏夹、账号和动态：链接、自定义地址与取消公开。',
    users: '邀请、撤销与备注',
    origins: '可以打开网页、用通行密钥登录的地址',
    storage: '媒体、原始响应与数据库占用的空间',
    jobs: '队列、暂停与限流',
    backup: 'Litestream的复制与心跳',
    telegram: '采集频道所用的应用，内联模式的存图频道，预览群组',
  })
})

it('lists everyone’s sections, then the admin’s, all on the first level', () => {
  const admin = (s: { admin?: boolean }) => !!s.admin
  expect(shownSections(true).map(admin)).toEqual([
    ...Array.from({ length: 5 }).fill(false),
    ...Array.from({ length: 7 }).fill(true),
  ])
  expect(shownSections(false).some(admin)).toBe(false)
  // Only Login Methods still has an entry.
  expect(
    shownSections(true)
      .filter((s) => s.entries)
      .map((s) => s.value),
  ).toEqual(['login'])
})

it('searches names and the lines there are', () => {
  expect(
    searchSettings('界面', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['interface'])
  expect(
    searchSettings('ai', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['tokens'])
  expect(
    searchSettings('心跳', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['backup'])
  expect(
    searchSettings('设备', shownSections(true)).entries.map(
      (e) => e.entry.value,
    ),
  ).toEqual(['sessions'])
  // A group's heading finds the group; 「管理」 is the admin's alone.
  expect(
    searchSettings('管理', shownSections(true)).sections.map((s) => s.value),
  ).toEqual([
    'shares',
    'users',
    'origins',
    'storage',
    'jobs',
    'backup',
    'telegram',
  ])
  expect(searchSettings('管理', shownSections(false)).sections).toEqual([])
  expect(
    searchSettings('通用', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['interface', 'account', 'login', 'tokens', 'about'])
})

it('finds a section by what it holds, Haptics only where the device has it', () => {
  const found = (query: string, haptics = true) =>
    searchSettings(query, shownSections(true, haptics)).sections.map(
      (s) => s.value,
    )
  expect(found('昵称')).toEqual(['account'])
  expect(found('通行密钥')).toEqual(['login', 'origins'])
  expect(found('telegram')).toEqual(['login', 'telegram'])
  expect(found('存图')).toEqual(['telegram'])
  expect(found('字号')).toEqual(['interface'])
  expect(found('源代码')).toEqual(['about'])
  expect(found('触感')).toEqual(['interface'])
  expect(found('触感', false)).toEqual([])
  expect(found('字号', false)).toEqual(['interface'])
})
