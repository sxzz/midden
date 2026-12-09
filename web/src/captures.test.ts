import { expect, test } from 'vitest'
import {
  accountTitle,
  countText,
  coverText,
  extractHandles,
  extractLinks,
  groupNamesDay,
  groupRecords,
  handleLinks,
  linkTitle,
  mediaLabel,
  memberTitle,
  profileHandle,
  profilePartText,
  recordAdditions,
  recordCounts,
  recordProgress,
  recordStatus,
  recordTitle,
  retryParts,
  stateStatus,
} from './captures'
import type { CaptureRecord, UpdateInfo } from './api'

const record = (patch: Partial<CaptureRecord>): CaptureRecord => ({
  id: 'r',
  job_id: 'j',
  collection_id: 'c',
  saved: true,
  url: 'https://x.com/fixture/status/1',
  input: 'https://x.com/fixture/status/1',
  platform: 'x',
  kind: 'post',
  state: 'queued',
  media: { total: 0, ready: 0, failed: 0 },
  created_at: '2026-10-14T08:00:00Z',
  done: false,
  retryable: 0,
  ...patch,
})

test('extracts links from pasted text', () => {
  expect(
    extractLinks(
      '看这个 https://fxtwitter.com/a/status/1?s=20, 还有\nfixupx.com/b/status/2 。\nhttps://fxtwitter.com/a/status/1?s=20 无关文字 a.b',
    ),
  ).toEqual([
    'https://fxtwitter.com/a/status/1?s=20',
    'https://fixupx.com/b/status/2',
  ])
  expect(extractLinks('没有链接')).toEqual([])
})

test('takes handles only from lines that hold nothing else', () => {
  expect(
    extractHandles(
      '@harbor_notes\ntide.office  @Orla_Fixture\nhttps://t.me/x/1\n看 @someone 的动态\n@HARBOR_NOTES\n\n',
    ),
  ).toEqual(['harbor_notes', 'tide.office', 'Orla_Fixture'])
  // Prose, links and what no platform could call a handle are not.
  expect(extractHandles('看这个 a.b\nx.com/a/status/1\n@a/b\n名字')).toEqual([])
})

test('turns handles into the chosen platform’s links, saying which it refuses', () => {
  const toURL = (handle: string) =>
    /^\w{1,15}$/.test(handle) ? `https://x.com/${handle}` : undefined
  expect(handleLinks(['orla', 'tide.office'], toURL)).toEqual({
    links: ['https://x.com/orla'],
    invalid: ['tide.office'],
  })
})

test('titles a link without scheme and query', () => {
  expect(linkTitle('https://www.x.com/fixture/status/1/?s=20')).toBe(
    'x.com/fixture/status/1',
  )
})

test('a post reports its own capture and media', () => {
  const downloading = record({
    state: 'downloading',
    media: { total: 4, ready: 1, failed: 1 },
  })
  expect(recordStatus(downloading).label).toBe('正在保存媒体')
  expect(recordProgress(downloading)).toBe(0.5)
  expect(recordCounts(downloading)).toBe('媒体1/4 · 失败1')
  expect(recordProgress(record({}))).toBeUndefined()
  // Queued until the fetch is stored, so only `waiting` means it waits.
  expect(recordStatus(record({})).label).toBe('正在采集')
  expect(recordStatus(record({ waiting: 'queue' })).label).toBe('排队中')
  expect(recordStatus(record({ waiting: 'retry' })).label).toBe('等待重试')
  expect(recordStatus(record({ waiting: 'rate_limit' })).label).toBe('限流中')
  expect(recordStatus(record({ state: 'failed', done: true }))).toEqual({
    label: '失败',
    tone: 'failed',
  })
})

test('a collection follows its members after its own capture ends', () => {
  const members = {
    total: 10,
    complete: 3,
    partial: 1,
    failed: 2,
    pending: 4,
    done: false,
  }
  const running = record({ kind: 'profile', state: 'complete', members })
  expect(recordStatus(running)).toEqual({
    label: '正在保存动态',
    tone: 'active',
  })
  expect(recordProgress(running)).toBe(0.6)
  expect(recordCounts(running)).toBe('动态6/10 · 不完整1 · 失败2')
  const finished = record({
    kind: 'profile',
    state: 'complete',
    done: true,
    members: { ...members, complete: 7, pending: 0, done: true },
  })
  expect(recordStatus(finished).label).toBe('部分缺失')
  expect(recordStatus({ ...finished, stopped: true }).label).toBe('已中止')
  expect(
    recordStatus(
      record({
        state: 'complete',
        done: true,
        members: {
          ...members,
          complete: 10,
          partial: 0,
          failed: 0,
          pending: 0,
        },
      }),
    ).label,
  ).toBe('已完成')
})

test('says which saved posts were new to the library', () => {
  const members = {
    total: 120,
    complete: 118,
    partial: 2,
    failed: 0,
    pending: 0,
    done: true,
  }
  const profile = (
    patch: Partial<typeof members & { added: number; updated: number }>,
  ) =>
    record({
      kind: 'profile',
      state: 'complete',
      done: true,
      members: { ...members, ...patch },
    })
  const known = profile({ added: 30, updated: 90 })
  expect(recordCounts(known)).toBe('动态120/120 · 新增30 · 更新90 · 不完整2')
  expect(recordAdditions(known)).toBe('新增30，更新90')
  expect(recordCounts(profile({ added: 0, updated: 120 }))).toBe(
    '动态120/120 · 更新120 · 不完整2',
  )
  expect(recordAdditions(profile({ added: 0, updated: 120 }))).toBe(
    '新增0，更新120',
  )
  // Older records do not know: nothing rather than a guess.
  expect(recordCounts(profile({}))).toBe('动态120/120 · 不完整2')
  expect(recordAdditions(profile({}))).toBe('')

  const post = record({
    state: 'complete',
    done: true,
    media: { total: 2, ready: 2, failed: 0 },
  })
  expect(recordCounts({ ...post, added: true })).toBe('新增 · 媒体2/2')
  expect(
    recordCounts({
      ...post,
      added: false,
      media: { total: 0, ready: 0, failed: 0 },
    }),
  ).toBe('更新')
  expect(recordAdditions({ ...post, added: false })).toBe('更新了已有收藏')
  expect(recordCounts(post)).toBe('媒体2/2')
  expect(recordAdditions(post)).toBe('')
})

test('names profile images by what they are', () => {
  const media = { kind: 'image', state: 'ready' } as const
  expect(mediaLabel({ ...media, position: 0, purpose: 'avatar' })).toBe('头像')
  expect(mediaLabel({ ...media, position: 1, purpose: 'banner' })).toBe(
    '主页封面',
  )
  expect(mediaLabel({ ...media, position: 2, purpose: 'external' })).toBe(
    '外部媒体缩略图',
  )
  expect(mediaLabel({ ...media, position: 2 })).toBe('图片3')
  expect(mediaLabel({ ...media, position: 3, kind: 'video' })).toBe('视频4')
})

test('groups records by day like the library, with times under them', () => {
  const now = new Date(2026, 9, 15, 12)
  const at = (y: number, m: number, d: number, h: number, min: number) =>
    new Date(y, m, d, h, min).toISOString()
  const items = [
    record({ id: 'a', created_at: at(2026, 9, 15, 9, 5) }),
    record({ id: 'b', created_at: at(2026, 9, 14, 23, 0) }),
    record({ id: 'c', created_at: at(2026, 9, 2, 8, 30) }),
    record({ id: 'd', created_at: at(2025, 11, 31, 20, 0) }),
  ]
  expect(
    groupRecords(items, now).map((g) => [g.label, g.items.map((r) => r.id)]),
  ).toEqual([
    ['今天', ['a']],
    ['昨天', ['b']],
    ['10月', ['c']],
    ['2025年12月', ['d']],
  ])
  // Under today and yesterday a row shows its clock alone; under a month, its day.
  expect(groupNamesDay('今天')).toBe(true)
  expect(groupNamesDay('昨天')).toBe(true)
  expect(groupNamesDay('10月')).toBe(false)
})

test('a profile record runs on while its lists are fetched', () => {
  const members = {
    total: 2,
    complete: 2,
    partial: 0,
    failed: 0,
    pending: 0,
    done: true,
  }
  const fetching = record({
    kind: 'profile',
    state: 'complete',
    members,
    relations: [
      {
        id: 'f1',
        list: 'following',
        state: 'running',
        expected: 30,
        fetched: 10,
      },
      { id: 'f2', list: 'followers', state: 'waiting', fetched: 0 },
    ],
  })
  expect(recordStatus(fetching)).toEqual({
    label: '正在抓关系网',
    tone: 'active',
  })
  // The posts are all in; the lists have no share to show.
  expect(recordProgress(fetching)).toBeUndefined()
  const posts = record({
    kind: 'profile',
    state: 'complete',
    members: { ...members, pending: 1, complete: 1, done: false },
  })
  expect(recordStatus(posts).label).toBe('正在保存动态')
})

const update = (patch: Partial<UpdateInfo>): UpdateInfo => ({
  target: 'collection',
  posts: 0,
  profiles: 1,
  older: false,
  queued: 0,
  skipped: 0,
  skip_problems: 0,
  ...patch,
})

test("an update's expected skips are counted apart from its problems", () => {
  const members = {
    total: 3,
    complete: 1,
    partial: 0,
    failed: 1,
    pending: 0,
    done: true,
    added: 0,
    updated: 1,
  }
  expect(
    recordCounts(
      record({ members, update: update({ skipped: 4, skip_problems: 1 }) }),
    ),
  ).toBe('更新1 · 异常2 · 跳过3')
  expect(
    recordCounts(
      record({
        members: { ...members, failed: 0 },
        update: update({ skipped: 2 }),
      }),
    ),
  ).toBe('更新1 · 跳过2')
})

test('an update is titled by what it covers', () => {
  const profile = record({
    url: 'https://x.com/i/user/1',
    kind: 'profile',
    update: update({ handle: 'cat' }),
  })
  expect(recordTitle(profile)).toBe('更新 @cat')
  expect(
    recordTitle({
      ...profile,
      update: update({
        handle: 'cat',
        older: true,
      }),
    }),
  ).toBe('抓取 @cat 更早的动态')
  expect(
    recordTitle(record({ update: update({ posts: 1, profiles: 0 }) })),
  ).toBe('更新 x.com/fixture/status/1')
  expect(
    recordTitle(
      record({ url: '', update: update({ target: 'folder', name: '猫' }) }),
    ),
  ).toBe('更新收藏夹「猫」')
  expect(
    recordTitle(
      record({
        url: '',
        update: update({ target: 'many', posts: 9, profiles: 3 }),
      }),
    ),
  ).toBe('更新12项')
  // A watch's run (scheduled update).
  expect(
    recordTitle({ ...profile, update: update({ handle: 'cat', watch: true }) }),
  ).toBe('定期更新 @cat')
  expect(
    recordTitle(
      record({
        url: '',
        update: update({ target: 'folder', name: '猫', watch: true }),
      }),
    ),
  ).toBe('定期更新收藏夹「猫」')
  expect(profileHandle('https://www.instagram.com/dog/')).toBe('@dog')
  expect(coverText(340, 12)).toBe('12个账号、340条动态')
  expect(coverText(1, 0)).toBe('1条动态')
  expect(countText(320)).toBe('320')
  expect(countText(21_000)).toBe('2.1万')
  expect(countText(10_049)).toBe('1万')
})

test('an update counts every member, waiting items as running', () => {
  const running = record({
    update: update({ target: 'many', queued: 2 }),
    members: {
      total: 10,
      complete: 4,
      partial: 1,
      failed: 1,
      pending: 2,
      done: false,
      added: 3,
      updated: 2,
    },
  })
  expect(recordStatus(running)).toEqual({ label: '正在更新', tone: 'active' })
  expect(recordCounts(running)).toBe('新增3 · 更新2 · 异常2 · 进行中4')
  expect(recordProgress(running)).toBe(0.6)
  expect(recordStatus({ ...running, done: true, state: 'partial' })).toEqual({
    label: '部分缺失',
    tone: 'warn',
  })
})

test('a profile of an update tells how each part went', () => {
  const part = {
    collection_id: 'p',
    url: 'https://x.com/i/user/1',
    state: 'complete',
    posts: {
      total: 100,
      finished: 34,
      pending: 66,
      done: false,
      capped: false,
    },
    relations: [
      { list: 'following' as const, state: 'complete' as const, fetched: 3 },
      {
        list: 'followers' as const,
        state: 'skipped' as const,
        fetched: 0,
        expected: 6000,
      },
    ],
  }
  expect(profilePartText(part)).toBe('资料 ✓ · 动态34/100 · 关注 ✓ · 粉丝 跳过')
  expect(
    profilePartText({
      ...part,
      state: 'queued',
      posts: { total: 0, finished: 0, pending: 0, done: false, capped: false },
      relations: [
        { list: 'following', state: 'waiting', fetched: 0 },
        { list: 'followers', state: 'failed', fetched: 0 },
      ],
    }),
  ).toBe('资料 进行中 · 动态0/0 · 关注 进行中 · 粉丝 失败')
  expect(
    profilePartText({
      collection_id: 'p',
      url: '',
      state: 'complete',
      posts: { total: 40, finished: 40, pending: 0, done: true, capped: false },
    }),
  ).toBe('资料 ✓ · 动态40')
  // Stopped by the post cap: what it read, and that saved posts are ahead.
  expect(
    profilePartText({
      collection_id: 'p',
      url: '',
      state: 'complete',
      posts: {
        total: 1003,
        finished: 1000,
        pending: 0,
        done: true,
        capped: true,
      },
    }),
  ).toBe('资料 ✓ · 动态1000（未到已有数据）')
})

test('a capture that saw its source gone again reads as that, not as a failure', () => {
  expect(
    recordStatus(
      record({ state: 'failed', done: true, source_state: 'suspended' }),
    ),
  ).toEqual({ label: '账号已被封禁', tone: 'ok' })
  expect(stateStatus('failed', undefined, 'deleted')).toEqual({
    label: '原站已删除',
    tone: 'ok',
  })
  expect(stateStatus('failed', undefined, 'author_deleted')).toEqual({
    label: '作者账号已不存在',
    tone: 'ok',
  })
  expect(
    profilePartText({
      collection_id: 'p',
      url: 'https://x.com/i/user/1',
      state: 'failed',
      source_state: 'suspended',
    }),
  ).toBe('资料 账号已被封禁')
})

test('members and records name an account by its stored name and handle, not its link', () => {
  const byId = 'https://x.com/i/user/900000000000000301'
  expect(
    memberTitle({
      url: byId,
      kind: 'profile',
      handle: 'orla_fixture',
      name: 'Orla',
    }),
  ).toBe('Orla @orla_fixture')
  // Nothing stored: the handle its link names, else the link.
  expect(memberTitle({ url: 'https://x.com/VueUse', kind: 'profile' })).toBe(
    '@VueUse',
  )
  expect(memberTitle({ url: byId, kind: 'profile' })).toBe(
    'x.com/i/user/900000000000000301',
  )
  expect(
    memberTitle({ url: byId, kind: 'profile', handle: 'cat', name: 'cat' }),
  ).toBe('@cat')
  expect(memberTitle({ url: 'https://x.com/a/status/1/', kind: 'post' })).toBe(
    'x.com/a/status/1',
  )
  expect(
    memberTitle({
      url: byId,
      handle: 'orla_fixture',
      name: 'Orla',
      list: 'followers',
    }),
  ).toBe('Orla @orla_fixture 粉丝名单')
  expect(memberTitle({ url: '', kind: 'profile' })).toBe('已删除的收藏')
  expect(
    recordTitle(
      record({
        url: byId,
        kind: 'profile',
        handle: 'orla_fixture',
        name: 'Orla',
      }),
    ),
  ).toBe('Orla @orla_fixture')
  expect(accountTitle(byId, 'orla_fixture')).toBe('@orla_fixture')
})

test('a profile whose posts were cut short is read again whole, not as its profile alone', () => {
  const part = {
    collection_id: 'p',
    url: 'https://x.com/cat',
    handle: 'cat',
    state: 'partial',
    job_id: 'job',
    retryable: true,
  }
  expect(retryParts({ ...part, interrupted: true })).toEqual([
    { id: 'job', label: '资料与动态', detail: '动态获取中断' },
  ])
  expect(retryParts(part)).toEqual([
    { id: 'job', label: '资料', detail: '不完整' },
  ])
})
