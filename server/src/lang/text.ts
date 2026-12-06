// What language detection reads of a text before any model sees it: the
// text without links, mentions, hashtags and emoji, and the scripts it is
// written in. Japanese and Korean are told by their scripts alone (kana,
// Hangul), which no statistical model beats; for text written only in Han
// characters, what its characters say (below) and the model decide
// between Chinese and Japanese (detect.ts), and Chinese is told simplified
// or traditional by the characters only one of them writes.

// The web app type-checks this file through the API types without the
// server's own declarations, so it is referenced here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./opencc-js.d.ts" />
import STCharacters from 'opencc-js/dict/STCharacters'
import TSCharacters from 'opencc-js/dict/TSCharacters'
import { JAPANESE, JAPANESE_ONLY } from './han.generated.ts'

const URL =
  /\b(?:https?:\/\/|www\.)[^\s<>"'`()（）「」『』【】〈〉《》、。，！？…]+/giu
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu
const MENTION = /(?<![\w@])[@＠]\w+/gu
// A hashtag runs to the end of its word: letters (the katakana long vowel
// mark among them), marks, digits, `_` and the katakana middle dot, as X
// counts them.
const HASHTAG = /(?<![\p{L}\p{M}\p{Nd}_&/])[#＃][\p{L}\p{M}\p{Nd}_・]+/gu
// Emoji with their modifiers, joiners, variation selectors and keycaps;
// digits and `#` are emoji components too, so those are matched only as
// part of a keycap. The joiner and selectors stand outside the class,
// where they would read as one joined character.
const EMOJI =
  // eslint-disable-next-line regexp/prefer-character-class
  /(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}]|\u{200D}|\u{FE0E}|\u{FE0F}|\u{20E3})+/gu
const SPACE = /\s+/gu

/** The text as the detector reads it: no links, handles, tags or emoji. */
export function cleanText(text: string): string {
  return text
    .normalize('NFKC')
    .replaceAll(URL, ' ')
    .replaceAll(EMAIL, ' ')
    .replaceAll(MENTION, ' ')
    .replaceAll(HASHTAG, ' ')
    .replaceAll(EMOJI, ' ')
    .replaceAll(SPACE, ' ')
    .trim()
}

// The model splits words at spaces only, so `much!!` would be a word it has
// never seen; nor does case tell it much.
const NOT_WORD = /[^\p{L}\p{M}\p{N}'’]+/gu
const CJK_CHAR = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]+/gu

/**
 * The text as the model reads it: words in lower case between single
 * spaces. Without `cjk`, CJK and Hangul characters are left out, for text
 * mostly in another script: a 日 in `EN/日` would otherwise outweigh the
 * English around it.
 */
export function modelText(text: string, cjk = true): string {
  const words = text.toLowerCase().replaceAll(NOT_WORD, ' ')
  return (cjk ? words : words.replaceAll(CJK_CHAR, ' '))
    .replaceAll(SPACE, ' ')
    .trim()
}

export interface Scripts {
  kana: number
  han: number
  hangul: number
  /** Letters of any other script (Latin, Cyrillic, ...). */
  other: number
}

const KANA = /[\p{sc=Hiragana}\p{sc=Katakana}]/u
const HAN = /\p{sc=Han}/u
const HANGUL = /\p{sc=Hangul}/u
const LETTER = /\p{L}/u

/** How many letters of each script a (cleaned) text has. */
export function countScripts(text: string): Scripts {
  const counts: Scripts = { kana: 0, han: 0, hangul: 0, other: 0 }
  for (const char of text) {
    if (KANA.test(char)) counts.kana++
    else if (HAN.test(char)) counts.han++
    else if (HANGUL.test(char)) counts.hangul++
    else if (LETTER.test(char)) counts.other++
  }
  return counts
}

/**
 * One CJK character carries about as much as a few Latin letters (a Hangul
 * syllable is two or three of its letters), so scripts are compared by
 * these weights.
 */
export const CJK_WEIGHT = 3
export const HANGUL_WEIGHT = 2

/** The letters of a text, weighted as above. */
export const weightOf = (s: Scripts) =>
  (s.kana + s.han) * CJK_WEIGHT + s.hangul * HANGUL_WEIGHT + s.other

/**
 * What the scripts alone say: `ja` for kana among the Han characters, `ko`
 * for Hangul, `han` for Han characters with (almost) no kana, all when that
 * script outweighs the rest; undefined when another script does, for the
 * model to decide.
 */
export function scriptRule(s: Scripts): 'ja' | 'ko' | 'han' | undefined {
  const cjk = (s.kana + s.han) * CJK_WEIGHT
  const hangul = s.hangul * HANGUL_WEIGHT
  if (hangul > 0 && hangul >= cjk && hangul >= s.other) return 'ko'
  if (cjk > 0 && cjk >= s.other) {
    // Japanese writes kana between its kanji; Chinese may borrow a の, and
    // a kaomoji brings a ノ.
    return s.kana > 0 && s.kana >= (s.kana + s.han) * 0.2 ? 'ja' : 'han'
  }
  return undefined
}

// What the Han characters of a text say, from data rather than lists kept
// by hand: OpenCC's character tables tell simplified from traditional
// Chinese, and the kanji sets generated from Unihan (`han.generated.ts`,
// see `generate.ts`) tell forms only Japanese writes (駅, 気, 図) and
// characters only Chinese writes (们, 這, 关). The sets are built on first
// use, so read threads, which import this module through the query
// compiler, never build them.
interface HanTables {
  hans: Set<string>
  hant: Set<string>
  japaneseOnly: Set<string>
  japanese: Set<string>
}
let tables: HanTables | undefined

// A table is `key value…|key value…`; a character that maps to itself
// among others (台 → 臺 檯 颱 台) is written by both and says nothing.
function converted(table: string): Set<string> {
  const keys = new Set<string>()
  for (const entry of table.split('|')) {
    const [key, ...values] = entry.split(' ')
    if (key && [...key].length === 1 && !values.includes(key)) keys.add(key)
  }
  return keys
}

function hanTables(): HanTables {
  if (tables) return tables
  const toTraditional = converted(STCharacters)
  const toSimplified = converted(TSCharacters)
  tables = {
    hans: new Set([...toTraditional].filter((c) => !toSimplified.has(c))),
    hant: new Set([...toSimplified].filter((c) => !toTraditional.has(c))),
    japaneseOnly: new Set(JAPANESE_ONLY),
    japanese: new Set(JAPANESE),
  }
  return tables
}

export interface HanCounts {
  /** Characters only simplified Chinese writes. */
  hans: number
  /** Characters only traditional Chinese writes. */
  hant: number
  /** Forms only Japanese writes. */
  japanese: number
  /** Simplified or traditional characters Japanese does not write. */
  chinese: number
}

export function hanCounts(text: string): HanCounts {
  const t = hanTables()
  const counts: HanCounts = { hans: 0, hant: 0, japanese: 0, chinese: 0 }
  for (const char of text) {
    if (t.japaneseOnly.has(char)) counts.japanese++
    else if (t.hans.has(char)) counts.hans++
    else if (t.hant.has(char)) counts.hant++
    else continue
    if (!t.japanese.has(char) && (t.hans.has(char) || t.hant.has(char)))
      counts.chinese++
  }
  return counts
}

/** Whether the forms only Japanese writes outnumber the Chinese ones. */
export const japaneseForms = (c: HanCounts) =>
  c.japanese > 0 && c.japanese >= c.chinese

/**
 * A Chinese text's script: `zh-Hans` or `zh-Hant` by which characters it
 * has more of, `zh` when it has none of either.
 */
export function chineseScript(text: string): 'zh-Hans' | 'zh-Hant' | 'zh' {
  const { hans, hant } = hanCounts(text)
  if (hans > hant) return 'zh-Hans'
  if (hant > hans) return 'zh-Hant'
  return 'zh'
}

/** A Chinese text told simplified or traditional; other languages as given. */
export function withScript(lang: string, text: string): string {
  return lang === 'zh' ? chineseScript(text) : lang
}
