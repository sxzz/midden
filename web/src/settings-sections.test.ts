import { expect, it } from 'vitest'
import { searchSettings, shownSections } from './settings-sections'

it('gives a line only where the name alone does not say it', () => {
  const hints = Object.fromEntries(
    shownSections(true).map((s) => [s.value, s.hint]),
  )
  expect(hints).toEqual({
    account: undefined,
    login: undefined,
    tokens: '脚本与AI代理读写收藏用的令牌。',
    shares: '公开分享的收藏夹、账号和动态：链接、自定义地址与取消公开。',
    admin: undefined,
    interface: undefined,
    about: undefined,
  })
})

it('searches names and the lines there are', () => {
  expect(
    searchSettings('界面', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['interface'])
  expect(
    searchSettings('ai', shownSections(true)).sections.map((s) => s.value),
  ).toEqual(['tokens'])
  expect(
    searchSettings('心跳', shownSections(true)).entries.map(
      (e) => e.entry.value,
    ),
  ).toEqual(['backup'])
})

it('finds a section by what it holds, Haptics only where the device has it', () => {
  const found = (query: string, haptics = true) =>
    searchSettings(query, shownSections(true, haptics)).sections.map(
      (s) => s.value,
    )
  expect(found('昵称')).toEqual(['account'])
  expect(found('通行密钥')).toEqual(['login'])
  expect(found('telegram')).toEqual(['login'])
  expect(found('字号')).toEqual(['interface'])
  expect(found('源代码')).toEqual(['about'])
  expect(found('触感')).toEqual(['interface'])
  expect(found('触感', false)).toEqual([])
  expect(found('字号', false)).toEqual(['interface'])
})
