import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick, shallowRef } from 'vue'
import ListRowHost from '../../testing/ListRowHost.vue'
import ListRow from './ListRow.vue'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../../testing/router')
  return { useRouter: () => ({ resolve, push: vi.fn() }) }
})

let unmount = () => {}
afterEach(() => {
  unmount()
  unmount = () => {}
  document.body.replaceChildren()
})

/** Vapor reads each root prop through a getter. */
function mount(
  component: Parameters<typeof createVaporApp>[0],
  props: Record<string, () => unknown>,
) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(component, props)
  app.mount(el)
  unmount = () => app.unmount()
  return el
}

it('lays a row’s own buttons over it as siblings, the row as wide as both', async () => {
  const withAction = shallowRef(true)
  const pressed: string[] = []
  const el = mount(ListRowHost, {
    withAction: () => withAction.value,
    pressed: () => (what: string) => pressed.push(what),
  })
  // The box takes the class and the hairline; the row its name and popup.
  const box = el.querySelector('.hook')!
  expect(box.classList).toContain('list-row')
  expect(box.classList).toContain('hairline-between')
  const row = box.querySelector<HTMLButtonElement>(':scope > button.row')!
  expect(row.getAttribute('aria-haspopup')).toBe('dialog')
  expect(box.getAttribute('aria-haspopup')).toBeNull()
  expect(row.classList).toContain('col-span-full')
  expect(row.querySelector('.label')?.textContent).toBe('精选收藏夹')
  // The button is not inside the row, so pressing it does not open the row.
  const action = box.querySelector<HTMLButtonElement>('.row-actions button')!
  expect(row.contains(action)).toBe(false)
  action.click()
  row.click()
  expect(pressed).toEqual(['action', 'row'])
  // Without a button the row is the element itself, its class and all.
  withAction.value = false
  await nextTick()
  const alone = el.querySelector('.hook')!
  expect(alone.tagName).toBe('BUTTON')
  expect(alone.classList).toContain('row')
  expect(alone.classList).toContain('hairline-between')
  expect(alone.getAttribute('aria-haspopup')).toBe('dialog')
})

it('shades a row that does something, not a fact', () => {
  const row = (props: Record<string, unknown>) => {
    const el = mount(
      ListRow,
      Object.fromEntries(
        Object.entries({ label: '版本', ...props }).map(([k, v]) => [
          k,
          () => v,
        ]),
      ),
    )
    const found = el.firstElementChild!.cloneNode(true) as Element
    unmount()
    unmount = () => {}
    return found
  }
  expect(row({}).classList).toContain('pressable')
  expect(row({ as: 'label' }).tagName).toBe('LABEL')
  expect(row({ as: 'label' }).classList).toContain('pressable')
  const fact = row({ as: 'div' })
  expect(fact.tagName).toBe('DIV')
  expect(fact.classList).not.toContain('pressable')
  // The app's own address is a page of it: no ↗, not in the link colour.
  const own = row({ href: '/captures/1' })
  expect(own.classList).toContain('text-text')
  expect(own.textContent).not.toContain('↗')
  const other = row({ href: 'https://example.test/' })
  expect(other.classList).toContain('text-link')
  expect(other.textContent).toContain('↗')
})
