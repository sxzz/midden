import { expect, it } from 'vitest'
import { miniAppLink } from './start-links'

const ID = '01a20000-0000-7000-8000-000000000001'
const at = (name: string, params: Record<string, string> = {}) =>
  miniAppLink('ExampleBot', { name, params })

it('opens a collection’s pages and a capture record where they are', () => {
  const collection = `https://t.me/ExampleBot?startapp=c_${ID}`
  expect(at('collection', { id: ID })).toBe(collection)
  expect(at('collection-history', { id: ID })).toBe(collection)
  expect(at('collection-graph', { id: ID })).toBe(collection)
  expect(at('capture', { id: ID })).toBe(
    `https://t.me/ExampleBot?startapp=r_${ID}`,
  )
})

it('opens the Mini App’s first page for any other page', () => {
  for (const page of [
    at('collections'),
    at('folder', { id: ID }),
    at('settings-section', { section: 'login' }),
    at('captures'),
  ])
    expect(page).toBe('https://t.me/ExampleBot?startapp')
})
