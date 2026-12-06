import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick, type Component } from 'vue'
import { mockApi } from '../testing/api'
import KeepAliveHost from '../testing/KeepAliveHost.vue'
import StorageView from './StorageView.vue'
import type { StorageReport } from '../api'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})

let unmount = () => {}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (
    this: HTMLDialogElement,
  ) {
    this.open = true
  })
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false
  })
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(component: Component) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(KeepAliveHost, {
    is: () => component,
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return el
}
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}
const titles = (el: HTMLElement) =>
  [...el.querySelectorAll('h2')].map((h2) => h2.textContent?.trim())
/** The text of each element, apart. */
function text(el: Element) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  while (walker.nextNode()) {
    const part = walker.currentNode.textContent?.replaceAll(/\s+/g, ' ').trim()
    if (part) parts.push(part)
  }
  return parts.join(' ')
}
const button = (el: HTMLElement, label: string) =>
  [...el.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(label),
  )!

const GiB = 2 ** 30
const today = new Date().toISOString().slice(0, 10)
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)

const LOCAL: StorageReport['local'] = {
  database: {
    bytes: 2.3 * GiB,
    page_size: 4096,
    pages: 600_000,
    freelist_pages: 1000,
    wal_bytes: 4 * 2 ** 20,
  },
  deploy_backups: { files: 1, bytes: 2.3 * GiB },
  disk: { free_bytes: 120 * GiB, total_bytes: 460 * GiB },
}
const ALERTS = { cost_usd: 5, free_disk_gb: 10, db_gb: 5, ops_percent: 80 }
const day = (d: string, bytes: number) => ({
  day: d,
  r2: {
    midden: { bytes, objects: 100, class_a: 10, class_b: 20 },
    'private-bucket': { bytes: bytes / 2, objects: 5, class_a: 3, class_b: 0 },
  },
  db_bytes: 2 * GiB,
  thumbnail_bytes: GiB,
  free_bytes: 100 * GiB,
})

const FULL: StorageReport = {
  r2: {
    fetched_at: new Date().toISOString(),
    buckets: [
      {
        name: 'midden',
        day: today,
        bytes: 40 * GiB,
        objects: 45_678,
        class_a: 12_345,
        class_b: 234_567,
      },
      {
        name: 'private-bucket',
        day: today,
        bytes: 11 * GiB,
        objects: 300,
        class_a: 30_000,
        class_b: 400,
      },
    ],
  },
  cost: {
    start: '2026-11-21',
    end: '2026-12-21',
    days: 26,
    storage: { used: 20, free: 10, billable: 10, usd: 0.15 },
    class_a: { used: 1_500_000, free: 1_000_000, billable: 500_000, usd: 2.25 },
    class_b: { used: 2_000_000, free: 10_000_000, billable: 0, usd: 0 },
    usd: 2.4,
  },
  billing: {
    anchor: '2026-11-21',
    cycle: {
      start: '2026-11-21',
      end: '2026-12-21',
      length: 30,
      anchored: true,
    },
  },
  local: LOCAL,
  media_store: 'local',
  thumbnails: {
    count: 34_567,
    bytes: 1.2 * GiB,
    local_count: 34_567,
    local_bytes: 1.2 * GiB,
  },
  composition: {
    computed_at: '2026-11-26T03:00:00.000Z',
    seconds: 18.2,
    total_bytes: 2.3 * GiB,
    items: [
      { name: 'revisions', type: 'table', table: 'revisions', bytes: GiB },
      {
        name: 'catalog_search',
        type: 'index',
        table: 'catalog',
        bytes: 0.5 * GiB,
      },
    ],
    rest: { count: 40, bytes: 0.8 * GiB },
    media: { files: 35_000, bytes: 1.3 * GiB },
  },
  composition_job: null,
  history: [day(yesterday, 39 * GiB), day(today, 40 * GiB)],
  alerts: ALERTS,
}

function api(report: StorageReport) {
  let alerts = { ...report.alerts }
  let billing = report.billing
  return mockApi((path, request) => {
    if (path.startsWith('/storage/billing') && request.method === 'PUT') {
      const { anchor } = JSON.parse(request.body!) as { anchor: string | null }
      billing = { ...billing, anchor }
      return { anchor }
    }
    if (path.startsWith('/storage/alerts') && request.method === 'PUT') {
      alerts = { ...alerts, ...JSON.parse(request.body!) }
      return alerts
    }
    if (path.startsWith('/storage')) return { ...report, alerts, billing }
    return
  })
}

describe('Storage Usage', () => {
  it('counts thumbnails under R2 and not under local when the media store is R2', async () => {
    api({
      ...FULL,
      media_store: 'r2',
      thumbnails: {
        count: 34_567,
        bytes: 1.2 * GiB,
        local_count: 1000,
        local_bytes: 30 * 2 ** 20,
      },
    })
    const el = mount(StorageView)
    await settle()
    const section = (title: string) =>
      text(
        [...el.querySelectorAll('section')].find((s) =>
          s.querySelector('h2')?.textContent?.startsWith(title),
        )!,
      )
    expect(section('R2')).toContain('缩略图 34,567个 · 1.2 GB')
    expect(section('本机')).not.toContain('缩略图')
  })

  it('shows thumbnails under R2 even without the analytics', async () => {
    api({
      ...FULL,
      r2: null,
      cost: null,
      media_store: 'r2',
      thumbnails: { count: 10, bytes: 2048, local_count: 0, local_bytes: 0 },
    })
    const el = mount(StorageView)
    await settle()
    expect(titles(el)).toEqual(['R2', '本机', '数据库', '趋势', '提醒阈值'])
    const page = text(el)
    expect(page).toContain('缩略图 10个 · 2.0 KB')
    expect(page).not.toContain('Cloudflare')
    expect(button(el, '刷新')).toBeUndefined()
  })

  it('groups R2, the bill, this machine, the database, trends and thresholds', async () => {
    api(FULL)
    const el = mount(StorageView)
    await settle()
    expect(titles(el)).toEqual([
      'R2本期（11-21 – 12-21）',
      '本机',
      '数据库',
      '趋势',
      '提醒阈值',
    ])
    const page = text(el)
    // The bill and its figures are cards of the R2 section: number first,
    // then the free tier and the cost.
    expect(page).toContain('本期（11-21 – 12-21）')
    expect(page).toContain('本期费用 $2.40')
    expect(page).toContain('Class A操作 $2.25 150.0 万 免费 100 万 已用 150%')
    expect(page).toContain('Class B操作 $0.00 200.0 万 免费 1,000 万 已用 20%')
    expect(page).toContain('存储 $0.15 20 GB·月 免费 10 GB·月 已用 200%')
    // The buckets stay below, smaller.
    expect(page).toContain(
      'midden 40.0 GB · 45,678个对象 · Class A 1.2 万 · Class B 23.5 万',
    )
    expect(page).toContain('private-bucket 11.0 GB')
    expect(page).toContain('可用磁盘 共460.0 GB 120.0 GB')
    expect(page).toContain('缩略图 34,567个 1.2 GB')
    expect(page).toContain('部署前的数据库备份 1个文件 2.3 GB')
    expect(page).toContain('revisions 表 1.0 GB 43%')
    expect(page).toContain('catalog_search 索引 · catalog 512.0 MB')
    expect(page).toContain('其余40个')
    expect(page).toContain('用时18秒')
    // The largest collections are the library sorted by storage.
    const largest = [...el.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('按占用空间排列收藏'),
    )!
    expect(largest.getAttribute('href')).toBe('/?sort=storage')
    // Each bucket's storage, the day's operations and the local figures.
    expect(
      [...el.querySelectorAll('.trend h3')].map((h) => h.textContent),
    ).toEqual([
      'R2存储 · midden',
      'R2存储 · private-bucket',
      'R2 Class A操作',
      'R2 Class B操作',
      '数据库文件',
      '缩略图',
      '可用磁盘',
    ])
    expect(
      [...el.querySelectorAll('.segments span')].map((s) => s.textContent),
    ).toEqual(['30天', '90天', '全部'])
  })

  it('names the cycle, and says when it is only the calendar month', async () => {
    api(FULL)
    const anchored = mount(StorageView)
    await settle()
    expect(text(anchored)).toContain('本期（11-21 – 12-21）')
    expect(text(anchored)).not.toContain('未设置计费周期起始日')
    api({
      ...FULL,
      billing: { ...FULL.billing, anchor: null },
      cost: { ...FULL.cost!, start: '2026-11-01', end: '2026-12-01' },
    })
    const el = mount(StorageView)
    await settle()
    expect(text(el)).toContain('本期（2026年11月）')
    expect(text(el)).toContain('未设置计费周期起始日')
    expect(text(button(el, '计费周期起始日'))).toContain('未设置')
  })

  it('sets and clears the first day of the billing cycle', async () => {
    const calls = api({
      ...FULL,
      billing: { ...FULL.billing, anchor: null },
    })
    const el = mount(StorageView)
    await settle()
    button(el, '计费周期起始日').click()
    await settle()
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    const submit = async (value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input'))
      el.querySelector<HTMLFormElement>('dialog[open] form')!.requestSubmit()
      await settle()
      await settle()
    }
    await submit('2026-02-30')
    expect(text(el.querySelector('dialog[open]')!)).toContain('日期')
    await submit('2026-11-21')
    expect(calls).toHaveBeenCalledWith(
      '/storage/billing',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ anchor: '2026-11-21' }),
      }),
    )
    expect(el.querySelector('dialog[open]')).toBeNull()
    expect(text(button(el, '计费周期起始日'))).toContain('2026-11-21')

    button(el, '计费周期起始日').click()
    await settle()
    await submit('')
    expect(calls).toHaveBeenCalledWith(
      '/storage/billing',
      expect.objectContaining({ body: JSON.stringify({ anchor: null }) }),
    )
    expect(text(button(el, '计费周期起始日'))).toContain('未设置')
  })

  it('edits the thresholds', async () => {
    const calls = api(FULL)
    const el = mount(StorageView)
    await settle()
    const rows = [...el.querySelectorAll('section')]
      .find((s) => s.querySelector('h2')?.textContent === '提醒阈值')!
      .querySelectorAll('button')
    expect([...rows].map(text)).toEqual([
      '计费周期起始日 2026-11-21',
      '本期R2费用超过 $5',
      'R2操作次数超过免费额度的 80%',
      '可用磁盘低于 10 GB',
      '数据库文件超过 5 GB',
    ])
    button(el, '本期R2费用超过').click()
    await settle()
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    expect(input.value).toBe('5')
    expect(input.inputMode).toBe('decimal')
    input.value = '0'
    input.dispatchEvent(new Event('input'))
    el.querySelector<HTMLFormElement>('dialog[open] form')!.requestSubmit()
    await settle()
    expect(text(el.querySelector('dialog[open]')!)).toContain(
      '数值，0.01到10,000',
    )
    input.value = '7.5'
    input.dispatchEvent(new Event('input'))
    el.querySelector<HTMLFormElement>('dialog[open] form')!.requestSubmit()
    await settle()
    expect(calls).toHaveBeenCalledWith(
      '/storage/alerts',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ cost_usd: 7.5 }),
      }),
    )
    expect(el.querySelector('dialog[open]')).toBeNull()
    expect(text(button(el, '本期R2费用超过'))).toContain('$7.5')

    button(el, '超过免费额度的').click()
    await settle()
    const percent = el.querySelector<HTMLInputElement>('dialog[open] input')!
    expect(percent.inputMode).toBe('numeric')
    percent.value = '90.5'
    percent.dispatchEvent(new Event('input'))
    el.querySelector<HTMLFormElement>('dialog[open] form')!.requestSubmit()
    await settle()
    expect(text(el.querySelector('dialog[open]')!)).toContain('整数，1到100')
  })

  it('shows only the local parts without the analytics', async () => {
    api({ ...FULL, r2: null, cost: null })
    const el = mount(StorageView)
    await settle()
    expect(titles(el)).toEqual(['本机', '数据库', '趋势', '提醒阈值'])
    expect(text(el)).not.toContain('R2')
    expect(
      [...el.querySelectorAll('.trend h3')].map((h) => h.textContent),
    ).toEqual(['数据库文件', '缩略图', '可用磁盘'])
    expect(
      [...el.querySelectorAll('section:last-of-type button')].map(text),
    ).toEqual(['可用磁盘低于 10 GB', '数据库文件超过 5 GB'])
  })

  it('leaves out what has not been read yet', async () => {
    api({
      ...FULL,
      r2: null,
      cost: null,
      composition: null,
      history: [day(today, GiB)],
    })
    const el = mount(StorageView)
    await settle()
    expect(titles(el)).toEqual(['本机', '提醒阈值'])
    expect(text(el)).not.toContain('媒体目录')
  })

  it('refreshes the analytics on request', async () => {
    const calls = api(FULL)
    const el = mount(StorageView)
    await settle()
    button(el, '刷新').click()
    await settle()
    expect(calls).toHaveBeenLastCalledWith(
      '/storage?refresh=1',
      expect.anything(),
    )
  })

  it('says when the database was counted, and counts again on request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date('2026-11-26T06:00:00.000Z'))
    let report = FULL
    const calls = mockApi((path, request) => {
      if (path === '/storage/composition' && request.method === 'POST')
        return (report = {
          ...report,
          composition_job: {
            state: 'queued',
            at: new Date().toISOString(),
          },
        }).composition_job
      if (path.startsWith('/storage')) return report
      return
    })
    const el = mount(StorageView)
    await settle()
    // Three hours after the reading.
    expect(text(el)).toMatch(/统计于\s*(昨天)?\d\d:\d\d\s*，用时/)
    expect(button(el, '重新统计').disabled).toBe(false)

    button(el, '重新统计').click()
    await settle()
    expect(calls).toHaveBeenCalledWith(
      '/storage/composition',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(button(el, '统计中…').disabled).toBe(true)
    expect(text(el)).not.toContain('重新统计')

    // While it runs the page looks again; when the request is gone it shows
    // the new reading.
    report = {
      ...report,
      composition_job: { state: 'running', at: new Date().toISOString() },
    }
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(button(el, '统计中…').disabled).toBe(true)
    report = {
      ...report,
      composition_job: null,
      composition: {
        ...report.composition!,
        computed_at: new Date().toISOString(),
        seconds: 1.5,
      },
    }
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(button(el, '重新统计').disabled).toBe(false)
    expect(text(el)).toMatch(/统计于\s*\d秒前\s*，用时1秒/)
    const reads = calls.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.mock.calls.length).toBe(reads)
    vi.useRealTimers()
  })

  it('shows a reading under way when the page is opened', async () => {
    mockApi((path) =>
      path.startsWith('/storage')
        ? {
            ...FULL,
            composition_job: {
              state: 'running',
              at: new Date().toISOString(),
            },
          }
        : undefined,
    )
    const el = mount(StorageView)
    await settle()
    expect(button(el, '统计中…').disabled).toBe(true)
  })
})
