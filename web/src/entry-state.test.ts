import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createVaporApp,
  defineVaporComponent,
  nextTick,
  shallowRef,
  type ShallowRef,
} from 'vue'
import {
  arriveAt,
  copyEntryState,
  entryId,
  forgetEntries,
  leaveEntry,
  MAX_ENTRIES,
  onEntryArrive,
  onEntryLeave,
  readEntryState,
  reloadEntries,
  resetEntries,
  useEntryPages,
  useEntrySnapshot,
  useEntryState,
  writeEntryState,
  type Arrival,
} from './entry-state'
import EntryHost from './testing/EntryHost.vue'

beforeEach(() => resetEntries())
let unmount = () => {}
afterEach(() => {
  unmount()
  unmount = () => {}
})
/** Mount a component's setup, as a view of the page shown or of `entry`. */
function mount<T>(setup: () => T, entry?: string | (() => string)) {
  let result!: T
  const inner = defineVaporComponent(() => {
    result = setup()
    return []
  })
  const id = typeof entry === 'string' ? () => entry : entry
  // A Vapor app's props are getters, hence a getter of each function.
  const app = createVaporApp(EntryHost, {
    is: () => inner,
    ...(id && { entry: () => id }),
  })
  app.mount(document.createElement('div'))
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return result
}

describe('the state of each page', () => {
  it('is kept by name under the page shown, each page its own', () => {
    arriveAt('a', 'new')
    writeEntryState('scroll', 120)
    writeEntryState('viewer', 'asset-1')
    arriveAt('b', 'new')
    expect(readEntryState('scroll')).toBeUndefined()
    writeEntryState('scroll', 40)
    expect(readEntryState('scroll', 'a')).toBe(120)
    arriveAt('a', 'return')
    expect(readEntryState('scroll')).toBe(120)
    // Nothing kept is nothing stored.
    writeEntryState('viewer', undefined)
    expect(readEntryState('viewer')).toBeUndefined()
    forgetEntries(['a'])
    expect(readEntryState('scroll')).toBeUndefined()
    expect(readEntryState('scroll', 'b')).toBe(40)
  })

  it('starts a page brought back in a new entry as it was left', () => {
    arriveAt('a', 'new')
    writeEntryState('view', { y: 120 })
    copyEntryState('a', 'b')
    arriveAt('b', 'return', 'a')
    expect(readEntryState('view')).toEqual({ y: 120 })
    // From there each goes its own way.
    writeEntryState('view', { y: 480 })
    expect(readEntryState('view', 'a')).toEqual({ y: 120 })
    // An entry that keeps something already is left alone.
    copyEntryState('a', 'b')
    expect(readEntryState('view', 'b')).toEqual({ y: 480 })
    copyEntryState(undefined, 'c')
    expect(readEntryState('view', 'c')).toBeUndefined()
  })

  it('lets the least recently shown pages go', () => {
    for (let n = 0; n < MAX_ENTRIES; n++) {
      arriveAt(`p${n}`, 'new')
      writeEntryState('n', n)
    }
    // Shown again, the first is the last to go.
    arriveAt('p0', 'return')
    arriveAt('next', 'new')
    writeEntryState('n', -1)
    expect(readEntryState('n', 'p0')).toBe(0)
    expect(readEntryState('n', 'p1')).toBeUndefined()
    expect(readEntryState('n', 'p2')).toBe(2)
    expect(readEntryState('n', 'next')).toBe(-1)
  })

  it('lasts through a reload, written when the page is left', () => {
    arriveAt('a', 'new')
    let y = 300
    const stop = onEntryLeave(() => writeEntryState('scroll', y))
    leaveEntry()
    y = 500
    stop()
    // What a reload reads back is what was written on leaving.
    reloadEntries()
    expect(readEntryState('scroll', 'a')).toBe(300)
    // Unreadable storage is no state at all.
    sessionStorage.setItem('midden.entries', '{')
    reloadEntries()
    expect(readEntryState('scroll', 'a')).toBeUndefined()
  })

  it('tells how the page shown was arrived at', () => {
    const seen: [string, Arrival][] = []
    const stop = onEntryArrive((arrival) => seen.push([entryId.value, arrival]))
    arriveAt('a', 'new')
    arriveAt('a', 'same')
    arriveAt('b', 'return')
    stop()
    arriveAt('c', 'new')
    expect(seen).toEqual([
      ['a', 'new'],
      ['a', 'same'],
      ['b', 'return'],
    ])
  })
})
/** Each page read is a turn of the scheduler. */
async function settled() {
  for (let turn = 0; turn < 6; turn++) await nextTick()
}

describe('in a component', () => {
  it('a ref starts as its page left it, the same address opened twice apart', async () => {
    arriveAt('a', 'new')
    let expanded = mount(() => useEntryState('expanded:1', false))
    expect(expanded.value).toBe(false)
    expanded.value = true
    unmount()
    // Another page of the same address starts anew.
    arriveAt('b', 'new')
    expanded = mount(() => useEntryState('expanded:1', false))
    expect(expanded.value).toBe(false)
    unmount()
    // Back on the first, a view made anew has it as it was.
    arriveAt('a', 'return')
    expanded = mount(() => useEntryState('expanded:1', false))
    expect(expanded.value).toBe(true)
    // Back at its default, nothing is kept.
    expanded.value = false
    await nextTick()
    expect(readEntryState('expanded:1')).toBeUndefined()
  })

  it('belongs to the page of its frame, whichever page is shown when it mounts', () => {
    arriveAt('a', 'new')
    writeEntryState('tab', 'data')
    arriveAt('b', 'new')
    const tab = mount(() => useEntryState('tab', 'profile'), 'a')
    expect(tab.value).toBe('data')
    tab.value = 'follows'
    expect(readEntryState('tab', 'a')).toBe('follows')
    expect(readEntryState('tab', 'b')).toBeUndefined()
  })

  it('takes what another entry keeps when its view is shown for that one', async () => {
    arriveAt('a', 'new')
    writeEntryState('tab', 'data')
    copyEntryState('a', 'b')
    const shown = shallowRef('b')
    const tab = mount(
      () => useEntryState('tab', 'profile'),
      () => shown.value,
    )
    expect(tab.value).toBe('data')
    tab.value = 'follows'
    expect(readEntryState('tab', 'a')).toBe('data')
    // The view of a page shown again for its earlier entry.
    shown.value = 'a'
    await nextTick()
    expect(tab.value).toBe('data')
    shown.value = 'b'
    await nextTick()
    expect(tab.value).toBe('follows')
  })

  it('reads a snapshot when the page is left and hands it back to a new view', () => {
    arriveAt('a', 'new')
    let width = 0
    const restored: number[] = []
    const use = () =>
      useEntrySnapshot<number>(
        'width',
        () => width || undefined,
        (value) => restored.push(value),
      )
    mount(use)
    expect(restored).toEqual([])
    width = 480
    leaveEntry()
    unmount()
    // Unmounted, it is no longer asked.
    width = 10
    leaveEntry()
    mount(use)
    expect(restored).toEqual([480])
  })

  it('reads a list on until it is as long as the page left it', async () => {
    arriveAt('a', 'new')
    interface List {
      items: ShallowRef<number>
      loading: ShallowRef<boolean>
      asked: number
    }
    const use = (end = 100): List => {
      const list: List = {
        items: shallowRef(0),
        loading: shallowRef(false),
        asked: 0,
      }
      useEntryPages('list', {
        count: () => list.items.value,
        loading: () => list.loading.value,
        next: () => list.items.value < end,
        more: () => {
          list.asked++
          list.items.value += 10
        },
      })
      return list
    }
    let list = mount(use)
    list.items.value = 35
    leaveEntry()
    unmount()
    // A new view reads its first page itself, then is read on.
    list = mount(use)
    await nextTick()
    expect(list.asked).toBe(0)
    list.loading.value = true
    list.items.value = 10
    await nextTick()
    expect(list.asked).toBe(0)
    list.loading.value = false
    await settled()
    expect(list.items.value).toBe(40)
    expect(list.asked).toBe(3)
    // Once there, later pages are the reader's to ask for.
    list.items.value = 5
    await settled()
    expect(list.asked).toBe(3)
    unmount()
    // A list that ends sooner stops there.
    list = mount(() => use(20))
    list.items.value = 10
    await settled()
    expect(list.items.value).toBe(20)
  })
})
