import { describe, expect, test } from 'vitest'
import { keyOf, mixinKey, signQuery } from './wbi.ts'

// The worked example of the public WBI description (bilibili-API-collect).
const IMG = '7cd084941338484aae1ad9425b84077c'
const SUB = '4932caff0ff746eab6f01bf08b70ac45'

describe('WBI', () => {
  test('signs as the description works it out', () => {
    const mixin = mixinKey(IMG, SUB)
    expect(mixin).toBe('ea1db124af3c7062474693fa704f4ff8')
    expect(
      signQuery(
        { foo: '114', bar: '514', zab: 1_919_810 },
        mixin,
        1_702_204_169,
      ),
    ).toBe(
      'bar=514&foo=114&wts=1702204169&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4',
    )
  })

  test("values lose the characters Bilibili's own signing drops", () => {
    const mixin = mixinKey(IMG, SUB)
    expect(signQuery({ q: "it's (a)*!" }, mixin, 1).split('&w_rid', 1)[0]).toBe(
      'q=its%20a&wts=1',
    )
  })

  test('the keys are the file names of the addresses nav gives', () => {
    expect(keyOf(`https://i0.hdslb.com/bfs/wbi/${IMG}.png`)).toBe(IMG)
    expect(keyOf('https://i0.hdslb.com/bfs/wbi/short.png')).toBeUndefined()
    expect(keyOf(undefined)).toBeUndefined()
  })
})
