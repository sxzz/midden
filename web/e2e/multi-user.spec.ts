import { Buffer } from 'node:buffer'
import process from 'node:process'
import { folders, mockDesktop, POST_ID, PROFILE_ID } from './desktop-mock'
import { expect, test, type Page } from './test'

// Multiple users in the web app (docs/design/multi-user.md §10.8): the
// admin's Users page and invites, what a user other than the admin is shown
// (capturing and their own organisation; nothing that deletes from the pool,
// shares or administers, and no request they would be refused), the admin's
// site-wide views, their own nickname, and registering with an invite.

const USER = {
  user: { id: 'u1', name: '小明', role: 'user' },
  can: {
    capture: true,
    organize: true,
    tidy: true,
    share: false,
    delete: false,
    admin: false,
  },
}
const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    tidy: true,
    share: true,
    delete: true,
    admin: true,
  },
}

/**
 * What a user's session is refused on /v1 (outside the server's
 * V1_FOR_MEMBERS, in members.test.ts): deleting from the pool, sharing, the
 * admin panel, the site-wide views.
 */
const ADMIN_ONLY = [
  /^DELETE \/collections\/[\w-]+$/,
  /^POST \/collections\/delete/,
  /^POST \/media-removals/,
  /^POST \/collections\/[\w-]+\/video-removal/,
  /^\w+ \/shares/,
  /^GET \/library$/,
  /^\w+ \/(instance|storage|queue|origins|users|invites)(\/.*)?$/,
  /[?&]scope=all/,
]

/** A record of theirs on the captures page. */
const RECORD = {
  id: 'r1',
  job_id: 'j1',
  collection_id: POST_ID,
  saved: true,
  url: 'https://x.com/a/status/1',
  input: 'https://x.com/a/status/1',
  platform: 'x',
  kind: 'post',
  state: 'complete',
  media: { total: 0, ready: 0, failed: 0 },
  created_at: '2026-11-26T01:00:00Z',
  finished_at: '2026-11-26T01:00:05Z',
  retryable: 0,
  done: true,
}

/**
 * The desktop library, signed in as `session` (a user unless said): their
 * own folders, records and watches; the shared account and one of their
 * own; versions captured by them, by another and by the system.
 */
async function signedIn(page: Page, session = USER) {
  await mockDesktop(page)
  const refused: string[] = []
  const nicknames: string[] = []
  const asked: string[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/v1/, '')
    const call = `${request.method()} ${path}${url.search}`
    asked.push(call)
    if (
      session.user.role !== 'admin' &&
      ADMIN_ONLY.some((refusedHere) => refusedHere.test(call))
    ) {
      refused.push(call)
      return r.fulfill({ status: 403, json: { error: '没有权限进行此操作' } })
    }
    if (path === '/session' && request.method() === 'PATCH') {
      nicknames.push(request.postDataJSON().name)
      return r.fulfill({
        json: {
          ...session,
          user: { ...session.user, name: nicknames.at(-1) },
        },
      })
    }
    if (path === '/session') return r.fulfill({ json: session })
    if (path === '/tokens') return r.fulfill({ json: [] })
    if (path === '/captures') {
      const all = url.searchParams.get('scope') === 'all'
      return r.fulfill({
        json: {
          items: all
            ? [
                { ...RECORD, by: { id: session.user.id, name: '管理员' } },
                {
                  ...RECORD,
                  id: 'r2',
                  input: 'https://x.com/b/status/2',
                  url: 'https://x.com/b/status/2',
                  by: { id: 'u2', name: '小红' },
                },
                {
                  ...RECORD,
                  id: 'r3',
                  input: 'https://x.com/c/status/3',
                  url: 'https://x.com/c/status/3',
                  by: { id: 'gone', name: null },
                },
              ]
            : [RECORD],
        },
      })
    }
    if (path === '/watches')
      return r.fulfill({
        json: {
          items:
            url.searchParams.get('scope') === 'all'
              ? [
                  {
                    id: 'w9',
                    by: { id: 'u2', name: '小红' },
                    target: 'folder',
                    target_id: 'f9',
                    every: { count: 1, unit: 'day' },
                    time_zone: 'UTC',
                    options: {},
                    enabled: true,
                    next_run_at: '2026-11-27T03:00:00Z',
                    created_at: '2026-11-20T00:00:00Z',
                  },
                ]
              : [],
          ...(session.user.role === 'admin'
            ? {}
            : { limit: { max: 20, used: 3 } }),
        },
      })
    if (path === '/accounts')
      return r.fulfill({
        json: {
          platforms: [
            {
              id: 'x',
              name: 'X',
              public: true,
              can_add: true,
              selected_account_id: 'own',
              shared_account_id: 'shared',
            },
          ],
          accounts: [
            {
              id: 'shared',
              name: '共享号',
              username: 'midden_shared',
              state: 'ready',
              platform: 'x',
              scope: 'shared',
              selected: false,
            },
            {
              id: 'other',
              name: '备用号',
              username: 'midden_spare',
              state: 'ready',
              platform: 'x',
              scope: 'shared',
              selected: false,
            },
            {
              id: 'own',
              name: '我的号',
              username: 'xiaoming',
              state: 'ready',
              platform: 'x',
              scope: 'personal',
              selected: true,
            },
          ],
        },
      })
    if (path.endsWith('/history'))
      return r.fulfill({
        json: {
          items: [
            {
              capture_id: 'c3',
              observed_at: '2026-11-25T10:00:00Z',
              revision_id: 'r3',
              by: { id: session.user.id, name: session.user.name },
            },
            {
              capture_id: 'c2',
              observed_at: '2026-11-10T10:00:00Z',
              revision_id: 'r2',
              by: { id: 'u2', name: '小红' },
            },
            {
              capture_id: 'c1',
              observed_at: '2026-10-01T10:00:00Z',
              revision_id: 'r1',
              by: null,
            },
          ],
        },
      })
    // The archive's counts, today's captures and updates too.
    if (path === '/library/stats')
      return r.fulfill({
        json: {
          posts: 1280,
          accounts: 42,
          with_images: 900,
          with_videos: 120,
          used_bytes: 12_800_000_000,
          saved_today: 3,
          saved_this_week: 17,
          captures_today: 4,
          updates_today: 2,
        },
      })
    return r.fallback()
  })
  return { refused, nicknames, asked }
}

/** Every button's and link's name on the page. */
const controls = (page: Page) =>
  page
    .locator('button:visible, a:visible')
    .evaluateAll((elements) =>
      elements.map((e) =>
        (e.getAttribute('aria-label') || e.textContent || '').trim(),
      ),
    )
/** What only the admin may do: delete from the pool, share, administer. */
const ADMIN_CONTROLS =
  /^删除$|删除这条|删除此媒体|删除媒体|删除所有视频|删除\d+项|公开分享|管理员面板|^用户$|恢复|全站/

test.describe('a user', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  for (const path of [
    '/',
    '/?entity_type=x.profile,instagram.profile,threads.profile,telegram.profile',
    `/folder/${folders[0]!.id}`,
    `/collection/${POST_ID}`,
    `/collection/${PROFILE_ID}`,
    `/collection/${PROFILE_ID}/history`,
    '/captures',
    '/captures/watches',
    '/relations',
    '/settings',
    '/settings/account',
    '/settings/login',
    '/settings/tokens',
  ])
    test(`sees no control only the admin may use on ${path}`, async ({
      page,
    }) => {
      const { refused } = await signedIn(page)
      await page.goto(path)
      await expect(page.locator('main h1, main h2').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      const names = await controls(page)
      expect(names.filter((name) => ADMIN_CONTROLS.test(name))).toEqual([])
      expect(refused).toEqual([])
    })

  test('has the rail with Captures, and Settings without the admin’s', async ({
    page,
  }) => {
    const { refused } = await signedIn(page)
    await page.goto('/')
    const nav = page.getByRole('navigation', { name: '主导航' })
    await expect(nav.getByRole('link')).toHaveText([
      '探索',
      '采集',
      '关系',
      '设置',
    ])
    await expect(page.locator('.account-meta')).toHaveText(/^用户 · /)
    await page.getByRole('button', { name: '账号菜单' }).click()
    await expect(page.getByRole('menuitem')).toHaveText([
      '修改昵称',
      '退出登录',
    ])
    await page.keyboard.press('Escape')
    await page.goto('/settings')
    await expect(
      page.getByRole('navigation', { name: '设置的分区' }).getByRole('link'),
    ).toHaveText([/^界面/, /^账号/, /^登录方式/, /^API令牌/, /^关于/])
    // Their own folders, with what they save.
    await page.goto(`/folder/${folders[0]!.id}`)
    await expect(page.locator('h1')).toHaveText('风景摄影')
    expect(refused).toEqual([])
  })

  test('filters by what they brought in: by:me, and not', async ({ page }) => {
    const { asked } = await signedIn(page)
    await page.goto('/')
    const card = page.getByRole('region', { name: '筛选' })
    await card.getByText('更多条件').click()
    const added = card.getByRole('radiogroup', { name: '添加者' })
    await added.getByText('我', { exact: true }).click()
    await expect(page).toHaveURL(/q=by(?:%3A|:)me/)
    await expect
      .poll(() => asked.some((call) => /q=by(?:%3A|:)me/.test(call)))
      .toBe(true)
    await added.getByText('别人', { exact: true }).click()
    await expect(page).toHaveURL(/q=-by(?:%3A|:)me/)
  })

  test('sees their records and watches, without the site-wide switch, and their limit', async ({
    page,
  }) => {
    const { refused, asked } = await signedIn(page)
    await page.goto('/captures')
    await expect(page.locator('.record .title')).toHaveText([
      'x.com/a/status/1',
    ])
    await expect(
      page.getByRole('radiogroup', { name: '采集记录的范围' }),
    ).toHaveCount(0)
    await page.goto('/captures/watches')
    await expect(page.locator('.used')).toHaveText('已用 3 / 20')
    await expect(
      page.getByRole('radiogroup', { name: '定期更新的范围' }),
    ).toHaveCount(0)
    expect(asked.filter((call) => call.includes('scope=all'))).toEqual([])
    expect(refused).toEqual([])
  })

  test('adds accounts of their own, uses the shared choice, removes only theirs', async ({
    page,
  }) => {
    await signedIn(page)
    await page.goto('/captures')
    await page.getByRole('link', { name: '采集账号' }).click()
    const dialog = page.getByRole('dialog', { name: '采集账号' })
    // The shared account everyone uses, theirs to go back to; another
    // shared one is the admin's to choose.
    await expect(
      dialog.getByRole('button', { name: /@midden_shared/ }),
    ).toBeEnabled()
    await expect(
      dialog.getByRole('button', { name: /@midden_spare/ }),
    ).toBeDisabled()
    await expect(dialog.getByText('共享账号，由管理员选择')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^删除/ })).toHaveText([
      '删除',
    ])
    await expect(
      dialog.getByRole('button', { name: '删除 @xiaoming · 我的号' }),
    ).toBeVisible()
    await dialog.getByRole('button', { name: '添加账号' }).click()
    const add = page.getByRole('dialog', { name: /添加/ })
    await expect(add.getByRole('switch', { name: '仅自己使用' })).toHaveCount(0)
    await expect(
      add.getByText('只用于你自己的采集。用它采集到的内容，所有用户都能看到。'),
    ).toBeVisible()
  })

  test('sees who captured each version: 「我」, another by nickname, the system', async ({
    page,
  }) => {
    await signedIn(page)
    await page.goto(`/collection/${PROFILE_ID}/history`)
    const by = page.locator('.timeline .by')
    await expect(by).toHaveText('由我采集')
    const slider = page.getByRole('slider').first()
    await slider.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(by).toHaveText('由小红采集')
    await page.keyboard.press('ArrowLeft')
    await expect(by).toHaveText('由系统采集')
  })

  test('sets their own nickname, from the rail and from Settings', async ({
    page,
  }) => {
    const { refused, nicknames } = await signedIn(page)
    await page.goto('/')
    await expect(page.locator('.account-name')).toHaveText('小明')
    await page.getByRole('button', { name: '账号菜单' }).click()
    await page.getByRole('menuitem', { name: '修改昵称' }).click()
    const sheet = page.getByRole('dialog', { name: '昵称' })
    await expect(sheet.getByRole('textbox')).toHaveValue('小明')
    await sheet.getByRole('textbox').fill('明明')
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(sheet).toBeHidden()
    await expect(
      page.getByRole('status').filter({ hasText: '已保存昵称' }),
    ).toBeVisible()
    await expect(page.locator('.account-name')).toHaveText('明明')
    // Settings -> Account shows it, and changes it too.
    await page.getByRole('link', { name: '设置' }).first().click()
    await page
      .getByRole('navigation', { name: '设置的分区' })
      .getByRole('link', { name: /^账号/ })
      .click()
    const row = page.getByRole('button', { name: /^昵称/ })
    await expect(row).toContainText('明明')
    await row.click()
    await sheet.getByRole('textbox').fill('小明明')
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(row).toContainText('小明明')
    expect(nicknames).toEqual(['明明', '小明明'])
    expect(refused).toEqual([])
  })

  test('makes read-only tokens only', async ({ page }) => {
    await signedIn(page)
    await page.goto('/settings/tokens')
    await page.getByRole('button', { name: '创建令牌' }).click()
    const dialog = page.getByRole('dialog', { name: '创建令牌' })
    await expect(dialog.getByText('只读，只能用于Agent API')).toBeVisible()
    await expect(dialog.getByRole('radio')).toHaveCount(0)
  })
})

test('a user on a phone has the bar with Captures, and pages without the admin’s controls', async ({
  page,
}) => {
  const { refused } = await signedIn(page)
  for (const path of ['/', `/collection/${PROFILE_ID}`, '/settings']) {
    await page.goto(path)
    await expect(page.locator('main h1').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    const names = await controls(page)
    expect(
      names.filter((name) => ADMIN_CONTROLS.test(name)),
      path,
    ).toEqual([])
  }
  await expect(
    page.getByRole('navigation', { name: '主导航' }).getByRole('link'),
  ).toHaveText(['探索', '采集', '关系', '设置'])
  expect(refused).toEqual([])
})

test.describe('the admin’s site-wide views', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('switch the captures page and the watches to everyone’s, naming whose', async ({
    page,
  }) => {
    const { asked } = await signedIn(page, ADMIN)
    await page.goto('/captures')
    await expect(page.locator('.record .by')).toHaveCount(0)
    await page
      .getByRole('radiogroup', { name: '采集记录的范围' })
      .getByText('全站')
      .click()
    await expect(page.locator('.record .by')).toHaveText([
      '我',
      '小红',
      '已删除的用户',
    ])
    expect(asked).toContain('GET /captures?scope=all')
    await page.goto('/captures/watches')
    await expect(page.locator('.used')).toHaveCount(0)
    await page
      .getByRole('radiogroup', { name: '定期更新的范围' })
      .getByText('全站')
      .click()
    const row = page.locator('.watch')
    await expect(row.locator('.owner')).toHaveText('小红')
    // Another's folder is unnamed and not opened.
    await expect(row.locator('.name')).toHaveText('收藏夹')
    await expect(row.getByRole('link', { name: '收藏夹' })).toHaveCount(0)
    await expect(row.getByRole('button', { name: /^编辑/ })).toBeVisible()
    await expect(row.getByRole('button', { name: /^删除/ })).toBeVisible()
  })
})

test.describe('the admin', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('invites, shows and regenerates links, notes, revokes and deletes on Users', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await mockDesktop(page)
    const sent: string[] = []
    const now = Date.now()
    let users = [
      {
        id: 'a1',
        name: '管理员',
        note: null as string | null,
        role: 'admin',
        created_at: '2026-01-01T00:00:00Z',
        revoked_at: null as string | null,
        passkeys: 1,
        sessions: 1,
        tokens: 1,
      },
      {
        id: 'v1',
        name: '小明',
        note: '同事' as string | null,
        role: 'user',
        created_at: '2026-11-20T00:00:00Z',
        revoked_at: null as string | null,
        passkeys: 2,
        sessions: 3,
        tokens: 1,
      },
    ]
    let invites: { url: string }[] = []
    let made = 0
    await page.route('**/v1/**', (r) => {
      const request = r.request()
      const path = new URL(request.url()).pathname.replace(/^\/v1/, '')
      const method = request.method()
      if (method !== 'GET') sent.push(`${method} ${path}`)
      if (path === '/session') return r.fulfill({ json: ADMIN })
      if (path === '/users') return r.fulfill({ json: users })
      if (path === '/invites' && method === 'GET')
        return r.fulfill({ json: invites })
      if (path === '/invites' || path === '/invites/i1/regenerate') {
        const url = `https://midden.test/invite#token-${++made}`
        const invite = {
          id: 'i1',
          label: path === '/invites' ? request.postDataJSON().label : '小红',
          created_at: new Date(now).toISOString(),
          expires_at: new Date(now + 7 * 86_400_000).toISOString(),
        }
        invites = [{ ...invite, url }]
        return r.fulfill({ json: { invite, url } })
      }
      if (path === '/invites/i1') {
        invites = []
        return r.fulfill({ status: 204 })
      }
      if (path === '/users/v1' && method === 'PATCH') {
        users = users.map((u) =>
          u.id === 'v1' ? { ...u, note: request.postDataJSON().note } : u,
        )
        return r.fulfill({ json: users[1] })
      }
      if (path === '/users/v1/revoke') {
        users = users.map((u) =>
          u.id === 'v1'
            ? {
                ...u,
                revoked_at: '2026-11-28T00:00:00Z',
                passkeys: 0,
                sessions: 0,
                tokens: 0,
              }
            : u,
        )
        return r.fulfill({ json: users[1] })
      }
      if (path === '/users/v1') {
        users = users.filter((u) => u.id !== 'v1')
        return r.fulfill({ status: 204 })
      }
      return r.fallback()
    })
    // From the account's menu.
    await page.goto('/settings/admin')
    await expect(
      page.getByRole('link', { name: /^用户\s*邀请、撤销与备注/ }),
    ).toBeVisible()
    await page.getByRole('button', { name: '账号菜单' }).click()
    await expect(page.getByRole('menuitem')).toHaveText([
      '修改昵称',
      '管理员面板',
      '用户',
      '退出登录',
    ])
    await page.getByRole('menuitem', { name: '用户' }).click()
    await expect(page).toHaveURL(/\/settings\/admin\/users$/)
    const pane = page.getByRole('region', { name: '用户' })
    await expect(pane.locator('.user')).toHaveCount(2)
    await expect(pane.locator('.user').first()).toContainText('管理员')
    // The admin's archive stats have today's captures and updates.
    await page.goto('/')
    await expect(
      page.getByRole('region', { name: '全站统计' }).locator('dt'),
    ).toContainText(['今天采集', '今天更新'])
    await page.goto('/settings/admin/users')
    // The admin's own row is no button: nothing to do to them.
    await expect(pane.locator('button.user')).toHaveCount(1)
    await expect(pane.locator('button.user')).toContainText(
      '2个通行密钥、3个登录、1个令牌',
    )
    // Their nickname, the admin's note beside it.
    await expect(pane.locator('button.user .note')).toHaveText('同事')
    await expect(pane.locator('button.user')).toContainText('小明同事')

    // An invite: its label, then the link.
    await pane.getByRole('button', { name: '邀请' }).click()
    const form = page.getByRole('dialog', { name: '邀请' })
    await form.getByRole('textbox').fill('小红')
    await form.getByRole('button', { name: '生成链接' }).click()
    const link = page.getByRole('dialog', { name: '邀请小红' })
    await expect(link.getByRole('textbox')).toHaveValue(
      'https://midden.test/invite#token-1',
    )
    await expect(link).toContainText('7天内有效，只能用一次。')
    await expect(link).not.toContainText('只显示')
    await link.getByRole('button', { name: '复制链接' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: '已复制链接' }),
    ).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('https://midden.test/invite#token-1')
    await link.getByRole('button', { name: '关闭' }).click()
    await expect(link).toBeHidden()
    const invite = pane.locator('.invite')
    await expect(invite).toContainText('小红')
    await expect(invite).toContainText(/剩(6天23小时|7天)/)
    // Shown again, whenever asked.
    await invite.getByRole('button', { name: /^小红/ }).click()
    await expect(link.getByRole('textbox')).toHaveValue(
      'https://midden.test/invite#token-1',
    )
    // Made again, once confirmed: a new link.
    await link.getByRole('button', { name: '重新生成' }).click()
    const again = page.getByRole('dialog', { name: '重新生成链接？' })
    await expect(again).toContainText('原链接立即失效。')
    await again.getByRole('button', { name: '重新生成' }).click()
    await expect(link.getByRole('textbox')).toHaveValue(
      'https://midden.test/invite#token-2',
    )
    await link.getByRole('button', { name: '复制链接' }).click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('https://midden.test/invite#token-2')
    await link.getByRole('button', { name: '关闭' }).click()
    await invite.getByRole('button', { name: /^小红/ }).click()
    await expect(link.getByRole('textbox')).toHaveValue(
      'https://midden.test/invite#token-2',
    )
    await link.getByRole('button', { name: '关闭' }).click()
    await invite.getByRole('button', { name: '撤销邀请小红' }).click()
    const revokeInvite = page.getByRole('dialog', { name: '撤销邀请小红？' })
    await revokeInvite.getByRole('button', { name: '撤销邀请' }).click()
    await expect(invite).toHaveCount(0)

    // Note: the admin's note; the nickname stays theirs.
    await pane.locator('button.user').click()
    await expect(page.getByRole('menuitem', { name: '改名' })).toHaveCount(0)
    await page.getByRole('menuitem', { name: '备注' }).click()
    const note = page.getByRole('dialog', { name: '备注' })
    await expect(note.getByRole('textbox')).toHaveValue('同事')
    await note.getByRole('textbox').fill('大学同学')
    await note.getByRole('button', { name: '保存' }).click()
    await expect(pane.locator('button.user .note')).toHaveText('大学同学')
    await expect(pane.locator('button.user')).toContainText('小明')

    // Revoke, saying what it takes.
    await pane.locator('button.user').click()
    await page.getByRole('menuitem', { name: '撤销' }).click()
    const revoke = page.getByRole('dialog', { name: '撤销小明？' })
    await expect(revoke).toContainText('将删除2个通行密钥、3个登录、1个令牌。')
    await revoke.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(pane.locator('button.user')).toContainText('已撤销')
    await expect(pane.locator('.user.revoked')).toHaveCount(1)

    // Delete a revoked user.
    await pane.locator('button.user').click()
    await expect(page.getByRole('menuitem', { name: '撤销' })).toHaveCount(0)
    await page.getByRole('menuitem', { name: '删除' }).click()
    const remove = page.getByRole('dialog', { name: '删除小明？' })
    await expect(remove).toContainText('将删除这个用户和')
    await remove.getByRole('button', { name: '删除', exact: true }).click()
    await expect(pane.locator('.user')).toHaveCount(1)
    expect(sent).toEqual([
      'POST /invites',
      'POST /invites/i1/regenerate',
      'DELETE /invites/i1',
      'PATCH /users/v1',
      'POST /users/v1/revoke',
      'DELETE /users/v1',
    ])
  })

  test('without a clipboard, the link is selected to copy by hand', async ({
    page,
  }) => {
    // As on plain http and in some web views.
    await page.addInitScript(() => {
      delete (Navigator.prototype as { clipboard?: unknown }).clipboard
    })
    await mockDesktop(page)
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname.replace(/^\/v1/, '')
      if (path === '/session') return r.fulfill({ json: ADMIN })
      if (path === '/users') return r.fulfill({ json: [] })
      if (path === '/invites')
        return r.fulfill({
          json: [
            {
              id: 'i1',
              label: '小红',
              created_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 86_400_000).toISOString(),
              url: 'https://midden.test/invite#kept',
            },
          ],
        })
      return r.fallback()
    })
    await page.goto('/settings/admin/users')
    await page.locator('.invite').getByRole('button', { name: /^小红/ }).click()
    const link = page.getByRole('dialog', { name: '邀请小红' })
    await link.getByRole('button', { name: '复制链接' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: '请手动复制链接' }),
    ).toBeVisible()
    const field = link.getByRole('textbox')
    await expect
      .poll(() =>
        field.evaluate((input: HTMLInputElement) => [
          input.selectionStart,
          input.selectionEnd,
        ]),
      )
      .toEqual([0, 'https://midden.test/invite#kept'.length])
  })
})

// A passkey's RP ID must be a domain name: these run on localhost.
const APP = `http://localhost:${process.env.E2E_PORT}/`
const TOKEN = 'I'.repeat(43)

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  // WebAuthn answers only a focused page; in a shared browser (E2E_CDP),
  // other tests' tabs take the focus.
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
}

test('an invite registers a user, who lands signed in', async ({ page }) => {
  await virtualAuthenticator(page)
  let session = false
  const checked: object[] = []
  const options: object[] = []
  const joined: Record<string, unknown>[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session')
      return session
        ? r.fulfill({ json: USER })
        : r.fulfill({ status: 401, json: { error: '需要登录' } })
    if (path === '/v1/auth/invite/check') {
      checked.push(request.postDataJSON())
      return r.fulfill({ json: { joined: false } })
    }
    if (path === '/v1/auth/invite/options') {
      const body = request.postDataJSON()
      options.push(body)
      return r.fulfill({
        json: {
          rp: { name: 'Midden', id: 'localhost' },
          user: {
            id: Buffer.from('user-handle').toString('base64url'),
            name: body.name,
            displayName: body.name,
          },
          challenge: Buffer.from(
            `challenge-${options.length}-xxxxxxxxxx`,
          ).toString('base64url'),
          pubKeyCredParams: [
            { alg: -7, type: 'public-key' },
            { alg: -257, type: 'public-key' },
          ],
          timeout: 60_000,
          attestation: 'none',
          excludeCredentials: [],
          authenticatorSelection: {
            residentKey: 'required',
            requireResidentKey: true,
            userVerification: 'required',
          },
        },
      })
    }
    if (path === '/v1/auth/invite') {
      joined.push(request.postDataJSON())
      session = true
      return r.fulfill({ json: { user: USER.user } })
    }
    if (path === '/v1/collections') return r.fulfill({ json: { items: [] } })
    if (path === '/v1/folders') return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })

  await page.goto(`${APP}invite#${TOKEN}`)
  await expect(page.locator('h1')).toHaveText('加入Midden')
  await expect(page.getByRole('link', { name: '首页' })).toBeVisible()
  // Their own nickname, from nothing: the invite's label is the admin's.
  await expect(page.getByLabel('昵称')).toHaveValue('')
  await expect(
    page.getByRole('button', { name: '创建通行密钥' }),
  ).toBeDisabled()
  await expect(page.getByLabel('通行密钥名称')).toHaveValue(/localhost/)
  await page.getByLabel('昵称').fill('小红红')
  await page.getByRole('button', { name: '创建通行密钥' }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(page).toHaveURL(APP)
  expect(checked).toEqual([{ token: TOKEN }])
  expect(options).toEqual([{ token: TOKEN, name: '小红红' }])
  expect(joined).toEqual([
    {
      token: TOKEN,
      name: '小红红',
      passkey_name: expect.stringContaining('localhost'),
      response: expect.objectContaining({ id: expect.any(String) }),
    },
  ])
  // Signed in as the user: Captures is theirs too.
  await expect(page.getByRole('link', { name: '采集' }).first()).toBeVisible()
})

test("an invite no longer good says the server's reason", async ({ page }) => {
  await page.route('**/v1/**', (r) =>
    new URL(r.request().url()).pathname === '/v1/auth/invite/check'
      ? r.fulfill({ status: 403, json: { error: '邀请链接已失效' } })
      : r.fulfill({ status: 401, json: { error: '需要登录' } }),
  )
  await page.goto(`${APP}invite#${TOKEN}`)
  await expect(page.getByRole('alert')).toHaveText('邀请链接已失效')
  await expect(page.getByRole('button', { name: '创建通行密钥' })).toHaveCount(
    0,
  )
  await page.screenshot({ path: 'test-results/invite-gone.png' })
  // Home is there all the same: here to the login page, nobody being
  // signed in.
  await page.getByRole('link', { name: '首页' }).click()
  await expect(page).toHaveURL(APP)
  await expect(
    page.getByRole('button', { name: '使用通行密钥登录' }),
  ).toBeVisible()
})

test('a used invite opened again by the user it made goes home', async ({
  page,
}) => {
  const checked: object[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: USER })
    if (path === '/v1/auth/invite/check') {
      checked.push(request.postDataJSON())
      return r.fulfill({ json: { joined: true } })
    }
    if (path === '/v1/collections') return r.fulfill({ json: { items: [] } })
    if (path === '/v1/folders') return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })
  await page.goto(`${APP}invite#${TOKEN}`)
  await expect(page).toHaveURL(APP)
  await expect(page.locator('h1')).toHaveText('收藏库')
  expect(checked).toEqual([{ token: TOKEN }])
})
