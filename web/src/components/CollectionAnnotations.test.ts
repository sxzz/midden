import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { toastState } from '../composables/useToast'
import { haptic } from '../haptics'
import { mockApi } from '../testing/api'
import CollectionAnnotations from './CollectionAnnotations.vue'
import CollectionFilters from './CollectionFilters.vue'
import type { Tag } from '../api'
/** The router's navigation guards, run by `leave()` as a navigation would. */
const guards = new Set<() => void>()
vi.mock('vue-router', () => ({
  useRouter: () => ({
    beforeEach(guard: () => void) {
      guards.add(guard)
      return () => guards.delete(guard)
    },
  }),
}))
const leave = () => guards.forEach((guard) => guard())
vi.mock('../haptics', async (original) => ({
  ...(await original<typeof import('../haptics')>()),
  haptic: vi.fn(),
}))
/** The failure toast's text, and that it came with the error feedback. */
const failure = () =>
  vi.mocked(haptic).mock.calls.some(([kind]) => kind === 'error')
    ? toastState.value?.text
    : undefined
let unmount = () => {}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  toastState.value = undefined
  vi.resetAllMocks()
})
function mount(
  component: Parameters<typeof createVaporApp>[0],
  props: Record<string, unknown>,
) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(component, props)
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return el
}
async function input(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
/** Whatever carries this visible text, the way a reader would find it. */
function find(el: HTMLElement, selector: string, text: string) {
  return [...el.querySelectorAll<HTMLElement>(selector)].find(
    (node) => node.textContent?.trim() === text,
  )
}
function press(el: HTMLElement, selector: string, text: string) {
  const target = find(el, selector, text)
  if (!target) throw new Error(`no ${selector} reading “${text}”`)
  target.click()
}
/** The section's one progress, shown for a slow save of either part. */
const busy = (el: HTMLElement) => el.querySelector('[aria-label="正在保存"]')
const checked = (el: HTMLElement, tag: string) =>
  find(el, 'label', tag)?.querySelector<HTMLInputElement>('input')?.checked
const chips = (el: HTMLElement) =>
  [...el.querySelectorAll('label')].map((label) => label.textContent?.trim())
const blur = (el: HTMLElement) =>
  el.querySelector('textarea')!.dispatchEvent(new Event('blur'))
/** A request the test holds open, to observe what happens mid-flight. */
function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}
/** A server keeping one annotation, recording every PATCH it receives. */
function server(initial: { note: string; tags: Tag[] }) {
  const request = mockApi()
  const state = { annotation: initial, sent: [] as unknown[] }
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return state.annotation.tags
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body))
      state.sent.push(body)
      state.annotation = {
        note: body.note ?? state.annotation.note,
        tags: body.tag_names
          ? body.tag_names.map((name: string) => ({ id: name, name }))
          : state.annotation.tags,
      }
    }
    return state.annotation
  })
  return { request, state }
}
it('saves the note by itself once typing pauses, writing nothing else', async () => {
  const saved = vi.fn()
  const { request, state } = server({
    note: '原备注',
    tags: [{ id: 'old', name: '原标签' }],
  })
  const el = mount(CollectionAnnotations, {
    id: 'collection',
    onSaved: () => saved,
  })
  await vi.waitFor(() =>
    expect(el.querySelector('textarea')?.value).toBe('原备注'),
  )
  // No button and no label: the placeholder names the box.
  expect(find(el, 'button', '保存备注')).toBeUndefined()
  expect(el.querySelector('textarea')?.getAttribute('aria-label')).toBe('备注')
  await input(el.querySelector('textarea')!, '新')
  await input(el.querySelector('textarea')!, '新备注')
  expect(state.sent).toEqual([])
  await vi.waitFor(() => expect(state.sent).toEqual([{ note: '新备注' }]), {
    timeout: 2000,
  })
  expect(request).toHaveBeenCalledWith('/collections/collection/annotation', {
    method: 'PATCH',
    body: JSON.stringify({ note: '新备注' }),
  })
  await vi.waitFor(() => expect(el.textContent).toContain('已保存'))
  expect(saved).toHaveBeenCalledTimes(1)
  // The next keystroke takes the confirmation away until it is saved too.
  await input(el.querySelector('textarea')!, '新备注二')
  expect(el.textContent).not.toContain('已保存')
})
it('saves the note at once when the box loses focus or the card folds', async () => {
  const { state } = server({ note: '', tags: [] })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  await input(el.querySelector('textarea')!, '甲')
  blur(el)
  await vi.waitFor(() => expect(state.sent).toEqual([{ note: '甲' }]))
  // Folding writes it straight away, well inside the pause.
  await input(el.querySelector('textarea')!, '乙')
  el.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click()
  await vi.waitFor(() =>
    expect(state.sent).toEqual([{ note: '甲' }, { note: '乙' }]),
  )
  // Nothing changed since: blurring again sends nothing.
  blur(el)
  await nextTick()
  expect(state.sent).toHaveLength(2)
})
it('writes a note left mid-pause when the route changes', async () => {
  const { state } = server({ note: '', tags: [] })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  await input(el.querySelector('textarea')!, '换页前')
  leave()
  await vi.waitFor(() => expect(state.sent).toEqual([{ note: '换页前' }]))
  // Unmounted, it stops listening.
  unmount()
  unmount = () => {}
  expect(guards.size).toBe(0)
})
it('writes a note left mid-pause when the component goes away', async () => {
  const { state } = server({ note: '', tags: [] })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  await input(el.querySelector('textarea')!, '离开前')
  unmount()
  unmount = () => {}
  await vi.waitFor(() => expect(state.sent).toEqual([{ note: '离开前' }]))
})
it('writes an edit made while a note save is in flight right after it', async () => {
  const request = mockApi()
  const sent: string[] = []
  const open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return []
    if (options.method === 'PATCH') {
      const { note } = JSON.parse(String(options.body))
      sent.push(note)
      if (sent.length === 1) await open.promise
      return { note, tags: [] }
    }
    return { note: '', tags: [] }
  })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  await input(el.querySelector('textarea')!, '一')
  blur(el)
  await vi.waitFor(() => expect(sent).toEqual(['一']))
  await input(el.querySelector('textarea')!, '一二')
  blur(el)
  await nextTick()
  expect(sent).toEqual(['一'])
  open.release()
  await vi.waitFor(() => expect(sent).toEqual(['一', '一二']))
  await vi.waitFor(() => expect(el.textContent).toContain('已保存'))
})
it('rolls a failed note save back, with the failure toast', async () => {
  const { request, state } = server({
    note: '原备注',
    tags: [{ id: 'old', name: '原标签' }],
  })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() =>
    expect(el.querySelector('textarea')?.value).toBe('原备注'),
  )
  await input(el.querySelector('textarea')!, '新备注')
  request.mockRejectedValueOnce(new Error('备注写入失败'))
  blur(el)
  await vi.waitFor(() => expect(failure()).toBe('备注写入失败'))
  expect(el.querySelector('textarea')?.value).toBe('原备注')
  // No message of its own in the section: the toast says it.
  expect(el.textContent).not.toContain('备注写入失败')
  expect(el.textContent).not.toContain('已保存')
  // The tags still save themselves.
  press(el, 'label', '原标签')
  await vi.waitFor(() => expect(state.annotation.tags).toEqual([]))
  expect(state.annotation.note).toBe('原备注')
})
it('keeps text typed on during a failed note save, and writes it next', async () => {
  const request = mockApi()
  const sent: string[] = []
  const open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return []
    if (options.method === 'PATCH') {
      const { note } = JSON.parse(String(options.body))
      sent.push(note)
      if (sent.length === 1) {
        await open.promise
        throw new Error('网络故障')
      }
      return { note, tags: [] }
    }
    return { note: '', tags: [] }
  })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  await input(el.querySelector('textarea')!, '一')
  blur(el)
  await vi.waitFor(() => expect(sent).toEqual(['一']))
  await input(el.querySelector('textarea')!, '一二')
  open.release()
  await vi.waitFor(() => expect(failure()).toBe('网络故障'))
  // Newer than what failed, so it is not rolled back but written.
  expect(el.querySelector('textarea')?.value).toBe('一二')
  await vi.waitFor(() => expect(sent).toEqual(['一', '一二']), {
    timeout: 2000,
  })
  await vi.waitFor(() => expect(el.textContent).toContain('已保存'))
})
it('applies tag edits at once and keeps the list in place while they save', async () => {
  const saved = vi.fn()
  const request = mockApi()
  const vocabulary = [
    { id: 'a', name: '甲' },
    { id: 'b', name: '乙' },
  ]
  let stored: Tag[] = [vocabulary[0]!]
  const sent: string[][] = []
  let open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return vocabulary
    if (options.method === 'PATCH') {
      const names: string[] = JSON.parse(String(options.body)).tag_names
      sent.push(names)
      await open.promise
      // The server drops a tag nothing uses any more, and makes new ones.
      stored = names.map(
        (name) =>
          vocabulary.find((tag) => tag.name === name) ?? {
            id: `id-${name}`,
            name,
          },
      )
    }
    return { note: '', tags: stored }
  })
  const el = mount(CollectionAnnotations, {
    id: 'collection',
    onSaved: () => saved,
  })
  await vi.waitFor(() => expect(checked(el, '甲')).toBe(true))
  const before = request.mock.calls.length
  press(el, 'label', '甲')
  await nextTick()
  expect(checked(el, '甲')).toBe(false)
  expect(chips(el)).toEqual(['甲', '乙'])
  await vi.waitFor(() => expect(sent).toEqual([[]]))
  open.release()
  await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  // Removed, the tag stays offered, unchosen; nothing reloads the vocabulary.
  expect(chips(el)).toEqual(['甲', '乙'])
  open = deferred()
  const field = el.querySelector<HTMLInputElement>('[aria-label="新标签名称"]')!
  await input(field, '丙')
  // The Enter that commits an input method's text creates nothing.
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    const key = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...init,
    })
    field.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(false)
  }
  await nextTick()
  expect(chips(el)).toEqual(['甲', '乙'])
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  )
  await nextTick()
  expect(chips(el)).toEqual(['甲', '乙', '丙'])
  expect(checked(el, '丙')).toBe(true)
  await vi.waitFor(() => expect(sent).toEqual([[], ['丙']]))
  open.release()
  await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(2))
  expect(chips(el)).toEqual(['甲', '乙', '丙'])
  expect(checked(el, '丙')).toBe(true)
  expect(request.mock.calls.slice(before).map(([path]) => path)).toEqual([
    '/collections/collection/annotation',
    '/collections/collection/annotation',
  ])
})
it('rolls tag edits back when the save fails', async () => {
  const request = mockApi()
  request.mockImplementation(async (path) => {
    if (path === '/tags') return [{ id: 'old', name: '原标签' }]
    return { note: '', tags: [{ id: 'old', name: '原标签' }] }
  })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() => expect(checked(el, '原标签')).toBe(true))
  request.mockRejectedValueOnce(new Error('网络故障'))
  press(el, 'label', '原标签')
  await nextTick()
  expect(checked(el, '原标签')).toBe(false)
  await vi.waitFor(() => expect(failure()).toBe('网络故障'))
  expect(checked(el, '原标签')).toBe(true)
  // A tag created for a failed save never came to exist.
  request.mockRejectedValueOnce(new Error('网络故障'))
  await input(el.querySelector('[aria-label="新标签名称"]')!, '新标签')
  press(el, 'button', '创建')
  await nextTick()
  expect(chips(el)).toEqual(['原标签', '新标签'])
  await vi.waitFor(() => expect(chips(el)).toEqual(['原标签']))
  expect(vi.mocked(haptic)).toHaveBeenCalledTimes(2)
  // The section keeps no message of its own.
  expect(el.textContent).not.toContain('网络故障')
})
it('coalesces a burst of tag edits into the last one', async () => {
  const saved = vi.fn()
  const request = mockApi()
  const vocabulary = [
    { id: 'a', name: '甲' },
    { id: 'b', name: '乙' },
  ]
  const sent: string[][] = []
  let stored: Tag[] = []
  const open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return vocabulary
    if (options.method === 'PATCH') {
      const names: string[] = JSON.parse(String(options.body)).tag_names
      sent.push(names)
      if (sent.length === 1) await open.promise
      stored = vocabulary.filter((tag) => names.includes(tag.name))
    }
    return { note: '', tags: stored }
  })
  const el = mount(CollectionAnnotations, {
    id: 'collection',
    onSaved: () => saved,
  })
  await vi.waitFor(() => expect(el.textContent).toContain('甲'))
  press(el, 'label', '甲')
  await vi.waitFor(() => expect(sent).toEqual([['甲']]))
  await vi.waitFor(() => expect(busy(el)).not.toBeNull())
  // Two more edits land while that first write is still open. They must not
  // race it, and the last one must still reach the server.
  press(el, 'label', '乙')
  press(el, 'label', '甲')
  await nextTick()
  expect(sent).toEqual([['甲']])
  open.release()
  await vi.waitFor(() => expect(sent).toEqual([['甲'], ['乙']]))
  // The progress notice goes away once nothing is left to drain.
  await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(busy(el)).toBeNull())
  expect(checked(el, '乙')).toBe(true)
  expect(checked(el, '甲')).toBe(false)
  expect(stored).toEqual([{ id: 'b', name: '乙' }])
  // Only the write that survived the burst reports a save.
  expect(saved).toHaveBeenCalledTimes(1)
})
it('restores a tag reselected while its removal was still in flight', async () => {
  const request = mockApi()
  const vocabulary = [{ id: 'a', name: '甲' }]
  const sent: string[][] = []
  let stored: Tag[] = [...vocabulary]
  const open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return vocabulary
    if (options.method === 'PATCH') {
      const names: string[] = JSON.parse(String(options.body)).tag_names
      sent.push(names)
      if (sent.length === 1) await open.promise
      stored = vocabulary.filter((tag) => names.includes(tag.name))
    }
    return { note: '', tags: stored }
  })
  const saved = vi.fn()
  const el = mount(CollectionAnnotations, {
    id: 'collection',
    onSaved: () => saved,
  })
  await vi.waitFor(() => expect(checked(el, '甲')).toBe(true))
  press(el, 'label', '甲')
  await vi.waitFor(() => expect(sent).toEqual([[]]))
  // Putting the tag back mid-flight leaves the chips looking like the baseline
  // the removal started from, so the confirmed removal has to be written back
  // rather than mistaken for what the server already holds.
  press(el, 'label', '甲')
  open.release()
  await vi.waitFor(() => expect(sent).toEqual([[], ['甲']]))
  await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(busy(el)).toBeNull())
  expect(checked(el, '甲')).toBe(true)
  expect(stored).toEqual(vocabulary)
})
it('lets a note save and a tag autosave finish without overwriting each other', async () => {
  const request = mockApi()
  const vocabulary = [{ id: 'old', name: '原标签' }]
  let stored = { note: '原备注', tags: vocabulary as Tag[] }
  const sent: unknown[] = []
  const open = deferred()
  request.mockImplementation(async (path, options) => {
    if (path === '/tags') return vocabulary
    if (options.method !== 'PATCH') return stored
    const body = JSON.parse(String(options.body))
    sent.push(body)
    if (body.tag_names) {
      stored = {
        ...stored,
        tags: vocabulary.filter((tag) => body.tag_names.includes(tag.name)),
      }
      return stored
    }
    // This answer was computed before the tag edit reached the server, so its
    // tags are already stale by the time the note save sees it.
    const stale = { note: body.note, tags: stored.tags }
    await open.promise
    stored = { ...stored, note: body.note }
    return stale
  })
  const saved = vi.fn()
  const el = mount(CollectionAnnotations, {
    id: 'collection',
    onSaved: () => saved,
  })
  await vi.waitFor(() =>
    expect(el.querySelector('textarea')?.value).toBe('原备注'),
  )
  await input(el.querySelector('textarea')!, '新备注')
  blur(el)
  await vi.waitFor(() => expect(sent).toEqual([{ note: '新备注' }]))
  // The chips finish their own write while the note is still open.
  press(el, 'label', '原标签')
  await vi.waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  expect(sent).toEqual([{ note: '新备注' }, { tag_names: [] }])
  expect(checked(el, '原标签')).toBe(false)
  // One state for both: still saving while the note is in flight.
  await vi.waitFor(() => expect(busy(el)).not.toBeNull())
  expect(el.textContent).not.toContain('已保存')
  open.release()
  await vi.waitFor(() => expect(busy(el)).toBeNull())
  await nextTick()
  // The note's stale answer must not put the removed tag back.
  expect(checked(el, '原标签')).toBe(false)
  expect(el.textContent).toContain('已保存')
  expect(el.querySelector('textarea')?.value).toBe('新备注')
  expect(stored).toEqual({ note: '新备注', tags: [] })
})
it('sizes the note to its own text instead of a fixed box', async () => {
  mockApi().mockImplementation(async (path) =>
    path === '/tags' ? [] : { note: '第一行', tags: [] },
  )
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await vi.waitFor(() =>
    expect(el.querySelector('textarea')?.value).toBe('第一行'),
  )
  // jsdom never lays text out, so the measurement itself is all we can see:
  // an explicit height means the note was fitted rather than left at `rows`.
  const area = el.querySelector('textarea')!
  await vi.waitFor(() => expect(area.style.height).not.toBe(''))
  area.style.height = ''
  await input(area, '第一行\n第二行')
  await vi.waitFor(() => expect(area.style.height).not.toBe(''))
})
it('asks for a first tag when the account has none', async () => {
  mockApi().mockImplementation(async (path) =>
    path === '/tags' ? [] : { note: '', tags: [] },
  )
  const el = mount(CollectionAnnotations, { id: 'collection' })
  // Without tags there is just the field to make the first one.
  await vi.waitFor(() =>
    expect(el.querySelector('[aria-label="新标签名称"]')).not.toBeNull(),
  )
  expect(el.textContent).not.toContain('暂无')
})
it('submits and clears a tag filter together with the existing filters', async () => {
  mockApi().mockImplementation(async (path) =>
    path === '/tags' ? [{ id: 'tag', name: '研究' }] : { items: [] },
  )
  const search = vi.fn()
  const el = mount(CollectionFilters, {
    query: 'q=test',
    onSearch: () => search,
  })
  el.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click()
  await vi.waitFor(() => expect(el.textContent).toContain('研究'))
  press(el, 'button', '研究')
  await nextTick()
  expect(new URLSearchParams(search.mock.calls[0]![0]).get('tag')).toBe('tag')
  expect(new URLSearchParams(search.mock.calls[0]![0]).get('q')).toBe('test')
  press(el, 'button', '清除')
  expect(search).toHaveBeenLastCalledWith('')
  await nextTick()
  // Clearing puts the choice back on "All", not just in the query string.
  expect(find(el, 'button', '全部')!.getAttribute('aria-pressed')).toBe('true')
  expect(find(el, 'button', '研究')!.className).not.toContain('include')
})
it('shows one placeholder for the whole section while it loads', async () => {
  const open = deferred()
  mockApi().mockImplementation(async (path) => {
    await open.promise
    return path === '/tags' ? [] : { note: '', tags: [] }
  })
  const el = mount(CollectionAnnotations, { id: 'collection' })
  await nextTick()
  const placeholders = el.querySelectorAll('[aria-busy="true"]')
  expect(placeholders).toHaveLength(1)
  expect(placeholders[0]!.getAttribute('aria-label')).toBe('正在加载我的整理')
  expect(placeholders[0]!.querySelectorAll('.skeleton')).toHaveLength(1)
  expect(el.querySelector('textarea')).toBeNull()
  open.release()
  await vi.waitFor(() => expect(el.querySelector('textarea')).not.toBeNull())
  expect(el.querySelector('[aria-busy="true"]')).toBeNull()
})
it('starts open with no tags heading, and folded says what it holds', async () => {
  mockApi().mockImplementation(async (path) =>
    path === '/tags'
      ? [{ id: 'a', name: '甲' }]
      : { note: '原备注', tags: [{ id: 'a', name: '甲' }] },
  )
  const el = mount(CollectionAnnotations, { id: 'collection' })
  const toggle = el.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await vi.waitFor(() => expect(toggle.textContent).toContain('有备注 · 甲'))
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const form = el.querySelector<HTMLElement>('form')!
  expect(form.style.display).toBe('')
  // The chips and the new tag's pill say what they are.
  expect(form.textContent).not.toContain('标签')
  toggle.click()
  await nextTick()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(form.style.display).toBe('none')
  expect(toggle.textContent).toContain('有备注 · 甲')
})
