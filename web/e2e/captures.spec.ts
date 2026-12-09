import { miniApp, telegramEvent, telegramState } from './mini-app'
import { expectSegmentsFit } from './segments'
import { expect, test } from './test'

const post = '11111111-1111-4111-8111-111111111111'
const profile = '22222222-2222-4222-8222-222222222222'
const retried = '33333333-3333-4333-8333-333333333333'
const collection = '44444444-4444-4444-8444-444444444444'
const record = (patch: Record<string, unknown>) => ({
  id: post,
  job_id: `job-${patch.id ?? post}`,
  collection_id: collection,
  saved: true,
  url: 'https://x.com/fixture/status/1',
  input: 'https://fxtwitter.com/fixture/status/1',
  platform: 'x',
  kind: 'post',
  state: 'queued',
  media: { total: 0, ready: 0, failed: 0 },
  created_at: '2026-10-14T08:00:00Z',
  done: false,
  ...patch,
})
const detail = (patch: Record<string, unknown>) => ({
  ...record(patch),
  warnings: [],
  media_items: [],
  reasons: [],
  ...patch,
})

test('a bare handle is captured as the account of the platform chosen, which is remembered', async ({
  page,
}) => {
  const submitted: string[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/captures' && request.method() === 'POST') {
      submitted.push(request.postDataJSON().url)
      return r.fulfill({ status: 202, json: { id: 'job', state: 'queued' } })
    }
    if (path === '/v1/captures' || path === '/v1/collections')
      return r.fulfill({ json: { items: [] } })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto('/captures')
  const field = page.getByRole('textbox', { name: '链接或用户名', exact: true })
  const choice = page.getByRole('radiogroup', { name: '用户名所属平台' })
  const submit = page.getByRole('button', { name: /^采集/ })
  // A link alone asks nothing.
  await field.fill('https://x.com/fixture/status/1')
  await expect(choice).toHaveCount(0)
  // Handles on lines of their own, a link beside them; X by default.
  await field.fill(
    '@harbor_notes\ntide_office\nhttps://x.com/fixture/status/1\n看 @someone 的动态',
  )
  await expect(choice).toBeVisible()
  await expect(page.getByText('2个用户名是')).toBeVisible()
  await expect(choice.getByRole('radio', { name: 'X' })).toBeChecked()
  await expect(submit).toHaveText('采集3条')
  await choice.getByText('Telegram').click()
  await expect(choice.getByRole('radio', { name: 'Telegram' })).toBeChecked()
  await submit.click()
  await expect(
    page.getByRole('status').filter({ hasText: '已提交' }),
  ).toHaveText('已提交3条。')
  expect(submitted).toEqual([
    'https://x.com/fixture/status/1',
    'https://t.me/harbor_notes',
    'https://t.me/tide_office',
  ])
  // Remembered: the next handle starts as Telegram's.
  await page.reload()
  await field.fill('a.b')
  await expect(choice.getByRole('radio', { name: 'Telegram' })).toBeChecked()
  // A handle the platform does not allow is said, and not counted.
  await expect(
    page.getByText('不是Telegram的用户名，将会忽略：a.b'),
  ).toBeVisible()
  await expect(submit).toBeDisabled()
  await choice.getByText('Instagram').click()
  await expect(submit).toHaveText('采集')
  await expect(submit).toBeEnabled()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the platforms of handles and the scope show every name whole', async ({
    page,
  }) => {
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname
      if (path === '/v1/session')
        return r.fulfill({
          json: {
            user: { id: 'a1', name: '管理员', role: 'admin' },
            can: { capture: true, admin: true },
          },
        })
      if (path === '/v1/captures' || path === '/v1/collections')
        return r.fulfill({ json: { items: [] } })
      return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
    })
    await page.goto('/captures')
    await page
      .getByRole('textbox', { name: '链接或用户名', exact: true })
      .fill('@harbor_notes\ntide_office')
    const platforms = page.getByRole('radiogroup', { name: '用户名所属平台' })
    await expectSegmentsFit(platforms)
    await expectSegmentsFit(
      page.getByRole('radiogroup', { name: '采集记录的范围' }),
    )
    // The longest name chosen, in bold: still whole, and the one raised.
    await platforms.getByText('Instagram').click()
    await expect(
      platforms.getByRole('radio', { name: 'Instagram' }),
    ).toBeChecked()
    await expectSegmentsFit(platforms)
  })
})

test('submits links and follows the record until it finishes', async ({
  page,
}) => {
  const submitted: unknown[] = []
  let records: ReturnType<typeof record>[] = []
  let polls = 0
  let listReloads = 0
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections') {
      listReloads++
      return r.fulfill({ json: { items: [] } })
    }
    if (path === '/v1/captures' && request.method() === 'POST') {
      const body = request.postDataJSON()
      submitted.push(body)
      if (body.url.includes('unsupported.test'))
        return r.fulfill({ status: 400, json: { error: '不支持的链接' } })
      records = [
        record({
          state: 'downloading',
          media: { total: 4, ready: 1, failed: 0 },
        }),
      ]
      return r.fulfill({ status: 202, json: { id: 'job', state: 'queued' } })
    }
    if (path === '/v1/captures') {
      // The capture finishes one poll after it was submitted.
      if (records.length && ++polls > 1)
        records = [
          record({
            state: 'partial',
            done: true,
            media: { total: 4, ready: 3, failed: 1 },
          }),
        ]
      return r.fulfill({ json: { items: records } })
    }
    if (path === `/v1/captures/${post}`)
      return r.fulfill({
        json: detail({
          state: 'partial',
          done: true,
          media: { total: 4, ready: 3, failed: 1 },
          warnings: ['部分资源类型不支持或资源数量超过限制'],
          media_items: [
            { position: 0, kind: 'image', state: 'ready' },
            {
              position: 1,
              kind: 'video',
              state: 'failed',
              error: '请求超时',
            },
          ],
        }),
      })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto('/')
  await page.getByRole('link', { name: '采集', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('采集')
  // An empty list says nothing once loaded.
  await expect.poll(() => listReloads).toBeGreaterThan(0)
  await expect(page.getByText(/暂无/)).toHaveCount(0)
  const before = listReloads

  const submit = page.getByRole('button', { name: /^采集/ })
  await expect(submit).toBeDisabled()
  // No label shown above the field; it keeps its name and placeholder.
  const field = page.getByRole('textbox', { name: '链接或用户名', exact: true })
  await expect(field).toHaveAttribute(
    'placeholder',
    '粘贴链接或 @用户名，可多条',
  )
  await expect(
    page.locator('form').filter({ has: field }).getByText('链接或用户名', {
      exact: true,
    }),
  ).toHaveCount(0)
  // A filled field in the card, its edge where Capture Options' text starts.
  const fieldBox = (await field.boundingBox())!
  const optionsRow = (await page
    .getByText('采集选项', { exact: true })
    .boundingBox())!
  expect(Math.abs(fieldBox.x - optionsRow.x)).toBeLessThan(1)
  await expect(field).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(field).toHaveCSS('border-top-left-radius', '12px')
  // The same field as the note in 「我的整理」 (style.css's .row-field).
  await expect(field).toHaveCSS('padding-top', '11px')
  await expect(field).toHaveCSS('font-size', '15px')
  await page
    .getByLabel('链接或用户名', { exact: true })
    .fill(
      'fxtwitter.com/fixture/status/1 和 https://unsupported.test/a 两条链接',
    )
  await expect(submit).toHaveText('采集2条')
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText(
    '已提交1条，1条未提交：不支持的链接',
  )
  // The defaults, the same as an update's.
  const options = {
    posts: 'latest',
    count: 100,
    capture_references: true,
    relations: false,
    max_file_mb: 0,
  }
  expect(submitted).toEqual([
    { url: 'https://fxtwitter.com/fixture/status/1', options },
    { url: 'https://unsupported.test/a', options },
  ])
  // The link that failed stays to be corrected.
  await expect(page.getByLabel('链接或用户名', { exact: true })).toHaveValue(
    'https://unsupported.test/a',
  )

  const row = page.getByRole('link', { name: /x\.com\/fixture\/status\/1/ })
  await expect(row).toContainText('正在保存媒体')
  await expect(row).toContainText('媒体1/4')
  await expect(row.getByRole('progressbar')).toHaveAttribute('value', '0.25')
  // Polling picks up the finished capture without a reload.
  await expect(row).toContainText('部分缺失')
  await expect(row).toContainText('媒体3/4 · 失败1')
  await expect(row.getByRole('progressbar')).toHaveCount(0)

  await row.click()
  await expect(page.locator('h1')).toHaveText('采集记录')
  const reasons = page.locator('section').filter({
    has: page.getByRole('heading', { name: '失败原因', exact: true }),
  })
  await expect(reasons).toContainText('部分资源类型不支持或资源数量超过限制')
  await expect(reasons).toContainText('请求超时')
  const media = page.locator('section').filter({
    has: page.getByRole('heading', { name: '未保存的媒体', exact: true }),
  })
  await expect(media).toContainText('视频2')
  await expect(media).not.toContainText('图片1')
  await media.getByRole('button', { name: '显示全部2项' }).click()
  await expect(page.getByText('图片1')).toBeVisible()

  // Finished captures changed the library, so its list loads again.
  await page.getByRole('link', { name: '返回' }).click()
  await expect(page.locator('h1')).toHaveText('采集')
  // Captures is a tab's root, with no back button: the library is Explore's.
  await expect(page.getByRole('link', { name: '返回' })).toHaveCount(0)
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '探索' })
    .click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect.poll(() => listReloads).toBeGreaterThan(before)
})

test('shows collection progress, member failures, stop and retry', async ({
  page,
}) => {
  const members = {
    total: 3,
    complete: 1,
    partial: 0,
    failed: 1,
    pending: 1,
    done: false,
  }
  let current = detail({
    id: profile,
    kind: 'profile',
    url: 'https://x.com/fixture',
    state: 'complete',
    members,
    reasons: [{ reason: '动态不存在或已删除', count: 1 }],
    media: { total: 2, ready: 2, failed: 0 },
    media_items: [
      { position: 0, kind: 'image', purpose: 'avatar', state: 'ready' },
      { position: 1, kind: 'image', purpose: 'banner', state: 'ready' },
    ],
  })
  const memberQueries: string[] = []
  const posted: string[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections') return r.fulfill({ json: { items: [] } })
    if (path === `/v1/captures/${profile}/members`) {
      const state = url.searchParams.get('state') || ''
      memberQueries.push(state)
      const failed = {
        job_id: 'member-failed',
        collection_id: collection,
        saved: true,
        url: 'https://x.com/fixture/status/2',
        state: 'failed',
        error: '动态不存在或已删除',
        retryable: true,
        reasons: [],
        created_at: '2026-10-14T08:00:01Z',
      }
      const complete = {
        ...failed,
        job_id: 'member-complete',
        url: 'https://x.com/fixture/status/3',
        state: 'complete',
        error: undefined,
        retryable: undefined,
        library_id: collection,
      }
      // Profiles saved by their id: named by what is stored, linked to
      // the library when it holds them, else to the platform.
      const account = {
        ...complete,
        job_id: 'member-account',
        kind: 'profile',
        url: 'https://x.com/i/user/900000000000000301',
        handle: 'orla_fixture',
        name: 'Orla',
      }
      const unsaved = {
        ...account,
        job_id: 'member-unsaved',
        url: 'https://x.com/i/user/1',
        handle: 'cat',
        name: 'Cat',
        library_id: undefined,
      }
      // The source reported this one deleted, so it cannot be retried.
      const gone = {
        ...failed,
        job_id: 'member-gone',
        retryable: undefined,
        url: 'https://x.com/fixture/status/4',
        gone: true,
      }
      return r.fulfill({
        json: {
          items: state
            ? [failed, gone]
            : [failed, complete, gone, account, unsaved],
        },
      })
    }
    if (path === `/v1/captures/${profile}/stop`) {
      posted.push('stop')
      current = {
        ...current,
        stopped: true,
        done: true,
        members: { ...members, pending: 0, done: true },
        retryable: 1,
      }
      return r.fulfill({ status: 204 })
    }
    if (path === `/v1/captures/${profile}/retry-failed`) {
      const body = request.postDataJSON()
      posted.push(`retry-failed:${body.id ?? 'all'}`)
      const count = current.retryable ?? 0
      current = { ...current, retryable: 0 }
      return r.fulfill({ status: 202, json: { count } })
    }
    if (path === `/v1/captures/${profile}/retry`) {
      posted.push('retry')
      return r.fulfill({ json: { record_id: retried } })
    }
    if (path === '/v1/captures')
      return r.fulfill({
        json: { items: [record({ id: retried, kind: 'profile' }), current] },
      })
    if (path === `/v1/captures/${profile}`) return r.fulfill({ json: current })
    if (path === `/v1/captures/${retried}`)
      return r.fulfill({
        json: detail({ id: retried, kind: 'profile', members }),
      })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${profile}`)
  // The toast region is a status too; this is the record's own line.
  const status = page.locator('p[role=status]')
  await expect(status).toContainText('正在保存动态 · 动态2/3 · 失败1')
  await expect(page.getByRole('progressbar')).toBeVisible()
  // Saved media are only counted; there is nothing missing to list.
  await expect(status).toContainText('动态2/3')
  await expect(page.getByText('已保存2/2，失败0')).toBeVisible()
  await expect(page.getByRole('heading', { name: /媒体/ })).toHaveCount(0)
  await expect(page.getByText('动态不存在或已删除').first()).toBeVisible()

  // Its members predate telling new posts from updates, so all are listed
  // by default; problems remain available in their tab.
  // A failed post has no page to open: plain text, not a link.
  const failed = page.locator('span.member-main', {
    hasText: /^x\.com\/fixture\/status\/2/,
  })
  await expect(failed).toContainText('失败')
  const all = page.getByRole('tab', { name: '全部 3' })
  await expect(all).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: /^新增记录/ })).toHaveCount(0)
  await expect(page.getByText('x.com/fixture/status/3')).toBeVisible()
  await expect(
    page.getByRole('link', { name: /^x\.com\/fixture\/status\/3/ }),
  ).toHaveAttribute('href', new RegExp(`/collection/${collection}$`))
  await expect(
    page.getByRole('link', { name: /^Orla @orla_fixture/ }),
  ).toHaveAttribute('href', new RegExp(`/collection/${collection}$`))
  await expect(page.getByRole('link', { name: /^Cat @cat/ })).toHaveAttribute(
    'href',
    'https://x.com/i/user/1',
  )
  await page.getByRole('tab', { name: '异常记录 1' }).click()
  await expect(page.getByText('x.com/fixture/status/3')).toHaveCount(0)
  await all.click()
  await expect(page.getByText('x.com/fixture/status/3')).toBeVisible()
  // The tab seen before shows again without loading.
  expect(memberQueries).toEqual(['', 'problem'])
  // The post still running has its own tab while it lasts.
  const running = page.getByRole('tab', { name: '进行中 1' })
  await expect(running).toBeVisible()

  // A failed post can be retried while the rest still runs; the record as
  // a whole only once it finished.
  const retryMember = page.getByRole('button', {
    name: '重试 x.com/fixture/status/2',
  })
  await expect(retryMember).toBeVisible()
  await expect(
    page.getByRole('button', { name: '重新采集', exact: true }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: '中止', exact: true }).click()
  await expect(status).toContainText('已中止')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(running).toHaveCount(0)

  // What failed is fetched again inside this record, all or one at a time;
  // one the source reported gone is not offered.
  await expect(
    page.getByRole('button', { name: '重试 x.com/fixture/status/4' }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: '全部重试', exact: true }).click()
  await expect(page.getByText('正在重试1项。')).toBeVisible()
  await expect(
    page.getByRole('button', { name: '全部重试', exact: true }),
  ).toHaveCount(0)
  await retryMember.click()
  await expect(page.getByText('没有可重试的项目。')).toBeVisible()

  await page.getByRole('button', { name: '重新采集', exact: true }).click()
  // Retrying the whole record opens the record it created.
  await expect(page).toHaveURL(new RegExp(`/captures/${retried}$`))
  expect(posted).toEqual([
    'stop',
    'retry-failed:all',
    'retry-failed:member-failed',
    'retry',
  ])
})

test('a finished profile record fetches more pages as its own record', async ({
  page,
}) => {
  const next = '55555555-5555-4555-8555-555555555555'
  const members = {
    total: 100,
    complete: 100,
    partial: 0,
    failed: 0,
    pending: 0,
    done: true,
    added: 40,
    updated: 60,
  }
  const finished = detail({
    id: profile,
    kind: 'profile',
    url: 'https://x.com/fixture',
    state: 'complete',
    done: true,
    members,
    pages: { more: true, more_1000: true, failed: false },
  })
  const ops: string[] = []
  const memberQueries: (string | null)[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/captures/${profile}/pages`) {
      const { op } = request.postDataJSON()
      ops.push(op)
      if (op === 'more1000')
        return r.fulfill({ status: 409, json: { error: '没有更多动态了' } })
      return r.fulfill({ status: 202, json: { id: `job-${next}` } })
    }
    if (path === `/v1/captures/${profile}/members`) {
      memberQueries.push(new URL(request.url()).searchParams.get('state'))
      return r.fulfill({ json: { items: [] } })
    }
    if (path === '/v1/captures')
      return r.fulfill({
        json: {
          items: [record({ id: next, kind: 'profile' }), finished],
        },
      })
    if (path === `/v1/captures/${profile}`) return r.fulfill({ json: finished })
    if (path === `/v1/captures/${next}`)
      return r.fulfill({
        json: detail({ id: next, kind: 'profile', members }),
      })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${profile}`)
  await expect(page.locator('p[role=status]')).toContainText(
    '已完成 · 动态100/100 · 新增40 · 更新60',
  )
  await expect(page.getByText('新增40，更新60')).toBeVisible()
  // Posts are split by what this record did to the library.
  await expect(page.getByRole('tab', { name: '新增记录 40' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('tab', { name: '更新记录 60' })).toBeVisible()
  // Nothing failed, so there is no tab for it.
  await expect(page.getByRole('tab', { name: /^异常记录/ })).toHaveCount(0)
  expect(memberQueries).toEqual(['added'])
  await expect(page.getByRole('button', { name: '重试本页' })).toHaveCount(0)
  await page.getByRole('button', { name: '抓取1000条' }).click()
  await expect(page.getByText('没有更多动态了')).toBeVisible()
  await page.getByRole('button', { name: '抓取更多' }).click()
  await expect(page).toHaveURL(new RegExp(`/captures/${next}$`))
  // The next page is still running, so it offers nothing to continue yet.
  await expect(page.getByRole('button', { name: '抓取更多' })).toHaveCount(0)
  expect(ops).toEqual(['more1000', 'more'])
})

test('loads more capture members automatically at the bottom', async ({
  page,
}) => {
  const cursors: string[] = []
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/members')) {
      const cursor = url.searchParams.get('cursor') || ''
      cursors.push(cursor)
      return route.fulfill({
        json: {
          items: Array.from({ length: cursor ? 1 : 30 }, (_, index) => ({
            job_id: `member-${cursor || 'first'}-${index}`,
            url: `https://x.com/fixture/status/${cursor ? 999 : index + 1}`,
            state: 'complete',
            saved: true,
            collection_id: collection,
            reasons: [],
          })),
          next_cursor: cursor ? '' : 'next-page',
        },
      })
    }
    return route.fulfill({
      json:
        url.pathname === `/v1/captures/${profile}`
          ? detail({
              id: profile,
              kind: 'profile',
              state: 'complete',
              done: true,
              members: {
                total: 31,
                complete: 31,
                partial: 0,
                pending: 0,
                failed: 0,
                done: true,
              },
            })
          : {},
    })
  })
  await page.goto(`/captures/${profile}`)
  await expect(page.locator('.member')).toHaveCount(30)
  await page.locator('.member').last().scrollIntoViewIfNeeded()
  await expect(page.locator('.member')).toHaveCount(31)
  expect(cursors).toEqual(['', 'next-page'])
  await expect(
    page.getByRole('button', { name: '加载更多', exact: true }),
  ).toHaveCount(0)
})

test('an update reads as one record in the list', async ({ page }) => {
  const folderUpdate = record({
    id: retried,
    job_id: '',
    collection_id: '',
    url: '',
    input: '',
    platform: '',
    kind: '',
    members: {
      total: 14,
      complete: 9,
      partial: 0,
      failed: 1,
      pending: 2,
      done: false,
      added: 3,
      updated: 6,
    },
    update: {
      target: 'folder',
      target_id: collection,
      name: '猫',
      posts: 10,
      profiles: 2,
      older: false,
      queued: 2,
      skipped: 0,
    },
  })
  const selection = record({
    id: profile,
    url: '',
    state: 'complete',
    done: true,
    members: {
      total: 3,
      complete: 3,
      partial: 0,
      failed: 0,
      pending: 0,
      done: true,
      added: 0,
      updated: 3,
    },
    update: {
      target: 'many',
      posts: 3,
      profiles: 0,
      older: false,
      queued: 0,
      skipped: 0,
    },
  })
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/captures')
      return r.fulfill({ json: { items: [folderUpdate, selection] } })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto('/captures')
  const running = page.getByRole('link', { name: /更新收藏夹「猫」/ })
  await expect(running).toContainText('正在更新')
  await expect(running).toContainText('新增3 · 更新6 · 异常1 · 进行中4')
  await expect(running.getByRole('progressbar')).toHaveAttribute(
    'value',
    String(10 / 14),
  )
  const done = page.getByRole('link', { name: /更新3项/ })
  await expect(done).toContainText('已完成')
  await expect(done).toContainText('更新3')

  // A record that opens shades under a hovering pointer, as the feed's rows.
  const shade = (link: typeof done) =>
    link.evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.mouse.move(0, 0)
  const clear = await shade(done)
  await done.hover()
  await expect.poll(() => shade(done)).not.toBe(clear)
  await running.hover()
  await expect.poll(() => shade(done)).toBe(clear)
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('a tapped capture record keeps no hover shade', async ({ page }) => {
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname
      if (path === '/v1/session') return r.fulfill({ json: {} })
      if (path === '/v1/captures')
        return r.fulfill({
          json: { items: [record({ state: 'complete', done: true })] },
        })
      if (path === `/v1/captures/${post}`)
        return r.fulfill({
          json: detail({ state: 'complete', done: true }),
        })
      return r.fulfill({ json: { items: [] } })
    })
    await page.goto('/captures')
    expect(
      await page.evaluate(() => matchMedia('(hover: hover)').matches),
    ).toBe(false)
    const row = page.locator('a.record')
    await row.tap()
    await expect(page).toHaveURL(new RegExp(`/captures/${post}$`))
    await page.goBack()
    await expect(row).toBeVisible()
    await expect
      .poll(() => row.evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe('rgba(0, 0, 0, 0)')
  })
})

test("an update's profile stopped by the post cap reads on in the same record", async ({
  page,
}) => {
  let continued = false
  const members = (pending: number) => ({
    total: 1001 + pending,
    complete: 1001,
    partial: 0,
    failed: 0,
    pending,
    done: pending === 0,
    added: 1000,
    updated: 1,
  })
  const update = () =>
    detail({
      id: retried,
      job_id: '',
      collection_id: profile,
      url: 'https://x.com/cat',
      kind: 'profile',
      state: continued ? 'queued' : 'complete',
      done: !continued,
      members: members(continued ? 100 : 0),
      update: {
        target: 'collection',
        target_id: profile,
        handle: 'cat',
        posts: 0,
        profiles: 1,
        older: false,
        queued: 0,
        skipped: 0,
      },
      profiles: [
        {
          collection_id: profile,
          url: 'https://x.com/cat',
          handle: 'cat',
          state: 'complete',
          posts: continued
            ? {
                total: 1100,
                finished: 1000,
                pending: 100,
                done: false,
                capped: false,
              }
            : {
                total: 1000,
                finished: 1000,
                pending: 0,
                done: true,
                capped: true,
              },
        },
      ],
    })
  const sent: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/updates/${retried}/continue`) {
      sent.push(request.postDataJSON())
      continued = true
      return r.fulfill({ status: 204 })
    }
    if (path === `/v1/captures/${retried}/members`)
      return r.fulfill({ json: { items: [] } })
    if (path === `/v1/captures/${retried}`) return r.fulfill({ json: update() })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${retried}`)
  // The profiles are a tab, left of the updated posts.
  await expect(page.getByRole('tab')).toHaveText([
    '新增记录 1000',
    '账号 1',
    '更新记录 1',
  ])
  await page.getByRole('tab', { name: '账号 1' }).click()
  const profiles = page.locator('body')
  await expect(profiles).toContainText('资料 ✓ · 动态1000（未到已有数据）')
  await page.getByRole('button', { name: '继续抓取' }).click()
  // The same record, now reading on.
  await expect(profiles).toContainText('资料 ✓ · 动态1000/1100')
  await expect(page).toHaveURL(new RegExp(`/captures/${retried}$`))
  await expect(page.getByRole('button', { name: '继续抓取' })).toHaveCount(0)
  expect(sent).toEqual([{ collection_id: profile }])
})

test("an update's failed parts are retried one at a time or all at once", async ({
  page,
}) => {
  // What is still failed: the profile, a page of its posts, its following
  // list, a post of the update.
  const failed = new Set(['profile-job', 'page-2', 'following', 'post-job'])
  const update = () =>
    detail({
      id: retried,
      job_id: '',
      collection_id: '',
      saved: false,
      url: '',
      kind: '',
      state: failed.size ? 'partial' : 'complete',
      done: true,
      retryable: failed.size,
      members: {
        total: 4,
        complete: 3,
        partial: 0,
        failed: failed.has('post-job') ? 1 : 0,
        pending: failed.has('post-job') ? 0 : 1,
        done: true,
        added: 0,
        updated: 3,
      },
      update: {
        target: 'many',
        posts: 1,
        profiles: 1,
        older: false,
        queued: 0,
        skipped: 1,
        skip_problems: 0,
      },
      profiles: [
        {
          collection_id: profile,
          url: 'https://x.com/cat',
          handle: 'cat',
          state: failed.has('profile-job') ? 'failed' : 'queued',
          job_id: 'profile-job',
          retryable: failed.has('profile-job'),
          posts: {
            total: 4,
            finished: 2,
            pending: 0,
            done: true,
            capped: false,
            retryable: failed.has('page-2') ? 1 : 0,
            retry_id: `posts:${profile}`,
            pages: failed.has('page-2')
              ? [{ id: 'page-2', number: 2, error: '时间线读取失败' }]
              : [],
          },
          relations: [
            {
              id: 'following',
              list: 'following',
              state: failed.has('following') ? 'failed' : 'running',
              fetched: 2,
              retryable: failed.has('following'),
            },
          ],
        },
      ],
    })
  const sent: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/captures/${retried}/retry-failed`) {
      const body = request.postDataJSON()
      sent.push(body)
      const ids = body.id ? [body.id] : [...failed]
      for (const id of ids) failed.delete(id)
      return r.fulfill({ json: { count: ids.length } })
    }
    if (path === `/v1/captures/${retried}/members`)
      return r.fulfill({
        json: {
          items:
            url.searchParams.get('state') === 'problem'
              ? [
                  ...(failed.has('post-job')
                    ? [
                        {
                          job_id: 'post-job',
                          collection_id: collection,
                          saved: true,
                          url: 'https://x.com/fixture/status/9',
                          state: 'failed',
                          error: '动态暂不可见',
                          reasons: [],
                          retryable: true,
                          created_at: '2026-10-14T08:00:01Z',
                        },
                      ]
                    : []),
                ]
              : url.searchParams.get('state') === 'skipped'
                ? [
                    // Taken out of the library before its turn came.
                    {
                      job_id: 'skipped:2',
                      collection_id: post,
                      saved: false,
                      url: 'https://x.com/fixture/status/8',
                      state: 'skipped',
                      error: '已移出收藏库',
                      reasons: [],
                      created_at: '2026-10-14T08:00:02Z',
                    },
                  ]
                : [],
        },
      })
    if (path === `/v1/captures/${retried}`) return r.fulfill({ json: update() })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${retried}`)
  const retry = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await expect(retry('重试 @cat 资料')).toBeVisible()
  await expect(page.getByText('时间线读取失败')).toBeVisible()
  await retry('重试 @cat 动态第2页').click()
  await expect(retry('重试 @cat 动态第2页')).toHaveCount(0)
  await retry('重试 @cat 关注名单').click()
  await expect(retry('重试 @cat 关注名单')).toHaveCount(0)
  // The rest at once: the profile and the failed post.
  await retry('全部重试').click()
  await expect(retry('全部重试')).toHaveCount(0)
  await expect(retry('重试 @cat 资料')).toHaveCount(0)
  expect(sent).toEqual([{ id: 'page-2' }, { id: 'following' }, {}])

  // A skipped item is its own row with its own reason, and no retry.
  await page.getByRole('tab', { name: '跳过 1' }).click()
  const skippedRow = page.locator('.member', {
    hasText: 'x.com/fixture/status/8',
  })
  await expect(skippedRow).toContainText('已移出收藏库')
  await expect(skippedRow).toContainText('已跳过')
  await expect(skippedRow.getByRole('button')).toHaveCount(0)
  await expect(skippedRow.getByRole('link')).toHaveCount(0)
})

test("a retried part's result shows without reloading, its reason and count gone", async ({
  page,
}) => {
  const reason = '媒体服务器上没有这个文件（HTTP 404）'
  // The record still reads as done right after the retry: the retried
  // media finished before anything saw it running.
  let retried = false
  let reads = 0
  const update = () => {
    const fixed = retried && reads > 1
    return detail({
      id: post,
      job_id: '',
      collection_id: '',
      saved: false,
      url: '',
      kind: '',
      state: fixed ? 'complete' : 'partial',
      done: true,
      retryable: fixed ? 0 : 1,
      reasons: fixed ? [] : [{ reason, count: 1 }],
      members: {
        total: 2,
        complete: fixed ? 2 : 1,
        partial: fixed ? 0 : 1,
        failed: 0,
        pending: 0,
        done: true,
        added: 0,
        updated: 2,
      },
      update: {
        target: 'many',
        posts: 2,
        profiles: 0,
        older: false,
        queued: 0,
        skipped: 0,
      },
    })
  }
  const partial = {
    job_id: 'post-job',
    collection_id: collection,
    library_id: collection,
    saved: true,
    url: 'https://x.com/fixture/status/9',
    state: 'partial',
    error: '',
    reasons: [reason],
    retryable: true,
    created_at: '2026-10-14T08:00:01Z',
  }
  const complete = {
    ...partial,
    state: 'complete',
    reasons: [],
    retryable: false,
  }
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/captures/${post}/retry-failed`) {
      retried = true
      return r.fulfill({ json: { count: 1 } })
    }
    if (path === `/v1/captures/${post}/members`) {
      const state = url.searchParams.get('state')
      const fixed = retried && reads > 1
      const other = {
        ...complete,
        job_id: 'other',
        url: 'https://x.com/fixture/status/8',
      }
      return r.fulfill({
        json: {
          items:
            state === 'problem'
              ? fixed
                ? []
                : [partial]
              : [other, ...(fixed ? [complete] : [])],
        },
      })
    }
    if (path === `/v1/captures/${post}`) {
      if (retried) reads++
      return r.fulfill({ json: update() })
    }
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${post}`)
  const status = page.locator('p[role=status]')
  await expect(status).toContainText('部分缺失 · 更新2 · 异常1')
  await expect(page.getByText('失败原因')).toBeVisible()
  await page.getByRole('tab', { name: '异常记录 1' }).click()
  await page
    .getByRole('button', { name: '重试 x.com/fixture/status/9' })
    .click()
  await expect(page.getByText('正在重试1项。')).toBeVisible()
  // Read again until the result is in: the reason, errors and its tab go.
  await expect(status).toContainText('已完成 · 更新2', { timeout: 10_000 })
  await expect(status).not.toContainText('异常')
  await expect(page.getByText('失败原因')).toHaveCount(0)
  await expect(page.getByText(reason)).toHaveCount(0)
  await expect(page.getByRole('tab', { name: /^异常记录/ })).toHaveCount(0)
  await expect(page.getByText('x.com/fixture/status/9')).toBeVisible()
})

test("a member's text selects like a post's; a click opens it", async ({
  page,
}) => {
  const reason = '媒体服务器上没有这个文件（HTTP 404）'
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    const path = url.pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/collections/${collection}`)
      return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
    if (path === `/v1/captures/${profile}/members`)
      return r.fulfill({
        json: {
          items: [
            {
              job_id: 'post-job',
              collection_id: collection,
              library_id: collection,
              saved: true,
              url: 'https://x.com/x/status/9',
              state: 'partial',
              error: '',
              reasons: [reason],
              retryable: true,
              created_at: '2026-10-14T08:00:01Z',
            },
          ],
        },
      })
    if (path === `/v1/captures/${profile}`)
      return r.fulfill({
        json: detail({
          id: profile,
          kind: 'profile',
          url: 'https://x.com/fixture',
          state: 'partial',
          done: true,
          members: {
            total: 1,
            complete: 0,
            partial: 1,
            failed: 0,
            pending: 0,
            done: true,
            added: 0,
            updated: 1,
          },
        }),
      })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${profile}`)
  const row = page.locator('.member', { hasText: 'x.com/x/status/9' })
  // The link is named by the title; the title, the reason and the state
  // read apart, as
  // text copied from the row does (laid out, which `textContent` is not).
  await expect(
    row.getByRole('link', { name: 'x.com/x/status/9', exact: true }),
  ).toBeVisible()
  // eslint-disable-next-line unicorn/prefer-dom-node-text-content
  expect(await row.locator('.member-main').evaluate((el) => el.innerText)).toBe(
    `x.com/x/status/9\n${reason}\n部分缺失`,
  )

  // Dragging over the reason selects it and opens nothing.
  const text = row.getByText(reason)
  const box = (await text.boundingBox())!
  await page.mouse.move(box.x + 1, box.y + 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, box.y + box.height - 2, {
    steps: 8,
  })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(reason)
  await expect(page).toHaveURL(`/captures/${profile}`)
  // A click in the selection only clears it.
  await page.mouse.click(box.x + 4, box.y + 4)
  await expect(page).toHaveURL(`/captures/${profile}`)

  // The title selects the same way: dragging over it opens nothing.
  const title = row.locator('.row-title')
  const head = (await title.boundingBox())!
  await page.mouse.move(head.x + 1, head.y + head.height / 2)
  await page.mouse.down()
  await page.mouse.move(head.x + head.width - 1, head.y + head.height / 2, {
    steps: 8,
  })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()?.toString())).toContain(
    'status/9',
  )
  await expect(page).toHaveURL(`/captures/${profile}`)
  // A click in that selection clears it; a plain click on the title or
  // anywhere on the row then opens the post.
  await page.mouse.click(head.x + 4, head.y + head.height / 2)
  await expect(page).toHaveURL(`/captures/${profile}`)
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('')
  await page.mouse.click(head.x + 4, head.y + head.height / 2)
  await expect(page).toHaveURL(`/collection/${collection}`)
  await page.goBack()
  await expect(page).toHaveURL(`/captures/${profile}`)
  const again = (await row.getByText(reason).boundingBox())!
  await page.mouse.click(again.x + 4, again.y + 4)
  await expect(page).toHaveURL(`/collection/${collection}`)
})

test("an update's profile whose posts were cut short is retried from the record", async ({
  page,
}) => {
  const reason = '动态获取中断：请求超时。'
  let retried = false
  const sent: unknown[] = []
  const update = () =>
    detail({
      id: post,
      job_id: '',
      collection_id: '',
      saved: false,
      url: '',
      kind: '',
      state: retried ? 'queued' : 'partial',
      done: !retried,
      retryable: retried ? 0 : 1,
      reasons: retried ? [] : [{ reason, count: 1 }],
      members: {
        total: 1,
        complete: 0,
        partial: retried ? 0 : 1,
        failed: 0,
        pending: retried ? 1 : 0,
        done: !retried,
        added: 0,
        updated: retried ? 0 : 1,
      },
      update: {
        target: 'many',
        posts: 0,
        profiles: 1,
        older: false,
        queued: 0,
        skipped: 0,
      },
      profiles: [
        {
          collection_id: profile,
          url: 'https://x.com/cat',
          handle: 'cat',
          state: retried ? 'queued' : 'partial',
          job_id: 'profile-job',
          ...(retried ? {} : { retryable: true, interrupted: true }),
          posts: {
            total: 0,
            finished: 0,
            pending: 0,
            done: true,
            capped: false,
            retryable: 0,
            retry_id: `posts:${profile}`,
            pages: [],
          },
        },
      ],
    })
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === `/v1/captures/${post}/retry-failed`) {
      sent.push(request.postDataJSON())
      retried = true
      return r.fulfill({ json: { count: 1 } })
    }
    if (path === `/v1/captures/${post}/members`)
      return r.fulfill({
        json: {
          items: [
            {
              job_id: 'profile-job',
              collection_id: profile,
              library_id: profile,
              saved: true,
              kind: 'profile',
              url: 'https://x.com/cat',
              handle: 'cat',
              state: retried ? 'queued' : 'partial',
              error: '',
              reasons: retried ? [] : [reason],
              ...(retried ? {} : { retryable: true }),
              created_at: '2026-10-14T08:00:01Z',
            },
          ],
        },
      })
    if (path === `/v1/captures/${post}`) return r.fulfill({ json: update() })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto(`/captures/${post}`)
  // Under the accounts tab, its posts and profile are read again as one part.
  await page.getByRole('tab', { name: '账号 1' }).click()
  await expect(
    page.getByRole('button', { name: '重试 @cat 资料与动态', exact: true }),
  ).toBeVisible()
  await expect(page.getByText('动态获取中断', { exact: true })).toBeVisible()
  // Under the errors tab, with its reason and its own retry.
  await page.getByRole('tab', { name: '异常记录 1' }).click()
  const row = page.locator('.member', { hasText: '@cat' })
  await expect(row).toContainText(reason)
  await expect(row).toContainText('部分缺失')
  await row.getByRole('button', { name: '重试 @cat' }).click()
  await expect(page.getByText('正在重试1项。')).toBeVisible()
  expect(sent).toEqual([{ id: 'profile-job' }])
  await expect(page.locator('p[role=status]')).toContainText('正在更新')
  await expect(page.getByText(reason)).toHaveCount(0)
})

test('skipped items have their own tab, and the tabs scroll on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 })
  const member = (id: string, error: string, state = 'skipped') => ({
    job_id: `skipped:${id}`,
    collection_id: collection,
    saved: false,
    url: `https://x.com/fixture/status/${id}`,
    state,
    error,
    reasons: [],
    created_at: '2026-10-14T08:00:00Z',
  })
  const members: Record<string, unknown[]> = {
    skipped: [member('7', '10 分钟内已更新')],
    problem: [member('8', '没有可用的采集账号')],
  }
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/session') return r.fulfill({ json: {} })
    if (url.pathname === `/v1/captures/${retried}/members`)
      return r.fulfill({
        json: { items: members[url.searchParams.get('state')!] ?? [] },
      })
    if (url.pathname === `/v1/captures/${retried}`)
      return r.fulfill({
        json: detail({
          id: retried,
          state: 'partial',
          done: true,
          members: {
            total: 3000,
            complete: 2000,
            partial: 0,
            failed: 1000,
            pending: 0,
            done: true,
            added: 1000,
            updated: 1000,
          },
          profiles: [
            {
              collection_id: profile,
              url: 'https://x.com/fixture',
              state: 'complete',
            },
          ],
          update: {
            target: 'many',
            posts: 3000,
            profiles: 1,
            older: false,
            queued: 0,
            skipped: 1001,
            skip_problems: 1,
          },
        }),
      })
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto(`/captures/${retried}`)
  await expect(page.getByRole('status').first()).toContainText(
    '异常1001 · 跳过1000',
  )
  const list = page.getByRole('tablist', { name: '记录明细' })
  const skipped = page.getByRole('tab', { name: '跳过 1000' })
  await expect(skipped).not.toBeInViewport({ ratio: 1 })
  // One line, scrolled sideways, the page itself no wider.
  expect(
    await list.evaluate((el) => ({
      scrolls: el.scrollWidth > el.clientWidth,
      rows: new Set(
        [...el.children].map((tab) => tab.getBoundingClientRect().top),
      ).size,
      page: document.documentElement.scrollWidth,
    })),
  ).toEqual({ scrolls: true, rows: 1, page: 390 })
  // The tab chosen by keyboard is brought into view.
  await page.getByRole('tab', { selected: true }).focus()
  await page.keyboard.press('End')
  await expect(skipped).toBeFocused()
  await expect(skipped).toHaveAttribute('aria-selected', 'true')
  await expect(skipped).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('tabpanel')).toContainText('10 分钟内已更新')
  await page.keyboard.press('Home')
  await expect(page.getByRole('tab').first()).toBeInViewport({ ratio: 1 })
  expect(await list.evaluate((el) => el.scrollLeft)).toBeLessThanOrEqual(2)
})

test('Mini App submits from the form, gives feedback and opens settings', async ({
  page,
}) => {
  await miniApp(page, { platform: 'ios' })
  await page.route('**/v1/**', (r) => r.fulfill({ json: { items: [] } }))
  await page.goto('/captures')
  await page
    .getByLabel('链接或用户名', { exact: true })
    .fill('https://x.com/fixture/status/1')
  await page.getByRole('button', { name: '采集', exact: true }).click()
  await expect
    .poll(async () => (await telegramState(page)).haptics)
    .toContain('notification success')
  expect((await telegramState(page)).settingsButton).toBe(true)
  await page
    .getByLabel('链接或用户名', { exact: true })
    .fill('https://x.com/fixture/status/2')
  await telegramEvent(page, 'settings_button_pressed')
  await expect(page).toHaveURL(/\/settings$/)
})
