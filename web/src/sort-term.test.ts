import { expect, it } from 'vitest'
import { sortTerm, sortValues, submittedSort, withOrder } from './sort-term'

it('says the order as a term unless it is the default', () => {
  expect(sortTerm('published', 'desc', 'published')).toBe('')
  expect(sortTerm('published', 'asc', 'published')).toBe('sort:published-asc')
  expect(sortTerm('saved', 'desc', 'published')).toBe('sort:saved')
  expect(sortTerm('followers', 'asc', 'saved')).toBe('sort:followers-asc')
  // Relevance is the default while searching, and has no direction.
  expect(sortTerm('relevance', 'asc', 'relevance')).toBe('')
  // Named, the default is said too.
  expect(sortTerm('published', 'desc', 'published', true)).toBe(
    'sort:published',
  )
  expect(sortTerm('relevance', 'desc', 'relevance', true)).toBe(
    'sort:relevance',
  )
})

it('completes the orders the list takes, its default among them', () => {
  const list = { kind: 'post', searching: false, shared: false } as const
  expect(sortValues(list)).toEqual([
    'published',
    'published-asc',
    'saved',
    'saved-asc',
    'updated',
    'updated-asc',
    'storage',
    'storage-asc',
  ])
  expect(
    sortValues({ kind: 'profile', searching: true, shared: true }),
  ).toEqual([
    'relevance',
    'updated',
    'updated-asc',
    'followers',
    'followers-asc',
    'following',
    'following-asc',
  ])
})

it('gives the order a list takes, or says why not', () => {
  const posts = { kind: 'post', searching: true, shared: false } as const
  expect(submittedSort(undefined, posts)).toEqual({ note: '' })
  expect(submittedSort({ sort: 'storage', order: 'asc' }, posts)).toEqual({
    sort: 'storage',
    order: 'asc',
    note: '',
  })
  expect(submittedSort({ sort: 'following' }, posts)).toEqual({
    note: '关注数排序只适用于账号，已忽略',
  })
  expect(
    submittedSort(
      { sort: 'saved' },
      { kind: 'profile', searching: false, shared: true },
    ),
  ).toEqual({ note: '公开页不能按添加时间排序，已忽略' })
  expect(submittedSort({ sort: 'relevance', order: 'desc' }, posts)).toEqual({
    sort: 'relevance',
    order: 'desc',
    note: '相关度排序没有方向，已忽略方向',
  })
})

it('puts the order on the address of the tab opened, named', () => {
  expect(withOrder('q=a&sort=updated', {})).toBe('q=a')
  expect(withOrder('q=a', { sort: 'followers', order: 'asc' })).toBe(
    'q=a&sort=followers&order=asc',
  )
  expect(withOrder('q=a&order=asc', { sort: 'saved', order: 'desc' })).toBe(
    'q=a&sort=saved',
  )
})
