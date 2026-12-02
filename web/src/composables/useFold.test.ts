import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import FilterChips from '../components/ui/FilterChips.vue'
import { arriveAt, readEntryState, resetEntries } from '../entry-state'

// jsdom lays nothing out: chips are placed three to a row, 34px tall with
// 8px between rows, the list's own box at the top.
const PER_ROW = 3
function rect(top: number, height: number) {
  return { top, bottom: top + height, left: 0, right: 300, width: 300, height }
}
beforeEach(() => {
  resetEntries()
  arriveAt('e1', 'new')
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      const parent = this.parentElement
      if (parent?.getAttribute('role') !== 'group')
        return rect(0, 200) as DOMRect
      const i = [...parent.children].indexOf(this)
      return rect(Math.floor(i / PER_ROW) * 42, 34) as DOMRect
    },
  )
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(
    () => [rect(0, 200)] as unknown as DOMRectList,
  )
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(
    () => ({ rowGap: '8px', paddingBottom: '6px' }) as CSSStyleDeclaration,
  )
})
let unmount = () => {}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  resetEntries()
})

async function mount(count: number) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(FilterChips, {
    label: '标签筛选',
    options: () =>
      Array.from({ length: count }, (_, i) => ({ id: `t${i}`, name: `t${i}` })),
    include: () => [],
    exclude: () => [],
    fold: () => 'tags:test',
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  await nextTick()
  await nextTick()
  return el
}
const list = (el: HTMLElement) => el.querySelector<HTMLElement>('[role=group]')!
const toggle = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>('.fold-toggle')

it('shows two rows, clipped, and unfolds to all of them', async () => {
  // "All" and 8 tags: three rows.
  const el = await mount(8)
  // Down to the second row's chips and their rings: no scroll box.
  expect(list(el).style.maxHeight).toBe(`${84 - 8 + 6}px`)
  expect(list(el).style.overflow).toBe('clip')
  expect(toggle(el)!.textContent).toBe('全部8个')
  expect(toggle(el)!.getAttribute('aria-expanded')).toBe('false')

  toggle(el)!.click()
  await nextTick()
  expect(list(el).style.maxHeight).toBe('')
  expect(toggle(el)!.textContent).toBe('收起')
  // Kept by the entry of history.
  expect(readEntryState('fold:tags:test', 'e1')).toBe(true)
  toggle(el)!.click()
  await nextTick()
  expect(readEntryState('fold:tags:test', 'e1')).toBeUndefined()
})

it('unfolds when a chip it hides is focused', async () => {
  const el = await mount(8)
  const chips = list(el).querySelectorAll('button')
  chips[2]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  await nextTick()
  expect(toggle(el)!.textContent).toBe('全部8个')
  chips[7]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  await nextTick()
  expect(toggle(el)!.textContent).toBe('收起')
})

it('folds nothing that fits in two rows', async () => {
  const el = await mount(5)
  expect(list(el).style.maxHeight).toBe('')
  expect(toggle(el)).toBeNull()
})
