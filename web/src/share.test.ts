import { afterEach, expect, it } from 'vitest'
import { router } from './router'
import {
  collectionHref,
  shareAddress,
  shareSlug,
  shareURL,
  slugParam,
} from './share'

const ID = '00000000-0000-7000-8000-000000000001'
const BASE = `${location.origin}${import.meta.env.BASE_URL}`
afterEach(() => {
  shareSlug.value = ''
})

it('copies a public link escaped and shows it readable', () => {
  expect(shareURL('猫猫合集')).toBe(
    `${BASE}s/%E7%8C%AB%E7%8C%AB%E5%90%88%E9%9B%86`,
  )
  expect(shareAddress('猫猫合集')).toBe(`${BASE}s/猫猫合集`)
  expect(shareURL('my-picks')).toBe(`${BASE}s/my-picks`)
})

it('reads a slug in any script from the address, and links within it', () => {
  const route = router.resolve(
    `/s/${encodeURIComponent('ねこ-まとめ')}/collection/${ID}`,
  )
  expect(route.name).toBe('share-collection')
  expect(route.params.slug).toBe('ねこ-まとめ')
  expect(
    router.resolve({ name: 'share', params: { slug: 'ねこ-まとめ' } }).fullPath,
  ).toBe(`/s/${encodeURIComponent('ねこ-まとめ')}`)
  shareSlug.value = 'ねこ-まとめ'
  expect(slugParam()).toBe(encodeURIComponent('ねこ-まとめ'))
  expect(collectionHref(ID)).toBe(
    `${import.meta.env.BASE_URL}s/${encodeURIComponent('ねこ-まとめ')}/collection/${ID}`,
  )
})
