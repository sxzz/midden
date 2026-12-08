import { describe, expect, test } from 'vitest'
import {
  avToBv,
  bvToAv,
  parsePartId,
  resolveTarget,
  shortLink,
} from './resolve.ts'

// Made-up av numbers; their BV ids follow from the algorithm.
const AV = 2_222_222_222_222_222n
const BV = avToBv(AV)
const VIDEO = `https://www.bilibili.com/video/${BV}`

describe('av and BV ids', () => {
  test('map one to the other both ways', () => {
    expect(BV).toBe('BV1zFQEcuiWa')
    expect(bvToAv(BV)).toBe(AV)
    for (const av of [1n, 271_828n, 3_141_592_653n, (1n << 51n) - 1n])
      expect(bvToAv(avToBv(av))).toBe(av)
  })
})

describe('resolveTarget', () => {
  test('a video is its first part, whatever the link adds', () => {
    for (const url of [
      VIDEO,
      `${VIDEO}/`,
      `${VIDEO}?spm_id_from=333.1007&vd_source=abc`,
      `${VIDEO}?p=1`,
      `https://bilibili.com/video/${BV}`,
      `https://m.bilibili.com/video/${BV}`,
      `https://www.bilibili.com/s/video/${BV}`,
      `https://www.bilibilibb.com/video/${BV}`,
      `https://www.bilibili.com/video/av${AV}`,
      `https://www.bilibili.com/video/bv${BV.slice(2)}`,
      `https://player.bilibili.com/player.html?bvid=${BV}`,
      `https://player.bilibili.com/player.html?aid=${AV}&cid=1`,
      `https://b23.tv/${BV}`,
      `https://b23.tv/av${AV}`,
    ])
      expect(resolveTarget(url), url).toMatchObject({
        url: VIDEO,
        platform: 'bilibili',
        kind: 'post',
        externalId: BV,
        collection: false,
      })
  })

  test('each later part is its own target', () => {
    expect(resolveTarget(`${VIDEO}/?p=3&share_source=copy`)).toMatchObject({
      url: `${VIDEO}?p=3`,
      externalId: `${BV}_p3`,
    })
    expect(parsePartId(`${BV}_p3`)).toEqual({ bvid: BV, part: 3 })
    expect(parsePartId(BV)).toEqual({ bvid: BV, part: 1 })
    // The first part has one id only.
    expect(() => parsePartId(`${BV}_p1`)).toThrow('目标标识无效')
    for (const p of ['0', '-1', 'x', '100000'])
      expect(() => resolveTarget(`${VIDEO}?p=${p}`)).toThrow('不支持')
  })

  test('an account is its space, by its number', () => {
    for (const url of [
      'https://space.bilibili.com/42',
      'https://space.bilibili.com/42/video?tid=0',
      'https://m.bilibili.com/space/42',
    ])
      expect(resolveTarget(url), url).toMatchObject({
        url: 'https://space.bilibili.com/42',
        kind: 'profile',
        externalId: '42',
        collection: false,
        refreshOnSubmit: true,
      })
  })

  test('refuses series, films, courses and anything else', () => {
    expect(() =>
      resolveTarget('https://www.bilibili.com/bangumi/play/ep1'),
    ).toThrow('暂不支持番剧')
    for (const url of [
      'https://www.bilibili.com/',
      'https://www.bilibili.com/video/BV1000000000',
      'https://www.bilibili.com/video/av0',
      'https://b23.tv/AbCdEf1',
      `https://evil.test/video/${BV}`,
      `http://user@www.bilibili.com/video/${BV}`,
      'https://space.bilibili.com/me',
    ])
      expect(() => resolveTarget(url), url).toThrow('不支持')
  })
})

describe('shortLink', () => {
  test('a code only asking reads, in its normal form', () => {
    expect(shortLink('https://b23.tv/AbCdEf1')).toBe('https://b23.tv/AbCdEf1')
    expect(shortLink('http://b23.tv/AbCdEf1/?share=1')).toBe(
      'https://b23.tv/AbCdEf1',
    )
    expect(shortLink('https://bili2233.cn/AbCdEf1')).toBe(
      'https://bili2233.cn/AbCdEf1',
    )
    // The mirror's codes are b23.tv's.
    expect(shortLink('https://b23bb.tv/AbCdEf1')).toBe('https://b23.tv/AbCdEf1')
  })

  test('not a link that names its video, or any other', () => {
    expect(shortLink(`https://b23.tv/${BV}`)).toBeUndefined()
    expect(shortLink(VIDEO)).toBeUndefined()
    expect(shortLink('https://b23.tv/')).toBeUndefined()
    expect(shortLink('https://fake.test/AbCdEf1')).toBeUndefined()
  })
})
