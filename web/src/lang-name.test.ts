import { expect, it } from 'vitest'
import { langName } from './lang-name'

it('names the common languages from its own list', () => {
  expect(['zh-Hans', 'zh-Hant', 'zh', 'ja', 'en', 'ko'].map(langName)).toEqual([
    '简体中文',
    '繁体中文',
    '中文',
    '日语',
    '英语',
    '韩语',
  ])
})

it("names the rest by the browser's names in Chinese", () => {
  expect(langName('nl')).toBe('荷兰语')
  expect(langName('uk')).toBe('乌克兰语')
})

it('shows a tag no list knows, or a malformed one, as it is', () => {
  expect(langName('qaa')).toBe('qaa')
  expect(langName('not a tag')).toBe('not a tag')
  expect(langName('')).toBe('')
})
