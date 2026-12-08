import {
  folders,
  mockDesktop,
  POST_ID,
  profile,
  PROFILE_ID,
} from './desktop-mock'
import { expect, type Page } from './test'
import type { Locator } from '@playwright/test'

/**
 * Every screen with list rows, each filled with a few made-up rows: for
 * screenshots of the rows (list-shots.spec.ts) and checks that go over
 * every row. `mockLists` answers what these screens read.
 */

/** A capture record whose detail lists members, media and reasons. */
export const CAPTURE_ID = '55555555-5555-4555-8555-555555555555'
const RUNNING_ID = '66666666-6666-4666-8666-666666666666'
const FAILED_ID = '77777777-7777-4777-8777-777777777777'
/** The page's clock: the rows' relative times read the same on every run. */
export const NOW = new Date('2026-11-26T12:00:00Z')

const DAY = 24 * 3_600_000
const ago = (days: number) => new Date(+NOW - days * DAY).toISOString()
const ahead = (days: number) => new Date(+NOW + days * DAY).toISOString()
const usageDays = (counts: Record<number, number>) =>
  Array.from({ length: 30 }, (_, i) => ({
    day: ago(29 - i).slice(0, 10),
    count: counts[i] ?? 0,
  }))

const session = {
  user: { id: 'owner', name: '示例管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    tidy: true,
    share: true,
    delete: true,
    admin: true,
  },
}

const shares = [
  {
    id: 's1',
    slug: '秋天的风景',
    target: 'collection',
    target_id: POST_ID,
    kind: 'post',
    title: '山野记录：今天在山顶看到了云海，风很大但很值得。',
    created_at: ago(2),
  },
  {
    id: 's2',
    slug: '🍁旅行',
    target: 'folder',
    target_id: folders[1]!.id,
    name: folders[1]!.name,
    kind: 'folder',
    title: folders[1]!.name,
    created_at: ago(5),
  },
  {
    id: 's3',
    slug: 'ZyXwVuTsRqPoNmLkJiHgFeDc',
    target: 'collection',
    target_id: PROFILE_ID,
    kind: 'account',
    title:
      '一个名字非常非常长、长到一行放不下也不会自己断开的示例账号 @a_very_long_example_handle_that_keeps_going',
    created_at: ago(20),
  },
]

const sessions = [
  {
    id: 'here',
    current: true,
    method: 'passkey',
    origin: 'https://midden.test',
    device: 'Chrome · macOS',
    created_at: ago(30),
    last_used_at: ago(0),
    expires_at: ahead(30),
  },
  {
    id: 'phone',
    current: false,
    method: 'telegram',
    origin: 'https://midden.test',
    device: 'Telegram · iOS',
    created_at: ago(12),
    last_used_at: ago(3),
    expires_at: ahead(27),
  },
  {
    id: 'old',
    current: false,
    method: null,
    origin: null,
    device: null,
    created_at: ago(40),
    last_used_at: ago(9),
    expires_at: ahead(20),
  },
]

const loginMethods = {
  passkeys: [
    {
      id: 'pk1',
      name: 'Mac Safari · midden.test',
      rp_id: 'midden.test',
      created_at: ago(25),
      last_used_at: ago(1),
    },
    {
      id: 'pk2',
      name: 'iPhone',
      rp_id: 'archive.example.test',
      created_at: ago(10),
    },
  ],
  telegram: {
    bot: 'ExampleMiddenBot',
    owner: false,
    binding: { name: '示例用户', username: 'example_user', created_at: ago(7) },
    pending: null,
  },
  can: { remove_passkey: true, unbind_telegram: true },
}

const tokens = [
  {
    id: 't1',
    label: '研究脚本',
    permission: 'ro',
    created_at: ago(25),
    expires_at: ahead(6),
    expired: false,
    last_used_at: ago(0),
    usage: { today: 2, total: 5, days: usageDays({ 27: 3, 29: 2 }) },
  },
  {
    id: 't2',
    label: '备份代理',
    permission: 'rw',
    created_at: ago(60),
    expires_at: null,
    expired: false,
    last_used_at: ago(4),
    usage: { today: 0, total: 41, days: usageDays({ 3: 20, 12: 21 }) },
  },
  {
    id: 't3',
    label: '旧的同步工具',
    permission: 'ro',
    created_at: ago(90),
    expires_at: ago(10),
    expired: true,
    last_used_at: null,
    usage: { today: 0, total: 0, days: usageDays({}) },
  },
]

const origins = [
  {
    id: 'o1',
    origin: 'https://midden.test',
    passkeys: 2,
    created_at: ago(60),
  },
  {
    id: 'o2',
    origin: 'https://archive.example.test',
    passkeys: 1,
    created_at: ago(20),
  },
  { origin: 'http://127.0.0.1:5173', passkeys: 0 },
]

const users = [
  {
    id: 'owner',
    name: '示例管理员',
    note: null,
    role: 'admin',
    created_at: ago(300),
    revoked_at: null,
    passkeys: 2,
    sessions: 1,
    tokens: 2,
    last_used_at: ago(0),
  },
  {
    id: 'friend',
    name: '小明',
    note: '同事',
    role: 'user',
    created_at: ago(10),
    revoked_at: null,
    passkeys: 1,
    sessions: 3,
    tokens: 1,
    last_used_at: ago(1),
  },
  {
    id: 'gone',
    name: '旧成员',
    note: null,
    role: 'user',
    created_at: ago(100),
    revoked_at: ago(30),
    passkeys: 0,
    sessions: 0,
    tokens: 0,
    last_used_at: ago(40),
  },
]

const invites = [
  {
    id: 'i1',
    label: '小红',
    created_at: ago(1),
    expires_at: ahead(6),
    url: 'https://midden.test/invite#example',
    mini_app_url: null,
  },
  {
    id: 'i2',
    label: '家人',
    created_at: ago(3),
    expires_at: ahead(4),
    url: null,
    mini_app_url: null,
  },
]

const instance = {
  dev: false,
  bot: 'running',
  litestream: {
    enabled: true,
    last_heartbeat_at: ago(0.01),
    stale: false,
    stale_after_minutes: 20,
  },
  telegram_app: { api_id: 123456, api_hash: null },
  telegram_storage: {
    chat: { id: '-1001234567890', type: 'channel', title: '存图频道' },
    chats: [
      {
        id: '-1001234567890',
        type: 'channel',
        title: '存图频道',
        can_post: true,
      },
      {
        id: '-1009876543210',
        type: 'supergroup',
        title: '备份群',
        can_post: true,
      },
      {
        id: '-1005555555555',
        type: 'channel',
        title: '只读频道',
        can_post: false,
      },
    ],
  },
}

/** Groups whose links the bot previews (made up), one it cannot read. */
const previewChats = [
  {
    id: '-1001111111111',
    title: '读书会',
    username: null,
    problem: null,
    added_at: ago(30),
  },
  {
    id: '-1002222222222',
    title: '旅行',
    username: 'trips_example',
    problem:
      'Bot 看不到成员的消息：把 Bot 设为该群管理员（不需要任何权限）；或在 BotFather 中 /setprivacy → Disable，再把 Bot 移出、重新加入该群。',
    added_at: ago(2),
  },
]

const GiB = 2 ** 30
const bucketDay = (day: string, bytes: number) => ({
  day,
  r2: {
    midden: { bytes, objects: 100, class_a: 10, class_b: 20 },
    'example-private': { bytes: bytes / 2, objects: 5, class_a: 3, class_b: 0 },
  },
  db_bytes: 2 * GiB,
  thumbnail_bytes: GiB,
  free_bytes: 100 * GiB,
})
const storage = {
  r2: {
    fetched_at: ago(0.1),
    buckets: [
      {
        name: 'midden',
        day: ago(0).slice(0, 10),
        bytes: 40 * GiB,
        objects: 45_678,
        class_a: 12_345,
        class_b: 234_567,
      },
      {
        name: 'example-private',
        day: ago(0).slice(0, 10),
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
  local: {
    database: {
      bytes: 2.3 * GiB,
      page_size: 4096,
      pages: 600_000,
      freelist_pages: 1000,
      wal_bytes: 4 * 2 ** 20,
    },
    deploy_backups: { files: 1, bytes: 2.3 * GiB },
    disk: { free_bytes: 120 * GiB, total_bytes: 460 * GiB },
  },
  media_store: 'local',
  thumbnails: {
    count: 34_567,
    bytes: 1.2 * GiB,
    local_count: 34_567,
    local_bytes: 1.2 * GiB,
  },
  composition: {
    computed_at: ago(0.5),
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
      { name: 'entities', type: 'table', table: 'entities', bytes: 0.3 * GiB },
    ],
    rest: { count: 40, bytes: 0.5 * GiB },
    media: { files: 35_000, bytes: 1.3 * GiB },
  },
  composition_job: null,
  history: [
    bucketDay(ago(1).slice(0, 10), 39 * GiB),
    bucketDay(ago(0).slice(0, 10), 40 * GiB),
  ],
  alerts: { cost_usd: 5, free_disk_gb: 10, db_gb: 5, ops_percent: 80 },
}

const queue = {
  control: { paused: false, types: [] },
  pausable: ['upload', 'raw-upload'],
  backlog: [
    { type: 'capture', waiting: 3, running: 1, paused: 0 },
    { type: 'upload', waiting: 12, running: 2, paused: 0 },
    { type: 'thumbnail', waiting: 0, running: 1, paused: 0 },
  ],
  initiators: [
    { by: { id: 'friend', name: '小明' }, waiting: 2, running: 1, paused: 0 },
    {
      by: { id: 'owner', name: '示例管理员' },
      waiting: 12,
      running: 2,
      paused: 0,
    },
    { by: null, waiting: 1, running: 1, paused: 0 },
  ],
  rate_limits: [
    {
      scope: 'x:session:a:UserTweets',
      platform: 'x',
      account: '@example_owner',
      endpoint: 'UserTweets',
      until: new Date(+NOW + 12 * 60_000).toISOString(),
      since: ago(0.01),
      hits: 2,
      reason: 'HTTP 429',
      waiting: 3,
    },
    {
      scope: 'x:session:a:TweetDetail',
      platform: 'x',
      account: '@example_owner',
      endpoint: 'TweetDetail',
      until: new Date(+NOW + 3 * 60_000).toISOString(),
      since: ago(0.005),
      hits: 1,
      reason: 'HTTP 429',
      waiting: 1,
    },
  ],
  worker: null,
  web: null,
}

const slowQueries = {
  items: [
    {
      id: 2,
      at: ago(0.01),
      route: 'GET /agent/v1/posts',
      query: '{"q":"#猫 lang:ja","sort":"updated"}',
      sql: 'SELECT …',
      params: '[]',
      ms: 1234,
      rows: 21,
    },
    {
      id: 1,
      at: ago(0.05),
      route: 'GET /v1/collections',
      query: '',
      sql: 'SELECT count(*) FROM catalog',
      params: '[]',
      ms: 310,
      rows: 1,
    },
  ],
}

const accounts = {
  platforms: [
    {
      id: 'x',
      name: 'X',
      public: true,
      can_add: true,
      selected_account_id: 'a1',
      help: 'X Cookie',
    },
    {
      id: 'instagram',
      name: 'Instagram',
      public: false,
      can_add: true,
      selected_account_id: 'a3',
      help: 'instagram.com 的浏览器 Cookie，需包含 sessionid。',
    },
  ],
  accounts: [
    {
      id: 'a1',
      platform: 'x',
      username: 'example_owner',
      name: '主账号',
      state: 'ready',
      selected: true,
    },
    {
      id: 'a2',
      platform: 'x',
      username: 'example_backup',
      name: '备用账号',
      state: 'ready',
      selected: false,
    },
    {
      id: 'a3',
      platform: 'instagram',
      username: 'example.photos',
      name: '',
      state: 'ready',
      selected: true,
    },
  ],
}

const record = (patch: Record<string, unknown>) => ({
  id: CAPTURE_ID,
  job_id: `job-${String(patch.id ?? CAPTURE_ID)}`,
  collection_id: PROFILE_ID,
  saved: true,
  url: 'https://x.com/mountain_log',
  input: 'https://x.com/mountain_log',
  platform: 'x',
  kind: 'profile',
  state: 'complete',
  media: { total: 2, ready: 2, failed: 0 },
  created_at: ago(0.2),
  done: true,
  ...patch,
})
const captures = {
  items: [
    record({
      id: RUNNING_ID,
      collection_id: POST_ID,
      url: 'https://x.com/mountain_log/status/1000',
      input: 'https://x.com/mountain_log/status/1000',
      kind: 'post',
      state: 'downloading',
      media: { total: 4, ready: 1, failed: 0 },
      created_at: ago(0.01),
      done: false,
    }),
    record({
      members: {
        total: 3,
        complete: 2,
        partial: 0,
        failed: 1,
        pending: 0,
        done: true,
      },
    }),
    record({
      id: FAILED_ID,
      collection_id: null,
      saved: false,
      url: 'https://x.com/example/status/2',
      input: 'https://x.com/example/status/2',
      kind: 'post',
      state: 'failed',
      error: '动态不存在或已删除',
      media: { total: 0, ready: 0, failed: 0 },
      created_at: ago(2),
    }),
  ],
}
const captureDetail = {
  ...captures.items[1]!,
  warnings: [],
  reasons: [{ reason: '动态不存在或已删除', count: 1 }],
  media_items: [
    { position: 0, kind: 'image', purpose: 'avatar', state: 'ready' },
    { position: 1, kind: 'image', purpose: 'banner', state: 'ready' },
  ],
}
const runningDetail = {
  ...captures.items[0]!,
  warnings: [],
  reasons: [],
  media_items: [
    { position: 0, kind: 'image', state: 'ready' },
    { position: 1, kind: 'image', state: 'downloading' },
    { position: 2, kind: 'video', state: 'queued' },
    { position: 3, kind: 'image', state: 'queued' },
  ],
}
const member = (id: string, patch: Record<string, unknown>) => ({
  job_id: `member-${id}`,
  collection_id: POST_ID,
  saved: true,
  url: `https://x.com/mountain_log/status/${id}`,
  state: 'complete',
  library_id: POST_ID,
  reasons: [],
  gone: false,
  created_at: ago(0.2),
  ...patch,
})
const members = {
  items: [
    member('1001', {}),
    member('1002', {
      kind: 'profile',
      url: 'https://x.com/i/user/900000000000000301',
      handle: 'example_friend',
      name: '示例朋友',
    }),
    member('1003', {
      state: 'failed',
      error: '动态不存在或已删除',
      retryable: true,
      library_id: undefined,
    }),
  ],
}

const options = {
  posts: 'latest',
  count: 100,
  capture_references: true,
  relations: false,
  max_file_mb: 0,
}
const watches = {
  items: [
    {
      id: 'w1',
      target: 'collection',
      target_id: PROFILE_ID,
      handle: 'mountain_log',
      url: 'https://x.com/mountain_log',
      every: { count: 1, unit: 'day' },
      time_zone: 'UTC',
      options,
      enabled: true,
      next_run_at: ahead(0.6),
      created_at: ago(30),
      last_run: {
        id: CAPTURE_ID,
        state: 'complete',
        done: true,
        created_at: ago(0.4),
      },
    },
    {
      id: 'w2',
      target: 'folder',
      target_id: folders[0]!.id,
      name: folders[0]!.name,
      every: { count: 1, unit: 'week' },
      time_zone: 'UTC',
      options,
      enabled: true,
      next_run_at: ahead(3),
      created_at: ago(20),
    },
    {
      id: 'w3',
      target: 'collection',
      target_id: '88888888-8888-4888-8888-888888888888',
      handle: 'example_paused_account_with_a_long_handle',
      url: 'https://x.com/example_paused_account_with_a_long_handle',
      every: { count: 12, unit: 'hour' },
      time_zone: 'UTC',
      options,
      enabled: false,
      next_run_at: ahead(1),
      error: '采集账号已失效',
      created_at: ago(50),
    },
  ],
  limit: { max: 20, used: 3 },
}

/**
 * The desktop library (desktop-mock.ts), and every list the screens below
 * read filled with a few rows. Registered after mockDesktop, so it is asked
 * first; what it does not answer falls back to mockDesktop.
 */
/** Who followed and unfollowed the profile, over two days. */
const followChanges = {
  items: [
    ['follow', '2026-11-26T09:00:00Z', '示例朋友', 'example_friend', true],
    ['follow', '2026-11-26T09:00:00Z', '', 'example_reader', false],
    ['unfollow', '2026-11-26T09:00:00Z', '旧关注', 'example_old', true],
    ['followed_by', '2026-11-25T08:00:00Z', '山野记录', 'mountain_log', true],
  ].map(([type, at, name, username, saved], n) => ({
    type,
    observed_at: at,
    since: '2026-11-24T08:00:00Z',
    account: {
      entity_id: `follow-${n}`,
      external_id: String(100 + n),
      ...(name ? { name } : {}),
      username,
      ...(saved
        ? { collection_id: `0000000${n}-0000-4000-8000-000000000000` }
        : {}),
    },
  })),
}

export async function mockLists(page: Page) {
  await page.clock.setFixedTime(NOW)
  await mockDesktop(page)
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    if (request.method() !== 'GET' && !request.url().endsWith('/preview'))
      return r.fallback()
    const url = new URL(request.url())
    const path = url.pathname
    const json = (body: unknown) => r.fulfill({ json: body })
    // The library's accounts: the profile alone.
    if (
      path === '/v1/collections' &&
      url.searchParams.get('entity_type')?.includes('profile')
    )
      return json({ items: [profile] })
    switch (path) {
      case '/v1/session':
        return json(session)
      case '/v1/shares':
        return json(shares)
      case '/v1/sessions':
        return json(sessions)
      case '/v1/login-methods':
        return json(loginMethods)
      case '/v1/tokens':
        return json(tokens)
      case '/v1/origins':
        return json(origins)
      case '/v1/users':
        return json(users)
      case '/v1/invites':
        return json(invites)
      case '/v1/instance':
        return json(instance)
      case '/v1/instance/telegram-previews':
        return json(previewChats)
      case '/v1/storage':
        return json(storage)
      case '/v1/queue':
        return json(queue)
      case '/v1/queue/slow-queries':
        return json(slowQueries)
      case '/v1/accounts':
        return json(accounts)
      case '/v1/captures':
        return json(captures)
      case `/v1/captures/${CAPTURE_ID}`:
        return json(captureDetail)
      case `/v1/captures/${RUNNING_ID}`:
        return json(runningDetail)
      case `/v1/captures/${CAPTURE_ID}/members`:
        return json(members)
      case '/v1/tokens/t2/usage':
        return json({
          days: tokens[1]!.usage.days,
          endpoints: [
            { endpoint: 'GET /agent/v1/posts', count: 30 },
            { endpoint: 'GET /agent/v1/folders', count: 8 },
            { endpoint: 'GET /agent/v1/whoami', count: 3 },
          ],
        })
      case '/v1/updates/preview':
        return json({ posts: 24, profiles: 1, listable: 1 })
      case `/v1/collections/${PROFILE_ID}/follow-changes`:
        return json(followChanges)
      case '/v1/watches':
        // A target's own watch is mockDesktop's.
        return url.searchParams.get('id') ? r.fallback() : json(watches)
    }
    return r.fallback()
  })
}

export interface ListScreen {
  /** A file name: `<name>-<scheme>.png`. */
  name: string
  path: string
  /** Clicks that show a sheet or menu after the page has loaded. */
  open?: (page: Page) => Promise<void>
  /** Text that shows once the screen's rows have loaded. */
  ready: string
  /** Where its rows are, when not the page's cards: a sheet, a menu. */
  card?: string
  /** No row to press (the text size's slider alone): nothing to hover. */
  still?: boolean
}

const SHEET = 'dialog[open]'
const TOKEN_ROW = /^备份代理/
const SHARE_ACTION = /^公开分享/
const SHARE_LINK = /秋天的风景/
const WATCH_ROW = /^定期更新/

/**
 * A tap, as a finger makes it on a phone, without making the whole context
 * a touch device: a menu opens as the action sheet, and a sheet holds focus
 * itself rather than ringing its first control (sheet-focus.ts).
 */
async function tap(target: Locator) {
  await expect(target).toBeEnabled()
  await target.evaluate((el) => {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerType: 'touch',
      isPrimary: true,
    }
    el.dispatchEvent(new PointerEvent('pointerdown', init))
    el.dispatchEvent(new PointerEvent('pointerup', init))
    el.dispatchEvent(new PointerEvent('click', { ...init, detail: 1 }))
  })
}

/** Tap what opens a sheet, and wait for the sheet. */
async function openSheet(page: Page, target: Locator) {
  await tap(target)
  await expect(page.locator(SHEET).last()).toBeVisible()
}
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true }).first()

/** Until every animation that ends has ended (a spinner never does). */
export async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (a) =>
            Number.isFinite(
              a.effect?.getComputedTiming().endTime ?? Infinity,
            ) && a.playState !== 'paused',
        )
        .map((a) => a.finished.catch(() => {})),
    ),
  )
}

export const LIST_SCREENS: ListScreen[] = [
  { name: 'settings', path: '/settings', ready: '登录方式' },
  {
    name: 'settings-interface',
    path: '/settings/interface',
    ready: '字号',
    still: true,
  },
  { name: 'settings-account', path: '/settings/account', ready: '示例管理员' },
  {
    name: 'settings-login',
    path: '/settings/login',
    ready: 'Mac Safari · midden.test',
  },
  {
    name: 'settings-login-sessions',
    path: '/settings/login/sessions',
    ready: 'Telegram · iOS',
  },
  { name: 'settings-tokens', path: '/settings/tokens', ready: '研究脚本' },
  {
    name: 'settings-token-detail',
    path: '/settings/tokens',
    ready: '研究脚本',
    open: (page) =>
      openSheet(page, page.getByRole('button', { name: TOKEN_ROW })),
    card: SHEET,
  },
  { name: 'settings-shares', path: '/settings/shares', ready: '秋天的风景' },
  {
    name: 'settings-admin-users',
    path: '/settings/users',
    ready: '小明',
  },
  {
    name: 'settings-admin-origins',
    path: '/settings/origins',
    ready: 'archive.example.test',
  },
  {
    name: 'settings-admin-storage',
    path: '/settings/storage',
    ready: 'example-private',
  },
  { name: 'settings-admin-jobs', path: '/settings/jobs', ready: '小明' },
  {
    name: 'settings-admin-backup',
    path: '/settings/backup',
    ready: '备份心跳超时',
  },
  {
    name: 'settings-admin-telegram',
    path: '/settings/telegram',
    ready: '备份群',
  },
  { name: 'settings-about', path: '/settings/about', ready: '源代码' },
  {
    name: 'captures',
    path: '/captures',
    ready: 'x.com/example/status/2',
  },
  {
    name: 'capture-detail',
    path: `/captures/${CAPTURE_ID}`,
    ready: '示例朋友',
  },
  {
    name: 'capture-accounts',
    path: '/captures',
    ready: 'x.com/example/status/2',
    open: async (page) => {
      await openSheet(page, page.getByRole('link', { name: '采集账号' }))
      await expect(page.getByText('example_backup')).toBeVisible()
    },
    card: SHEET,
  },
  {
    name: 'watches',
    path: '/captures/watches',
    ready: 'mountain_log',
  },
  {
    name: 'follow-changes',
    path: `/collection/${PROFILE_ID}/history/follows`,
    ready: '示例朋友',
  },
  { name: 'post', path: `/collection/${POST_ID}`, ready: '内容变化' },
  { name: 'profile', path: `/collection/${PROFILE_ID}`, ready: '定期更新' },
  {
    name: 'post-menu',
    path: `/collection/${POST_ID}`,
    ready: '内容变化',
    open: (page) => openSheet(page, button(page, '更多操作')),
    card: SHEET,
  },
  {
    name: 'post-share',
    path: `/collection/${POST_ID}`,
    ready: '内容变化',
    open: async (page) => {
      await openSheet(page, button(page, '更多操作'))
      await tap(page.locator(SHEET).getByRole('button', { name: SHARE_ACTION }))
      await expect(
        page.locator(SHEET).getByRole('textbox', { name: '公开链接' }),
      ).toHaveValue(SHARE_LINK)
    },
    card: SHEET,
  },
  {
    name: 'profile-update',
    path: `/collection/${PROFILE_ID}`,
    ready: '定期更新',
    open: async (page) => {
      await openSheet(page, button(page, '更新'))
      await expect(page.locator(SHEET).getByText('抓动态')).toBeVisible()
    },
    card: SHEET,
  },
  {
    name: 'profile-watch',
    path: `/collection/${PROFILE_ID}`,
    ready: '定期更新',
    open: async (page) => {
      await openSheet(page, page.getByRole('button', { name: WATCH_ROW }))
    },
    card: SHEET,
  },
  {
    // A list row's ⋯: the post is shared, so its public page opens too.
    name: 'row-post-menu',
    path: '/',
    ready: '今天在山顶看到了云海',
    open: (page) =>
      openSheet(
        page,
        page.locator('.row').first().getByRole('button', { name: '更多操作' }),
      ),
    card: SHEET,
  },
  {
    name: 'row-profile-menu',
    path: '/?entity_type=x.profile',
    ready: '记录山野与城市之间的日常',
    open: (page) =>
      openSheet(
        page,
        page.locator('.row').first().getByRole('button', { name: '更多操作' }),
      ),
    card: SHEET,
  },
  {
    name: 'folder-menu',
    path: `/folder/${folders[0]!.id}`,
    ready: folders[0]!.name,
    open: (page) => openSheet(page, button(page, '管理收藏夹')),
    card: SHEET,
  },
  {
    name: 'selection-menu',
    path: '/',
    ready: '今天在山顶看到了云海',
    open: async (page) => {
      await page.getByRole('button', { name: '多选' }).click()
      await page.getByRole('checkbox').first().click()
      await openSheet(page, button(page, '更多操作'))
    },
    card: SHEET,
  },
]

/** Go to the screen, open what it opens, and wait for its rows to settle. */
export async function showScreen(page: Page, screen: ListScreen) {
  await page.goto(screen.path)
  await expect(page.getByText(screen.ready).first()).toBeVisible()
  if (screen.open) await screen.open(page)
  await page.waitForLoadState('networkidle')
  await settled(page)
}
