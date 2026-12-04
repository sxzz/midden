import { describe, expect, test } from 'vitest'
import { middenLink } from './previews.ts'

const ID = '0f6b2c1e-8a3d-4b5e-9c7f-1a2b3c4d5e6f'
const ORIGINS = ['https://midden.test', 'https://other.test']

describe('midden links', () => {
  test('a collection’s page, a public link, the Mini App’s link', () => {
    const link = (url: string) => middenLink(url, ORIGINS, 'MiddenBot')
    expect(link(`https://midden.test/collection/${ID}`)).toEqual({
      collection: ID,
    })
    // Under the app's base path, a page under it, another of its origins.
    expect(link(`https://other.test/app/collection/${ID}/history`)).toEqual({
      collection: ID,
    })
    expect(link(`https://midden.test/collection/${ID.toUpperCase()}`)).toEqual({
      collection: ID,
    })
    expect(link('https://midden.test/s/my-cats')).toEqual({ slug: 'my-cats' })
    expect(link(`https://midden.test/s/my-cats/collection/${ID}`)).toEqual({
      slug: 'my-cats',
      collection: ID,
    })
    expect(link(`https://t.me/middenbot?startapp=c_${ID}`)).toEqual({
      collection: ID,
    })
  })

  test('anything else is not one', () => {
    const link = (url: string) => middenLink(url, ORIGINS, 'MiddenBot')
    for (const url of [
      `https://elsewhere.test/collection/${ID}`,
      `http://midden.test/collection/${ID}`,
      'https://midden.test/collection/not-an-id',
      'https://midden.test/settings',
      `https://t.me/OtherBot?startapp=c_${ID}`,
      `https://t.me/MiddenBot?startapp=r_${ID}`,
      'not a link',
    ])
      expect(link(url)).toBeUndefined()
    // Without a bot, no Mini App link.
    expect(
      middenLink(`https://t.me/MiddenBot?startapp=c_${ID}`, ORIGINS),
    ).toBeUndefined()
  })
})
