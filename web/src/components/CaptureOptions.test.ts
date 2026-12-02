import { afterEach, describe, expect, it } from 'vitest'
import { createVaporApp, nextTick, shallowRef } from 'vue'
import {
  defaultOptions,
  fileLimits,
  optionsSummary,
  type Options,
} from '../capture-options'
import CaptureOptions from './CaptureOptions.vue'

let unmount = () => {}
afterEach(() => {
  unmount()
  unmount = () => {}
  document.body.replaceChildren()
})

function mount(props: Record<string, unknown> = {}) {
  const model = shallowRef<Options>(defaultOptions())
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(CaptureOptions, {
    // Vapor reads a root prop through a getter, handlers included.
    modelValue: () => model.value,
    'onUpdate:modelValue': () => (value: Options) => (model.value = value),
    ...Object.fromEntries(
      Object.entries(props).map(([key, value]) => [key, () => value]),
    ),
  })
  app.mount(el)
  unmount = () => app.unmount()
  const row = (text: string) =>
    [...el.querySelectorAll('label.row')].find((label) =>
      label.textContent?.trim().startsWith(text),
    )
  const toggle = async (text: string) => {
    row(text)!.querySelector('input')!.click()
    await nextTick()
  }
  const choose = async (text: string, value: string) => {
    const select = row(text)!.querySelector('select')!
    select.value = value
    select.dispatchEvent(new Event('change'))
    await nextTick()
  }
  const labels = () =>
    [...el.querySelectorAll('label.row')].map((label) =>
      label.firstElementChild!.firstChild!.textContent?.trim(),
    )
  return { el, model, row, toggle, choose, labels }
}

describe('on the link form', () => {
  it('folds under a summary of what differs from the defaults', async () => {
    const { el, model, toggle, choose } = mount({ collapsible: true })
    const summary = () => el.querySelector('.summary')?.textContent
    expect(el.querySelector('details')).not.toBeNull()
    expect(summary()).toBe('最新100条')
    await toggle('仅采集含图片或视频的动态')
    await choose('发布日期', '7')
    await toggle('抓关系网')
    expect(summary()).toBe('仅媒体 · 最近7天 · 抓关系网')
    expect(model.value).toEqual({
      ...defaultOptions(),
      media_only: true,
      since_days: 7,
      relations: true,
    })
    await choose('抓取范围', 'until_existing')
    expect(model.value).not.toHaveProperty('count')
    expect(summary()).toBe('抓到已有数据为止 · 仅媒体 · 最近7天 · 抓关系网')
  })

  it('a number for the newest and at most; all needs none', async () => {
    const { el, model, row, choose } = mount({ collapsible: true })
    const count = () => row('条数')?.querySelector('input')
    expect(count()?.value).toBe('100')
    await choose('抓取范围', 'max')
    count()!.value = '250'
    count()!.dispatchEvent(new Event('change'))
    await nextTick()
    expect(model.value).toMatchObject({ posts: 'max', count: 250 })
    expect(el.querySelector('.summary')?.textContent).toBe('最多250条')
    await choose('抓取范围', 'all')
    expect(count()).toBeUndefined()
    expect(model.value.posts).toBe('max')
    expect(model.value).not.toHaveProperty('count')
    expect(el.querySelector('.summary')?.textContent).toBe('全部动态')
  })
})

describe('the file size limit', () => {
  it('defaults to none and names a limit in the summary', async () => {
    const { el, model, row, choose } = mount({ collapsible: true })
    const select = () => row('文件大小上限')!.querySelector('select')!
    expect(select().value).toBe('0')
    expect(model.value.max_file_mb).toBe(0)
    expect([...select().options].map((o) => o.textContent?.trim())).toEqual([
      '不限',
      '50 MB',
      '100 MB',
      '200 MB',
      '500 MB',
      '1 GB',
      '2 GB',
      '4 GB',
    ])
    await choose('文件大小上限', '2048')
    expect(model.value.max_file_mb).toBe(2048)
    expect(el.querySelector('.summary')?.textContent).toBe('文件上限2 GB')
    // No limit is the default again, and the summary says nothing of it.
    await choose('文件大小上限', '0')
    expect(model.value.max_file_mb).toBe(0)
    expect(el.querySelector('.summary')?.textContent).toBe('最新100条')
  })

  it('offers a saved limit that is none of the choices', () => {
    expect(
      optionsSummary({ max_file_mb: 300 }, { profiles: false, posts: true }),
    ).toBe('文件上限300 MB')
    expect(fileLimits(300).map((l) => l.label)).toEqual([
      '不限',
      '50 MB',
      '100 MB',
      '200 MB',
      '300 MB',
      '500 MB',
      '1 GB',
      '2 GB',
      '4 GB',
    ])
  })
})

describe('in the update sheet', () => {
  it("shows a profile's sub-options only while fetch posts is on", async () => {
    const { model, toggle, labels } = mount({ posts: false })
    expect(labels()).toEqual([
      '抓动态',
      '抓取范围',
      '条数',
      '发布日期',
      '仅采集含图片或视频的动态',
      '包含引用和转发',
      '采集引用、转发的原帖',
      '抓关系网',
      '文件大小上限',
    ])
    await toggle('抓动态')
    expect(model.value.posts).toBe('none')
    expect(labels()).toEqual(['抓动态', '抓关系网', '文件大小上限'])
    // Back on, with the scope it had.
    await toggle('抓动态')
    expect(model.value).toMatchObject({ posts: 'latest', count: 100 })
  })

  it('a single post has only its references and the file size limit', () => {
    const { labels } = mount({ profiles: false })
    expect(labels()).toEqual(['采集引用、转发的原帖', '文件大小上限'])
  })

  it('hides fetch relations where no list can be read, and shows sizes where they can', () => {
    expect(mount({ relations: false }).labels()).not.toContain('抓关系网')
    unmount()
    const { row } = mount({ relationsHint: '关注 2 · 粉丝 6000' })
    expect(row('抓关系网')?.querySelector('.hint')?.textContent).toBe(
      '关注 2 · 粉丝 6000',
    )
  })

  it('is not collapsible there', () => {
    const { el } = mount()
    expect(el.querySelector('details')).toBeNull()
    expect(el.querySelector('summary')).toBeNull()
  })
})

describe('summary', () => {
  const all = { profiles: true, posts: true }
  it('names what applies to the target', () => {
    const options = {
      ...defaultOptions(),
      posts: 'none' as const,
      media_only: true,
      capture_references: false,
      relations: true,
    }
    expect(optionsSummary(options, all)).toBe('不抓动态 · 不抓原帖 · 抓关系网')
    expect(optionsSummary(options, { profiles: true, posts: false })).toBe(
      '不抓动态 · 抓关系网',
    )
    expect(optionsSummary(options, { profiles: false, posts: true })).toBe(
      '不抓原帖',
    )
    expect(
      optionsSummary(defaultOptions(), { profiles: false, posts: true }),
    ).toBe('')
    expect(
      optionsSummary(
        { ...defaultOptions(), include_shared: false, count: 20 },
        all,
      ),
    ).toBe('最新20条 · 不含引用和转发')
  })
})
