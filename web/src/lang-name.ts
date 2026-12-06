// A language tag (`catalog.lang`, BCP 47) by its Chinese name, for the
// record's facts. The languages the archive mostly holds are named here, so
// they read the same in every browser (`zh-Hant` is 繁体中文, not one
// engine's 中文（繁体）); the rest are the browser's names.

const NAMES: Record<string, string> = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁体中文',
  zh: '中文',
  ja: '日语',
  en: '英语',
  ko: '韩语',
  es: '西班牙语',
  fr: '法语',
  de: '德语',
  pt: '葡萄牙语',
  it: '意大利语',
  ru: '俄语',
  ar: '阿拉伯语',
  th: '泰语',
  vi: '越南语',
  id: '印尼语',
  tr: '土耳其语',
}

let names: Intl.DisplayNames | null | undefined
function displayNames() {
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames('zh-Hans', { type: 'language' })
    } catch {
      names = null
    }
  }
  return names
}

/**
 * The language's name in Chinese; the tag itself when neither list knows it
 * (the browser answers an unknown tag with the tag, and a malformed one
 * throws).
 */
export function langName(tag: string): string {
  const named = NAMES[tag]
  if (named) return named
  try {
    const name = displayNames()?.of(tag)
    if (name && name.toLowerCase() !== tag.toLowerCase()) return name
  } catch {
    // Not a well-formed tag: shown as it is.
  }
  return tag
}
