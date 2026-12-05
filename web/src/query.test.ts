import { expect, it } from 'vitest'
import {
  completing,
  composeQuery,
  controlTerms,
  exclusionTerms,
  hasDates,
  hasTerms,
  highlight,
  joinQuery,
  KEY_VALUES,
  KEYS,
  listPlatform,
  readQuery,
  searchesWords,
  selection,
  splitQuery,
  takeExclusions,
  wordsOf,
  type Controls,
} from './query'

const NONE: Controls = {
  platforms: [],
  tag: [],
  tagMode: '',
  notTag: [],
  relOf: [],
  rel: '',
  relMin: 0,
  postTypes: [],
  authors: [],
  media: [],
  notMedia: [],
  visibility: '',
  sensitive: '',
  sourceState: '',
  addedBy: '',
  from: '',
  to: '',
  within: '',
}
const TAGS = [
  { id: '0193b6e0-0000-7000-8000-00000000000a', name: '猫' },
  { id: '0193b6e0-0000-7000-8000-00000000000b', name: 'to read' },
]
const tagName = (id: string) => TAGS.find((t) => t.id === id)?.name
const tagId = (ref: string) =>
  TAGS.find((t) => t.id === ref || t.name === ref)?.id
const split = (text: string) => splitQuery(readQuery(text).node, tagId)

it('reads a query as the server does, with where it cannot', () => {
  expect(readQuery('a  OR b c').parsed).toBe('a OR (b c)')
  expect(readQuery('cats since:yesterday').error).toEqual({
    message: 'since: 要写日期（YYYY-MM-DD）或时刻',
    position: 5,
  })
  expect(readQuery('a (b').error?.position).toBe(2)
})

it('shows the controls as terms after the search’s own', () => {
  const controls: Controls = {
    ...NONE,
    platforms: ['x'],
    tag: TAGS.map((t) => t.id),
    authors: ['x/x.profile/2', 'x/x.profile/1'],
    media: ['image', 'text'],
    postTypes: ['quote'],
    notTag: [],
    visibility: 'private',
    within: '7d',
  }
  expect(composeQuery('cat OR dog', controls, { tagName })).toBe(
    '(cat OR dog) platform:x (from:x/x.profile/1 OR from:x/x.profile/2) (has:image OR -has:media) is:quote (tag:猫 OR tag:"to read") protected:yes saved:7d',
  )
  expect(
    composeQuery(
      '',
      {
        ...NONE,
        tag: [TAGS[0]!.id],
        notTag: [TAGS[1]!.id],
        from: '2026-11-01',
        to: '2026-11-05',
      },
      { tagName },
    ),
  ).toBe('tag:猫 -tag:"to read" saved-since:2026-11-01 saved-until:2026-11-06')
})

it('takes sort: apart for the sort control, and puts it last', () => {
  expect(split('cat sort:published-asc has:image')).toEqual({
    controls: { media: ['image'] },
    q: 'cat',
    sort: { sort: 'published', order: 'asc' },
  })
  expect(split('a OR b').sort).toBeUndefined()
  expect(
    composeQuery('cat OR dog', { ...NONE, media: ['image'] }, { tagName }, [
      'sort:saved',
      '',
    ]),
  ).toBe('(cat OR dog) has:image sort:saved')
  expect(KEY_VALUES.sort).toEqual([
    'relevance',
    'published',
    'published-asc',
    'saved',
    'saved-asc',
    'updated',
    'updated-asc',
    'storage',
    'storage-asc',
    'followers',
    'followers-asc',
    'following',
    'following-asc',
  ])
})

it('gives each control the terms it says, and keeps the rest', () => {
  const all = split(
    'cat #art platform:x has:video is:original tag:猫 tag:"to read" -tag:x sensitive:no state:deleted saved-since:2026-11-01 saved-until:2026-11-06 from:x/x.profile/1',
  )
  expect(all.controls).toEqual({
    platforms: ['x'],
    media: ['video'],
    postTypes: ['post'],
    tag: TAGS.map((t) => t.id),
    tagMode: 'all',
    sensitive: 'not_contains',
    sourceState: 'deleted',
    from: '2026-11-01',
    to: '2026-11-05',
    authors: ['x/x.profile/1'],
  })
  // An unknown tag stays a term: the server says it is unknown.
  expect(all.q).toBe('cat #art -tag:x')
  // Alternatives across fields, handles, and what no control has.
  for (const text of [
    'has:image OR from:x/x.profile/1',
    'from:@alice',
    'domain:a.test lang:ja',
    'rel:following:@alice',
  ])
    expect(split(text)).toEqual({ controls: {}, q: readQuery(text).parsed })
  expect(
    split('(tag:猫 OR tag:"to read") rel:mutual:1:x/x.profile/2,x/x.profile/1')
      .controls,
  ).toEqual({
    tag: TAGS.map((t) => t.id),
    tagMode: '',
    rel: 'mutual',
    relOf: ['x/x.profile/1', 'x/x.profile/2'],
    relMin: 1,
  })
  expect(
    split('rel:followers-only:x/x.profile/2,x/x.profile/1').controls,
  ).toEqual({
    rel: 'followers-only',
    relOf: ['x/x.profile/1', 'x/x.profile/2'],
    relMin: 0,
  })
  // Wanted and excluded at once: the exclusion stays a term.
  expect(split('tag:猫 -tag:猫')).toEqual({
    controls: { tag: [TAGS[0]!.id], tagMode: '', notTag: [] },
    q: `-tag:${TAGS[0]!.id}`,
  })
})

it('reads excluded media as the chips they exclude, and post types as the others', () => {
  expect(split('-has:video -is:original cat')).toEqual({
    controls: { notMedia: ['video'], postTypes: ['quote', 'repost'] },
    q: 'cat',
  })
  // Text-only excluded is any media; with video wanted beside it.
  expect(split('has:video has:media -is:quote -is:repost').controls).toEqual({
    media: ['video'],
    notMedia: ['text'],
    postTypes: ['post'],
  })
  // Wanted and excluded together leave what both allow.
  expect(split('(is:quote OR is:repost) -is:repost').controls).toEqual({
    postTypes: ['quote'],
  })
  // Inside alternatives it is the query's, as other terms are.
  const text = '-has:video OR -is:original'
  expect(split(text)).toEqual({ controls: {}, q: readQuery(text).parsed })
})

it('reads articles and polls as media chips, wanted or excluded', () => {
  expect(split('has:article OR has:image')).toEqual({
    controls: { media: ['article', 'image'] },
    q: '',
  })
  expect(split('cat -has:poll')).toEqual({
    controls: { notMedia: ['poll'] },
    q: 'cat',
  })
  const controls: Controls = {
    ...NONE,
    media: ['poll', 'article'],
    notMedia: ['video'],
  }
  const shown = composeQuery('', controls, { tagName })
  expect(shown).toBe('(has:poll OR has:article) -has:video')
  expect({ ...NONE, ...split(shown).controls }).toEqual(controls)
  expect(takeExclusions('-has:article dog')).toEqual({
    notMedia: ['article'],
    postTypes: [],
    addedBy: '',
    q: 'dog',
  })
})

it('keeps exclusions no selection can say in the query', () => {
  // Every type excluded: no post is left, which no chip says.
  const all = '-is:original -is:quote -is:repost'
  expect(split(all)).toEqual({ controls: {}, q: all })
  // A type wanted and excluded at once: the wanted one is the chips'.
  expect(split('is:quote -is:quote')).toEqual({
    controls: { postTypes: ['quote'] },
    q: '-is:quote',
  })
  expect(split('platform:x -platform:x')).toEqual({
    controls: { platforms: ['x'] },
    q: '-platform:x',
  })
  expect(
    split(
      '-platform:x -platform:instagram -platform:threads -platform:telegram cat',
    ),
  ).toEqual({
    controls: {},
    q: 'cat -platform:x -platform:instagram -platform:threads -platform:telegram',
  })
})

it('selects what wanted and excluded values of an exhaustive choice leave', () => {
  const ALL = ['post', 'quote', 'repost']
  expect(selection(ALL, [], [])).toEqual([])
  expect(selection(ALL, [], ['post'])).toEqual(['quote', 'repost'])
  // In the choice's order; all of them is none.
  expect(selection(ALL, ['repost', 'post'], [])).toEqual(['post', 'repost'])
  expect(selection(ALL, ['repost', 'quote', 'post'], [])).toEqual([])
  expect(selection(ALL, ['quote'], ['repost'])).toEqual(['quote'])
  // Nothing left: no selection says it.
  expect(selection(ALL, ['quote'], ['quote'])).toBeUndefined()
  expect(selection(ALL, [], ALL)).toBeUndefined()
})

it('writes choices as the parser echoes them, back and forth', () => {
  const controls: Controls = {
    ...NONE,
    media: ['image'],
    // Out of order: written in the chips' order all the same.
    notMedia: ['text', 'video'],
    postTypes: ['repost', 'quote'],
    platforms: ['telegram', 'x'],
  }
  const shown = composeQuery('', controls, { tagName })
  expect(shown).toBe(
    '(platform:x OR platform:telegram) has:image -has:video has:media (is:quote OR is:repost)',
  )
  expect(readQuery(shown).parsed).toBe(shown)
  const back = split(shown)
  expect(back.q).toBe('')
  expect({ ...NONE, ...back.controls }).toEqual({
    ...controls,
    notMedia: ['video', 'text'],
    postTypes: ['quote', 'repost'],
    platforms: ['x', 'telegram'],
  })
})

it('reads excluded post types and platforms as the others, which write back', () => {
  // `-is:original` is quotes and reposts; written so, it reads the same.
  const types = split('-is:original')
  expect(types.controls).toEqual({ postTypes: ['quote', 'repost'] })
  const typesShown = composeQuery(
    '',
    { ...NONE, ...types.controls },
    { tagName },
  )
  expect(typesShown).toBe('(is:quote OR is:repost)')
  expect(split(typesShown).controls).toEqual(types.controls)
  // `-platform:x` is the other platforms.
  const platforms = split('cat -platform:x')
  expect(platforms).toEqual({
    controls: { platforms: ['instagram', 'threads', 'telegram'] },
    q: 'cat',
  })
  const platformsShown = composeQuery(
    platforms.q,
    { ...NONE, ...platforms.controls },
    { tagName },
  )
  expect(platformsShown).toBe(
    'cat (platform:instagram OR platform:threads OR platform:telegram)',
  )
  expect(split(platformsShown)).toEqual(platforms)
  // A platform wanted and another excluded: the one wanted.
  expect(
    split('(platform:x OR platform:telegram) -platform:telegram').controls,
  ).toEqual({ platforms: ['x'] })
  // All of them wanted, or one excluded beside it, is no filter or the rest.
  expect(
    split(
      'platform:x OR platform:instagram OR platform:threads OR platform:telegram',
    ),
  ).toEqual({ controls: { platforms: [] }, q: '' })
  expect(split('is:original OR is:quote OR is:repost').controls).toEqual({
    postTypes: [],
  })
  // The same platform twice, or an OR with other terms, stays the query's.
  for (const text of ['platform:x OR platform:x', 'platform:x OR has:image'])
    expect(split(text).controls).toEqual({})
})

it('keeps excluded media in the address’s q, which reads them back', () => {
  const terms = exclusionTerms({ notMedia: ['video'], addedBy: '' })
  expect(terms).toEqual(['-has:video'])
  // An OR of the search's own stays one term before them.
  const q = joinQuery('cat OR dog', terms)
  expect(q).toBe('(cat OR dog) -has:video')
  expect(takeExclusions(q)).toEqual({
    notMedia: ['video'],
    postTypes: [],
    addedBy: '',
    q: 'cat OR dog',
  })
  expect(joinQuery(takeExclusions(q).q, terms)).toBe(q)
  // A query without them comes back as typed; repeats count once.
  expect(takeExclusions('a  b')).toEqual({
    notMedia: [],
    postTypes: [],
    addedBy: '',
    q: 'a  b',
  })
  expect(takeExclusions('-has:video -has:video').notMedia).toEqual(['video'])
})

it('reads excluded post types in the address’s q as the types they leave', () => {
  expect(takeExclusions('cat -is:original')).toEqual({
    notMedia: [],
    postTypes: ['quote', 'repost'],
    addedBy: '',
    q: 'cat',
  })
  // Beside the types the address wants, what both allow.
  expect(takeExclusions('-is:repost', ['quote', 'repost'])).toEqual({
    notMedia: [],
    postTypes: ['quote'],
    addedBy: '',
    q: '',
  })
  // Nothing left: the query keeps saying it, the wanted types stay.
  expect(takeExclusions('-is:quote cat', ['quote'])).toEqual({
    notMedia: [],
    postTypes: ['quote'],
    addedBy: '',
    q: '-is:quote cat',
  })
  expect(takeExclusions('-has:video -is:quote', ['quote'])).toEqual({
    notMedia: ['video'],
    postTypes: ['quote'],
    addedBy: '',
    q: '-is:quote',
  })
  // Platforms excluded are the controls' to read (splitQuery), not the
  // address's: they stay in `q`.
  expect(takeExclusions('-platform:x').q).toBe('-platform:x')
})

it('wants several post types as one OR, any of them', () => {
  const controls: Controls = {
    ...NONE,
    // Out of order: written in the chips' order all the same.
    postTypes: ['quote', 'post'],
    notMedia: ['video'],
  }
  const shown = composeQuery('cat', controls, { tagName })
  expect(shown).toBe('cat -has:video (is:original OR is:quote)')
  expect(readQuery(shown).parsed).toBe(shown)
  expect({ ...NONE, ...split(shown).controls }).toEqual({
    ...controls,
    postTypes: ['post', 'quote'],
  })
  expect(split(shown).q).toBe('cat')
  // Alone, it keeps its parentheses for words typed after it.
  expect(
    composeQuery('', { ...NONE, postTypes: ['repost', 'quote'] }, { tagName }),
  ).toBe('(is:quote OR is:repost)')
  expect(split('is:quote OR is:repost').controls).toEqual({
    postTypes: ['quote', 'repost'],
  })
  // The same type twice, or an OR with other terms, stays the query's.
  for (const text of ['is:quote OR is:quote', 'is:quote OR has:image'])
    expect(split(text).controls).toEqual({})
})

it('reads back what it showed', () => {
  const controls: Controls = {
    ...NONE,
    media: ['image', 'video'],
    tag: [TAGS[1]!.id],
    notTag: [TAGS[0]!.id],
    relOf: ['x/x.profile/1'],
    rel: 'following',
    within: '30d',
    sensitive: 'contains',
  }
  const shown = composeQuery('"two words" -spam', controls, { tagName })
  const back = split(shown)
  expect(back.q).toBe('"two words" -spam')
  expect({ ...NONE, ...back.controls }).toEqual(controls)
})

it('knows words, dates and terms apart', () => {
  expect(searchesWords('cat has:image')).toBe(true)
  expect(searchesWords('has:image -cat')).toBe(false)
  expect(searchesWords('#art')).toBe(false)
  expect(hasDates('cat since:2026-01-01')).toBe(true)
  expect(hasDates('cat saved:7d')).toBe(true)
  expect(hasDates('cat 2026-01-01')).toBe(false)
  expect(hasTerms('cat dog')).toBe(false)
  expect(hasTerms('cat #art')).toBe(true)
  expect(wordsOf('cat -dog "two words" OR from:@a')).toEqual([
    'cat',
    'two words',
  ])
})

it('completes keys, values and what the library holds', () => {
  const at = (text: string, caret = text.length) =>
    completing(text, caret, KEYS)
  expect(at('cat fr')).toMatchObject({
    start: 4,
    prefix: 'fr',
    source: { kind: 'keys' },
  })
  expect(at('from:@al')).toMatchObject({
    lead: 'from:',
    prefix: '@al',
    source: { kind: 'remote', remote: 'handle' },
  })
  expect(at('-mentions:x:@b')).toMatchObject({
    lead: '-mentions:x:',
    prefix: '@b',
  })
  expect(at('(#ca')).toMatchObject({
    start: 1,
    lead: '#',
    prefix: 'ca',
    source: { remote: 'hashtag' },
  })
  expect(at('has:im')).toMatchObject({
    lead: 'has:',
    prefix: 'im',
    source: {
      kind: 'values',
      values: ['image', 'video', 'media', 'link', 'article', 'poll'],
    },
  })
  // Chinese by its script too, right after Chinese.
  const lang = at('lang:zh')!.source
  expect(lang.kind === 'values' && lang.values.slice(1, 4)).toEqual([
    'zh',
    'zh-Hans',
    'zh-Hant',
  ])
  expect(readQuery('lang:zh-Hant').error).toBeUndefined()
  expect(at('rel:fo')).toMatchObject({
    source: {
      kind: 'values',
      values: expect.arrayContaining(['following-only:', 'followers-only:']),
    },
  })
  expect(at('rel:following:@a,@b')).toMatchObject({
    lead: 'rel:following:@a,',
    prefix: '@b',
    source: { remote: 'handle' },
  })
  expect(at('tag:"to r')).toMatchObject({
    lead: 'tag:"',
    prefix: 'to r',
    source: { remote: 'tag' },
  })
  // Inside a phrase, and a plain word: nothing.
  expect(at('"from:x')).toBeUndefined()
  expect(at('cat')).toBeUndefined()
  // The term the caret is in, up to its end.
  expect(at('from:@al cat', 7)).toMatchObject({ start: 0, end: 8 })
})

it('names authors by the handle that names them alone, and reads it back', () => {
  const terms: Record<string, string> = { 'x/x.profile/1': '@alice' }
  const names = {
    tagName,
    authorTerm: (key: string) => terms[key],
  }
  const controls = {
    ...NONE,
    authors: ['x/x.profile/2', 'x/x.profile/1'],
  }
  // A key with no handle that names it alone stays a key.
  const shown = composeQuery('', controls, names)
  expect(shown).toBe('(from:@alice OR from:x/x.profile/2)')
  const back = splitQuery(readQuery(shown).node, tagId, (term) =>
    Object.keys(terms).find((key) => terms[key] === term),
  )
  expect(back).toEqual({
    controls: { authors: ['x/x.profile/1', 'x/x.profile/2'] },
    q: '',
  })
  // A handle the box did not write is the query's.
  expect(split('from:@bob')).toEqual({ controls: {}, q: 'from:@bob' })
})

it('colours a query by its grammar, and a term still being typed by its shape', () => {
  const kinds = (text: string) =>
    highlight(text).map((t) => `${t.kind}:${t.text}`)
  expect(kinds('-(from:@alice OR #猫) "两个 词" cat')).toEqual([
    'op:-',
    'op:(',
    'key:from:',
    'value:@alice',
    'space: ',
    'op:OR',
    'space: ',
    'key:#',
    'value:猫',
    'op:)',
    'space: ',
    'word:"两个 词"',
    'space: ',
    'word:cat',
  ])
  expect(kinds('tag:"to read" has:')).toEqual([
    'key:tag:',
    'value:"to read"',
    'space: ',
    'key:has:',
  ])
  // Every piece is there, in order.
  for (const text of ['a OR (b', 'from:@al', 'x - y', '#ta g'])
    expect(
      highlight(text)
        .map((t) => t.text)
        .join(''),
    ).toBe(text)
})

it("knows a list holds one platform's only by its entity types or its platform: term", () => {
  const list = (params: Record<string, string>) =>
    listPlatform(new URLSearchParams(params).toString())
  // No filter, or several platforms: each row shows its own.
  expect(list({})).toBeUndefined()
  expect(list({ entity_type: 'x.post,telegram.post' })).toBeUndefined()
  expect(list({ q: 'platform:x OR platform:telegram' })).toBeUndefined()
  expect(list({ q: '-platform:x' })).toBeUndefined()
  // One platform's types, or a platform every result must be on.
  expect(list({ entity_type: 'telegram.post' })).toBe('telegram')
  expect(list({ entity_type: 'instagram.profile' })).toBe('instagram')
  expect(list({ q: 'platform:x' })).toBe('x')
  expect(list({ q: '猫 platform:telegram has:image' })).toBe('telegram')
  // The two together narrow each other.
  expect(
    list({ entity_type: 'x.post,telegram.post', q: 'platform:telegram' }),
  ).toBe('telegram')
  // A query the box cannot read says nothing.
  expect(list({ q: 'platform:(' })).toBeUndefined()
})

it('says who added it in q: 「我采集的」 or not, read back as the control', () => {
  for (const [addedBy, term] of [
    ['me', 'by:me'],
    ['not_me', '-by:me'],
  ] as const) {
    const terms = exclusionTerms({ notMedia: [], addedBy })
    expect(terms).toEqual([term])
    const q = joinQuery('cat', terms)
    expect(q).toBe(`cat ${term}`)
    expect(takeExclusions(q)).toEqual({
      notMedia: [],
      postTypes: [],
      addedBy,
      q: 'cat',
    })
    expect(
      controlTerms({ ...NONE, addedBy }, { tagName: () => undefined }),
    ).toEqual([term])
    expect(
      splitQuery(readQuery(q).node, () => undefined).controls.addedBy,
    ).toBe(addedBy)
  }
})
