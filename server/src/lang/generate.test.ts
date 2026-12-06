import { Buffer } from 'node:buffer'
import { deflateRawSync } from 'node:zlib'
import STCharacters from 'opencc-js/dict/STCharacters'
import TSCharacters from 'opencc-js/dict/TSCharacters'
import { describe, expect, test } from 'vitest'
import { hanSets, openccCharacters, unihanFields, unzip } from './generate.ts'
import { JAPANESE, JAPANESE_ONLY } from './han.generated.ts'

describe('hanSets', () => {
  const unihan = unihanFields(
    [
      '# Unihan_OtherMappings.txt',
      'U+7A81\tkTGH\t2013:1404',
      'U+7A81\tkJoyoKanji\t2010',
      'U+99C5\tkJoyoKanji\t2010',
      'U+7523\tkJoyoKanji\t2010',
      'U+8FBB\tkJinmeiyoKanji\t2010',
      'U+FA19\tkJinmeiyoKanji\tU+795E',
      'U+56FD\tkGB0\t2590',
    ].join('\n'),
  )
  const sets = hanSets(unihan, openccCharacters(['産 产|产 産']))

  test('Jōyō kanji no Chinese standard or OpenCC table has', () => {
    // 突 is in the Chinese standard set, 産 in an OpenCC table, 辻 is
    // Jinmeiyō only.
    expect(sets.japaneseOnly).toBe('駅')
  })

  test('the kanji Japanese writes, without compatibility ideographs', () => {
    expect([...sets.japanese].toSorted()).toEqual(
      ['産', '突', '辻', '駅'].toSorted(),
    )
  })
})

test('unzip: stored and deflated files', () => {
  const entries = [
    { name: 'a.txt', data: Buffer.from('stored'), method: 0 },
    { name: 'b.txt', data: Buffer.from('deflated '.repeat(20)), method: 8 },
  ]
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const { name, data, method } of entries) {
    const body = method ? deflateRawSync(data) : data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, Buffer.from(name), body)
    central.push(entry, Buffer.from(name))
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  const files = unzip(Buffer.concat([...locals, directory, end]))
  expect(files.get('a.txt')?.toString()).toBe('stored')
  expect(files.get('b.txt')?.toString()).toBe('deflated '.repeat(20))
})

describe('han.generated.ts', () => {
  test('forms only Japanese writes, not the ones Chinese shares', () => {
    for (const char of '駅気図発売読') expect(JAPANESE_ONLY).toContain(char)
    for (const char of '突郎廊隆碑墨翻寝残浜伝類')
      expect(JAPANESE_ONLY).not.toContain(char)
  })

  test('agrees with the installed OpenCC tables', () => {
    // A newer opencc-js may name more characters: regenerate then.
    const opencc = openccCharacters([STCharacters, TSCharacters])
    expect([...JAPANESE_ONLY].filter((char) => opencc.has(char))).toEqual([])
  })

  test('Japanese-only forms are among the kanji Japanese writes', () => {
    const japanese = new Set(JAPANESE)
    expect([...JAPANESE_ONLY].filter((char) => !japanese.has(char))).toEqual([])
  })
})
