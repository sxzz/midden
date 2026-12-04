import { expect, test } from 'vitest'
import { createInstagramPlatform } from './instagram/index.ts'
import { Platforms } from './registry.ts'
import { createTelegramPlatform } from './telegram/index.ts'
import { memoryPeers } from './telegram/peers.ts'
import { FakeTelegram } from './telegram/test-fixtures.ts'
import { createThreadsPlatform } from './threads/index.ts'
import { createXPlatform } from './x/index.ts'

test('names the platform a link is on by its host, any of its hosts', () => {
  const platforms = new Platforms([
    createXPlatform(),
    createInstagramPlatform(),
    createThreadsPlatform(),
    createTelegramPlatform({
      connector: new FakeTelegram(),
      peers: memoryPeers(),
    }),
  ])
  const names = Object.fromEntries(
    [
      'https://x.com/a/status/1',
      'https://twitter.com/a',
      'https://www.instagram.com/a/',
      'https://www.threads.com/@a',
      'https://threads.net/@a/post/C1',
      'https://t.me/harbor/12',
      'https://T.ME/harbor',
      'https://example.com/a',
      'not a link',
    ].map((url) => [url, platforms.nameOf(url)]),
  )
  expect(names).toEqual({
    'https://x.com/a/status/1': 'X',
    'https://twitter.com/a': 'X',
    'https://www.instagram.com/a/': 'Instagram',
    'https://www.threads.com/@a': 'Threads',
    'https://threads.net/@a/post/C1': 'Threads',
    'https://t.me/harbor/12': 'Telegram',
    'https://T.ME/harbor': 'Telegram',
    'https://example.com/a': undefined,
    'not a link': undefined,
  })
})
