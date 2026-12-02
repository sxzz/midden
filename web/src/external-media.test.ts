import { afterEach, expect, it, vi } from 'vitest'
import {
  externalEmbed,
  externalPage,
  openOutside,
  sourceName,
} from './external-media'
import { asset, collection, entity } from './testing/api'
import { fakeHost } from './testing/host'
import type { Entity } from './api'
import type { Host } from './host'

const telegram = vi.hoisted(() => ({ host: undefined as Host | undefined }))
vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
  host: () => telegram.host,
}))
afterEach(() => {
  vi.unstubAllGlobals()
  telegram.host = undefined
})

const post = (
  data: Entity['data'],
  assets = [] as ReturnType<typeof asset>[],
) =>
  collection({
    graph: {
      root: 'post',
      entities: [entity({ key: 'post', type: 'x.post', data, assets })],
      relations: [],
    },
  })

it('names the source and opens its own page for an embed', () => {
  const youtube = new URL('https://www.youtube.com/embed/1mvW7cYy2Q8?start=30')
  expect(sourceName(youtube)).toBe('YouTube')
  expect(externalPage(youtube)).toBe(
    'https://www.youtube.com/watch?v=1mvW7cYy2Q8&t=30s',
  )
  const bilibili = new URL(
    'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1',
  )
  expect(sourceName(bilibili)).toBe('Bilibili')
  expect(externalPage(bilibili)).toBe(
    'https://www.bilibili.com/video/BV1xx411c7mD/',
  )
  const bandcamp = new URL(
    'https://bandcamp.com/EmbeddedPlayer/v=2/album=1/size=large/',
  )
  expect(sourceName(bandcamp)).toBe('Bandcamp')
  expect(externalPage(bandcamp)).toBe(bandcamp.href)
  expect(sourceName(new URL('https://www.example.org/embed'))).toBe(
    'example.org',
  )
})

it('reads the post’s external media and its saved thumbnail', () => {
  const thumbnail = asset({
    id: 't',
    purpose: 'external',
    width: 1280,
    height: 720,
  })
  const embed = externalEmbed(
    post(
      {
        external_media: {
          url: 'https://www.youtube.com/embed/abcdefghijk',
          width: 1280,
          height: 720,
        },
      },
      [asset({ id: 'photo' }), thumbnail],
    ),
  )
  expect(embed).toEqual({
    href: 'https://www.youtube.com/watch?v=abcdefghijk',
    source: 'YouTube',
    thumbnail,
  })
  expect(externalEmbed(post({}))).toBeUndefined()
  expect(
    externalEmbed(post({ external_media: { url: 'javascript:alert(1)' } })),
  ).toBeUndefined()
  // A thumbnail not saved (yet) is a placeholder.
  expect(
    externalEmbed(
      post({ external_media: { url: 'https://bandcamp.com/x' } }, [
        asset({ id: 't', purpose: 'external', state: 'pending' }),
      ]),
    )?.thumbnail,
  ).toBeUndefined()
})

it('opens outside through Telegram in the Mini App, else leaves it to the link', () => {
  const browser = new MouseEvent('click', { cancelable: true })
  openOutside(browser, 'https://example.org/')
  expect(browser.defaultPrevented).toBe(false)
  const openLink = vi.fn()
  telegram.host = fakeHost({ openLink })
  const inApp = new MouseEvent('click', { cancelable: true })
  openOutside(inApp, 'https://example.org/')
  expect(inApp.defaultPrevented).toBe(true)
  expect(openLink).toHaveBeenCalledWith('https://example.org/')
})
