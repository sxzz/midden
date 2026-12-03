import { expect, test } from './test'

const view = (limits: unknown[]) => ({
  control: { paused: false, types: [] },
  pausable: ['upload', 'raw-upload'],
  backlog: [{ type: 'capture', waiting: 3, running: 0, paused: 0 }],
  initiators: [
    { by: { id: 'u1', name: '小明' }, waiting: 2, running: 1, paused: 0 },
    { by: null, waiting: 1, running: 0, paused: 0 },
  ],
  rate_limits: limits,
  worker: null,
  web: null,
})

test('background jobs lists rate limits and ends one early', async ({
  page,
}) => {
  const until = new Date(Date.now() + 12 * 60_000 + 30_000)
  const limit = {
    scope: 'x:session:a:UserTweets',
    platform: 'x',
    account: '@owner',
    endpoint: 'UserTweets',
    until: until.toISOString(),
    since: new Date().toISOString(),
    hits: 2,
    reason: 'HTTP 429',
    waiting: 3,
  }
  let limits: unknown[] = [limit]
  const cleared: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/queue/rate-limits/clear') {
      cleared.push(request.postDataJSON())
      limits = []
      return r.fulfill({ json: view(limits) })
    }
    if (path === '/v1/queue') return r.fulfill({ json: view(limits) })
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto('/settings/admin/jobs')
  const row = page.locator('.limit', { hasText: 'X @owner · UserTweets' })
  // To the second, on Background Jobs; today the clock alone, past midnight
  // tomorrow's.
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = until.getDate() === new Date().getDate() ? '' : '明天'
  const time = `${day}${pad(until.getHours())}:${pad(until.getMinutes())}:${pad(until.getSeconds())}`
  await expect(row).toContainText(`${time}恢复，还有13分钟 · 等待3`)
  // Whom the jobs are for: each user by nickname, maintenance as the system.
  await expect(page.locator('.initiator')).toHaveText([
    /^小明\s*等待2 · 进行中1$/,
    /^系统\s*等待1$/,
  ])
  await row.getByRole('button', { name: /^解除/ }).click()
  await expect(row).toHaveCount(0)
  expect(cleared).toEqual([{ scope: 'x:session:a:UserTweets' }])
})

test('background jobs lists the slow queries, newest first', async ({
  page,
}) => {
  const at = new Date()
  const slow = [
    {
      id: 2,
      at: at.toISOString(),
      route: 'GET /agent/v1/posts',
      query: '{"q":"#猫 lang:ja","sort":"updated"}',
      sql: 'SELECT …',
      params: '[]',
      ms: 1234,
      rows: 21,
    },
    {
      id: 1,
      at: new Date(+at - 60_000).toISOString(),
      route: 'GET /v1/collections',
      query: '',
      sql: 'SELECT count(*) FROM catalog',
      params: '[]',
      ms: 310,
      rows: 1,
    },
  ]
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/queue') return r.fulfill({ json: view([]) })
    if (path === '/v1/queue/slow-queries')
      return r.fulfill({ json: { items: slow } })
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto('/settings/admin/jobs')
  await expect(page.getByText('慢查询（300 ms以上）')).toBeVisible()
  const first = page.locator('.slow').first()
  await expect(first).toContainText('GET /agent/v1/posts')
  await expect(first).toContainText('1,234 ms · 21行')
  await expect(first).toContainText('{"q":"#猫 lang:ja","sort":"updated"}')
  // Without a query, its SQL.
  await expect(page.locator('.slow').nth(1)).toContainText(
    'SELECT count(*) FROM catalog',
  )
})

for (const width of [390, 1280]) {
  test(`the worker's state is a row apart from pausing it (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    let control = { paused: false, types: [] as string[] }
    const state = () => ({
      ...view([]),
      control,
      worker: { factor: 1, idle: false, running: {}, limits: {} },
    })
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname
      if (path === '/v1/session') return r.fulfill({ json: {} })
      if (path === '/v1/queue/control')
        control = { ...control, ...r.request().postDataJSON() }
      if (path.startsWith('/v1/queue') && !path.endsWith('slow-queries'))
        return r.fulfill({ json: state() })
      return r.fulfill({ json: { items: [] } })
    })
    await page.goto('/settings/admin/jobs')
    const worker = page.locator('.worker')
    await expect(worker).toHaveText(/后台进程\s*运行中/)
    // The state is no control; pausing is a row of its own below it.
    await expect(worker.getByRole('button')).toHaveCount(0)
    const upload = page.locator('.job-type').first()
    await upload.getByRole('button', { name: '暂停上传媒体到R2' }).click()
    await expect(upload).toContainText('已暂停')
    await expect(upload.getByRole('button')).toHaveText('继续')
    await page.getByRole('button', { name: '暂停全部' }).click()
    await expect(worker).toHaveText(/后台进程\s*已暂停/)
    await expect(page.locator('.job-type').nth(1)).toContainText('随全部暂停')
    await expect(page.getByRole('button', { name: '全部继续' })).toBeVisible()
  })
}
