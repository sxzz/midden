import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { detectLang, langMatches, MIN_LETTERS, THRESHOLD } from './detect.ts'
import { chineseScript, cleanText, hanCounts } from './text.ts'

interface Sample {
  bucket: string
  kind: 'post' | 'bio'
  /** ISO 639-1 (`zh-Hans`, `zh-Hant`, `zh` for either), `und` for none. */
  lang: string
  /** Also right for mixed text. */
  also?: string[]
  text: string
}

// Synthetic look-alikes of the archive's posts and bios (the real ones are
// other people's, so they stay out of the repository); docs/architecture.md
// ("Language") has how it was built and what the detectors scored.
const SAMPLE: Sample[] = JSON.parse(
  readFileSync(new URL('testdata/sample.json', import.meta.url), 'utf8'),
)

/** Of the sample's text with no language, how many get one anyway. */
const JUNK_WITH_LANGUAGE = 1

const base = (lang: string) => (lang.startsWith('zh') ? 'zh' : lang)

/** Whether `got` is right: by language, or `strict`ly with the script. */
function right(got: string | null, sample: Sample, strict: boolean) {
  const want = [sample.lang, ...(sample.also ?? [])]
  const g = got ?? 'und'
  return strict
    ? want.some((w) => w === g || (w === 'zh' && g.startsWith('zh')))
    : want.map(base).includes(base(g))
}

describe('detectLang', () => {
  test('on the labelled sample: as accurate as reported', () => {
    const results = SAMPLE.map((s) => ({ s, got: detectLang(s.text).lang }))
    const score = (strict: boolean) =>
      results.filter(({ s, got }) => right(got, s, strict)).length
    // 98.6% by language and 97.2% with the Chinese script, of 363.
    expect(SAMPLE).toHaveLength(363)
    expect(score(false)).toBeGreaterThanOrEqual(358)
    expect(score(true)).toBeGreaterThanOrEqual(352)
    // Text with no language in it is seldom given one.
    const junk = results.filter(({ s }) => s.lang === 'und' && !s.also)
    expect(junk.filter(({ got }) => got !== null).length).toBeLessThanOrEqual(
      JUNK_WITH_LANGUAGE,
    )
  })

  test('scripts first: kana, Hangul, Han characters by their forms', () => {
    expect(detectLang('今日は猫の日です')).toMatchObject({ lang: 'ja' })
    expect(detectLang('鏡音レン')).toMatchObject({ lang: 'ja' })
    expect(detectLang('오늘 날씨가 좋네요')).toMatchObject({ lang: 'ko' })
    expect(detectLang('今天天气很好')).toMatchObject({ lang: 'zh-Hans' })
    expect(detectLang('今天天氣很好')).toMatchObject({ lang: 'zh-Hant' })
    // Neither simplified nor traditional by any character.
    expect(detectLang('好耶')).toMatchObject({ lang: 'zh' })
    // A borrowed の or a kaomoji's ノ does not make Chinese Japanese.
    expect(detectLang('我の猫今天很可爱很可爱')).toMatchObject({
      lang: 'zh-Hans',
    })
    expect(detectLang('和老师一起去了箱根！♬(ノ゜∇゜)ノ♩')).toMatchObject({
      lang: 'zh-Hans',
    })
    // Kanji forms only Japanese writes.
    expect(detectLang('駅前広場')).toMatchObject({ lang: 'ja' })
    // Some English in Japanese, some Japanese in English.
    expect(detectLang('今日はReactのuseEffectでハマった')).toMatchObject({
      lang: 'ja',
    })
    expect(
      detectLang('I went to Akihabara today and bought so many things 秋葉原'),
    ).toMatchObject({ lang: 'en' })
  })

  test('the model for the rest, from its threshold', () => {
    const en = detectLang('Thank you all so much for coming tonight!!')
    expect(en.lang).toBe('en')
    expect(en.confidence).toBeGreaterThanOrEqual(THRESHOLD)
    expect(detectLang('Hoy por fin terminé el dibujo')).toMatchObject({
      lang: 'es',
    })
    expect(detectLang('Привет, как дела?')).toMatchObject({ lang: 'ru' })
    // Below the threshold: no language, with how sure the model was.
    const unsure = detectLang('new art')
    expect(unsure.lang).toBeNull()
    expect(unsure.confidence).toBeGreaterThan(0)
    expect(unsure.confidence).toBeLessThan(THRESHOLD)
  })

  test('nothing for too little text', () => {
    expect('lol'.length).toBeLessThan(MIN_LETTERS)
    for (const text of [
      '',
      null,
      'lol',
      '好',
      '안녕',
      '12:34',
      '(´・ω・｀)',
      '🎉🎉 https://a.test @alice #tag',
      '#鏡音リン #鏡音レン',
      'https://t.co/abc @bob',
    ])
      expect(detectLang(text)).toEqual({ lang: null, confidence: 0 })
  })
})

describe('Han characters alone', () => {
  test('shinjitai Chinese writes the same are no sign of Japanese', () => {
    // 突 (U+7A81) is Chinese too; only the glyph differs.
    expect(detectLang('突然下起了大雨 伞被吹跑了')).toMatchObject({
      lang: 'zh-Hans',
    })
    expect(detectLang('突然下起了大雨 我笑死了')).toMatchObject({ lang: 'zh' })
    for (const text of ['郎才女貌', '墨西哥卷饼', '翻墙', '这个研究的概念'])
      expect(detectLang(text).lang, text).toMatch(/^zh/)
  })

  test('kana-less Japanese: by its forms only', () => {
    // Forms only Japanese writes (発, 駅, 売, 予).
    for (const text of [
      '東京大学合格発表',
      '新宿駅',
      '本日発売',
      '会場限定販売',
    ])
      expect(detectLang(text), text).toMatchObject({ lang: 'ja' })
    // With no such form it reads as Chinese: the model would call these
    // Japanese, but it calls short plain Chinese Japanese just as surely
    // (0.9 and more), which is far more common in an archive.
    for (const text of ['国会議事堂前', '宮崎駿監督最新作'])
      expect(detectLang(text).lang, text).toMatch(/^zh/)
    for (const text of ['好想泡温泉'])
      expect(detectLang(text).lang, text).toMatch(/^zh/)
    // A Japanese place name in a Chinese sentence still reads Japanese
    // when nothing else says Chinese.
    expect(detectLang('我在新宿駅等你')).toMatchObject({ lang: 'ja' })
  })

  test('traditional Chinese the model takes for Japanese stays Chinese', () => {
    // The model says ja (0.84) but 點 and 關 are Chinese only.
    expect(detectLang('郵局幾點關門')).toMatchObject({ lang: 'zh-Hant' })
    for (const text of [
      '今天天氣真好，出去走走',
      '這個研究的概念',
      '謝謝大家的支持',
    ])
      expect(detectLang(text), text).toMatchObject({ lang: 'zh-Hant' })
  })

  test('counts: simplified, traditional, Japanese-only, Chinese-only', () => {
    // 国 and 会 are simplified and Japanese alike, 議 traditional and
    // Japanese alike.
    expect(hanCounts('国会議事堂')).toEqual({
      hans: 2,
      hant: 1,
      japanese: 0,
      chinese: 0,
    })
    expect(hanCounts('这个駅')).toEqual({
      hans: 2,
      hant: 0,
      japanese: 1,
      chinese: 2,
    })
    expect(chineseScript('臺灣好熱')).toBe('zh-Hant')
    expect(chineseScript('台湾好热')).toBe('zh-Hans')
    expect(chineseScript('好耶')).toBe('zh')
  })
})

test('cleanText: no links, handles, hashtags, emoji or extra space', () => {
  expect(
    cleanText(
      '新曲🎉🎉 https://youtu.be/x  @alice mail me@a.test\n\n#ボカロ ＃日本 🇯🇵 ok',
    ),
  ).toBe('新曲 mail ok')
})

test('langMatches: a language takes its scripts', () => {
  expect(langMatches('zh-Hant', 'zh')).toBe(true)
  expect(langMatches('zh', 'zh')).toBe(true)
  expect(langMatches('zh', 'zh-Hant')).toBe(false)
  expect(langMatches('zh-Hans', 'zh-Hant')).toBe(false)
})
