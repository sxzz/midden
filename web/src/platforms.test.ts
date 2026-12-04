import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  DEFAULT_PLATFORM,
  ENTITY_TYPES,
  isEntityType,
  kindOf,
  platform,
  PLATFORM_IDS,
  platformIdOf,
  platformName,
  platformOf,
  profileURL,
} from './platforms'

it('names every platform once, with its entity types of both kinds', () => {
  expect(PLATFORM_IDS).toEqual(['x', 'instagram', 'threads', 'telegram'])
  expect(PLATFORM_IDS).toContain(DEFAULT_PLATFORM)
  expect(ENTITY_TYPES.post).toEqual([
    'x.post',
    'instagram.post',
    'threads.post',
    'telegram.post',
  ])
  expect(ENTITY_TYPES.profile).toEqual([
    'x.profile',
    'instagram.profile',
    'threads.profile',
    'telegram.profile',
  ])
  expect(platformName('instagram')).toBe('Instagram')
  // One the app does not know reads as its id.
  expect(platformName('mastodon')).toBe('mastodon')
})

it('reads the platform and the kind out of an entity type', () => {
  expect(platformIdOf('telegram.post')).toBe('telegram')
  expect(platformOf('x.profile')?.name).toBe('X')
  expect(platformOf('fake.post')).toBeUndefined()
  expect(kindOf('instagram.profile')).toBe('profile')
  expect(kindOf('x.post')).toBe('post')
  expect(isEntityType('x.profile', 'profile')).toBe(true)
  expect(isEntityType('x.profile', 'post')).toBe(false)
  expect(isEntityType('fake.profile', 'profile')).toBe(false)
})

it('links an account to its page by handle, or by id where the platform can', () => {
  expect(profileURL({ type: 'x.profile', username: 'orla_fixture' })).toBe(
    'https://x.com/orla_fixture',
  )
  expect(profileURL({ type: 'x.profile', external_id: '42' })).toBe(
    'https://x.com/i/user/42',
  )
  expect(
    profileURL({ type: 'instagram.profile', username: 'orla.fixture' }),
  ).toBe('https://www.instagram.com/orla.fixture/')
  expect(
    profileURL({ type: 'instagram.profile', external_id: '42' }),
  ).toBeUndefined()
  expect(
    profileURL({ type: 'threads.profile', username: 'orla.fixture' }),
  ).toBe('https://www.threads.com/@orla.fixture')
  expect(
    profileURL({ type: 'threads.profile', external_id: '42' }),
  ).toBeUndefined()
  expect(profileURL({ type: 'telegram.profile', username: 'harbor' })).toBe(
    'https://t.me/harbor',
  )
  expect(profileURL({ type: 'telegram.profile', external_id: '42' })).toBe(
    'https://t.me/c/42',
  )
  expect(profileURL({ type: 'fake.profile', username: 'a' })).toBeUndefined()
})

it('links a post or account kept by reference, by what its platform names it', () => {
  const x = platform('x')!.referenceURL!
  expect(x({ kind: 'post', external_id: '7', data: {} })).toBe(
    'https://x.com/x/status/7',
  )
  expect(x({ kind: 'profile', external_id: '8', data: {} })).toBe(
    'https://x.com/i/user/8',
  )
  expect(x({ kind: 'profile', data: { username: 'orla_fixture' } })).toBe(
    'https://x.com/orla_fixture',
  )
  // A post without its id has no page to go to.
  expect(x({ kind: 'post', data: { username: 'orla_fixture' } })).toBe(
    undefined,
  )
  const instagram = platform('instagram')!.referenceURL!
  expect(instagram({ kind: 'post', data: { shortcode: 'Cx-1' } })).toBe(
    'https://www.instagram.com/p/Cx-1/',
  )
  expect(instagram({ kind: 'post', data: { shortcode: 'a/b' } })).toBe(
    undefined,
  )
  expect(instagram({ kind: 'profile', data: { username: 'orla.fx' } })).toBe(
    'https://www.instagram.com/orla.fx/',
  )
  // A Threads post by its shortcode, which Threads sends to its page.
  const threads = platform('threads')!.referenceURL!
  expect(threads({ kind: 'post', data: { shortcode: 'Dx-1' } })).toBe(
    'https://www.threads.com/t/Dx-1',
  )
  expect(threads({ kind: 'post', external_id: '7', data: {} })).toBe(undefined)
  expect(threads({ kind: 'profile', data: { username: 'orla.fx' } })).toBe(
    'https://www.threads.com/@orla.fx',
  )
  const telegram = platform('telegram')!.referenceURL!
  expect(telegram({ kind: 'post', external_id: '15:204', data: {} })).toBe(
    'https://t.me/c/15/204',
  )
  expect(telegram({ kind: 'post', external_id: '204', data: {} })).toBe(
    undefined,
  )
  expect(platform('telegram')!.postPlaceholder!('15:204')).toBe('动态 #204')
  expect(platform('x')!.postPlaceholder).toBeUndefined()
})

it('gives each platform its own mentions and hashtag pages', () => {
  const handles = (id: string, text: string) =>
    [...text.matchAll(platform(id)!.text.mention)].map((m) => m[1])
  expect(handles('x', '@orla_fixture @a.b')).toEqual(['orla_fixture', 'a'])
  expect(handles('instagram', '@orla.fixture')).toEqual(['orla.fixture'])
  expect(handles('threads', 'hi @orla.fixture.')).toEqual(['orla.fixture'])
  // A Telegram username is at least five characters.
  expect(handles('telegram', '@abc @harbor')).toEqual(['harbor'])
  expect(platform('x')!.text.hashtagURL!('猫')).toBe(
    'https://x.com/hashtag/%E7%8C%AB',
  )
  expect(platform('threads')!.text.hashtagURL!('猫')).toBe(
    'https://www.threads.com/search?q=%E7%8C%AB&serp_type=tags',
  )
  expect(platform('telegram')!.text.hashtagURL).toBeUndefined()
})

it('drops only X’s trailing t.co link and shortens only X’s links', () => {
  expect(
    'look https://t.co/abc'.replace(platform('x')!.text.trailingLink!, ''),
  ).toBe('look')
  expect(platform('instagram')!.text.trailingLink).toBeUndefined()
  expect(platform('x')!.text.linkText!('https://www.example.com/')).toBe(
    'example.com',
  )
  expect(platform('telegram')!.text.linkText).toBeUndefined()
})

it('a bare handle is an account link where the platform allows it', () => {
  const url = (id: string, handle: string) => platform(id)?.handleURL(handle)
  expect(url('x', 'Orla_Fixture')).toBe('https://x.com/Orla_Fixture')
  expect(url('x', 'a_much_too_long_name')).toBeUndefined()
  expect(url('x', 'tide.office')).toBeUndefined()
  expect(url('instagram', 'Tide.Office')).toBe(
    'https://www.instagram.com/tide.office/',
  )
  for (const bad of ['.tide', 'tide.', 'tide..office'])
    expect(url('instagram', bad)).toBeUndefined()
  expect(url('threads', 'Tide.Office')).toBe(
    'https://www.threads.com/@tide.office',
  )
  expect(url('threads', 'tide..office')).toBeUndefined()
  expect(url('telegram', 'harbor_notes')).toBe('https://t.me/harbor_notes')
  // A letter first, four characters at least.
  expect(url('telegram', '1harbor')).toBeUndefined()
  expect(url('telegram', 'abc')).toBeUndefined()
})

it('draws each platform with its Remix Icon logo', () => {
  expect(
    Object.fromEntries(PLATFORM_IDS.map((id) => [id, platform(id)!.icon])),
  ).toEqual({
    x: 'i-ri-twitter-line',
    instagram: 'i-ri-instagram-line',
    threads: 'i-ri-threads-line',
    telegram: 'i-ri-telegram-2-line',
  })
  // Each is an icon the collection has, so UnoCSS draws it.
  const { icons } = JSON.parse(
    readFileSync(
      new URL(import.meta.resolve('@iconify-json/ri/icons.json')),
      'utf8',
    ),
  ) as { icons: Record<string, unknown> }
  for (const id of PLATFORM_IDS)
    expect(icons).toHaveProperty(platform(id)!.icon.replace('i-ri-', ''))
})
