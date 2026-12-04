import { mockDesktop, POST_ID } from './desktop-mock'
import { INIT_DATA, miniApp, telegramState } from './mini-app'
import { expect, test, type Page } from './test'

// Telegram on the web: a viewer binds their Telegram account in Settings -> Login Methods,
// the admin's invites have a Telegram link too, and the Mini App opens what
// a link's start parameter names (`t.me/<bot>?startapp=<param>`).

const VIEWER = {
  user: { id: 'v1', name: '小明', role: 'user' },
  can: {
    capture: false,
    organize: false,
    tidy: false,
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
const TOKEN = 'B'.repeat(43)
const BIND_LINK = `https://t.me/MiddenBot?startapp=b_${TOKEN}`
const INVITE_LINK = `https://t.me/MiddenBot?startapp=i_${TOKEN}`

test.describe('Settings -> Login Methods -> Telegram', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('a viewer binds their account with a link, and unbinds it', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await mockDesktop(page)
    const sent: string[] = []
    let state = {
      bot: 'MiddenBot',
      owner: false,
      binding: null as null | Record<string, unknown>,
      pending: null as null | Record<string, unknown>,
    }
    /** How many passkeys they have beside it. */
    const passkeys = 1
    const methods = () => ({
      passkeys: Array.from({ length: passkeys }, (_, i) => ({
        id: `p${i}`,
        name: 'Mac Safari',
        rp_id: 'midden.test',
        created_at: '2026-11-01T08:00:00.000Z',
      })),
      telegram: state,
      can: {
        remove_passkey: passkeys > 1 || !!state.binding,
        unbind_telegram: !!state.binding && passkeys > 0,
      },
    })
    await page.route('**/v1/**', (r) => {
      const request = r.request()
      const path = new URL(request.url()).pathname.replace(/^\/v1/, '')
      if (path === '/session') return r.fulfill({ json: VIEWER })
      const method = request.method()
      if (path === '/login-methods/telegram' && method === 'POST') {
        sent.push(`${method} ${path}`)
        const pending = {
          url: BIND_LINK,
          expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        }
        state = { ...state, pending }
        return r.fulfill({ json: pending })
      }
      if (path === '/login-methods/telegram' && method === 'DELETE') {
        sent.push(`${method} ${path}`)
        state = { ...state, binding: null }
        return r.fulfill({ status: 204 })
      }
      if (path === '/login-methods') return r.fulfill({ json: methods() })
      return r.fallback()
    })
    await page.goto('/settings/login')
    const pane = page.getByRole('region', { name: '登录方式' })
    await expect(pane.getByRole('heading', { name: 'Telegram' })).toBeVisible()
    // The passkey is all they have yet: it stays, and the page says so.
    await expect(pane).toContainText('唯一的登录方式，不能删除。')
    await expect(pane.getByRole('button', { name: /^删除/ })).toHaveCount(0)
    await pane.getByRole('button', { name: '绑定Telegram' }).click()
    const sheet = page.getByRole('dialog', { name: '绑定Telegram' })
    await expect(sheet.getByRole('textbox')).toHaveValue(BIND_LINK)
    await expect(sheet).toContainText(/剩(9|10)分钟，只能用一次。/)
    await expect(
      sheet.getByRole('link', { name: '在Telegram中打开' }),
    ).toHaveAttribute('href', BIND_LINK)
    await sheet.getByRole('button', { name: '复制链接' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: '已复制链接' }),
    ).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(BIND_LINK)
    expect(sent).toEqual(['POST /login-methods/telegram'])
    // Opened in Telegram: Settings sees it by itself.
    state = {
      bot: 'MiddenBot',
      owner: false,
      binding: {
        name: 'Ann Lee',
        username: 'ann',
        created_at: new Date().toISOString(),
      },
      pending: null,
    }
    await expect(sheet).toBeHidden({ timeout: 8000 })
    await expect(
      page.getByRole('status').filter({ hasText: '已绑定Telegram' }),
    ).toBeVisible()
    await expect(pane).toContainText('@ann')
    await expect(pane).toContainText('Ann Lee')
    // Two methods now: either may go.
    await expect(pane).not.toContainText('唯一的登录方式')
    await expect(
      pane.getByRole('button', { name: '删除 Mac Safari' }),
    ).toBeVisible()
    await page.screenshot({ path: 'test-results/login-methods.png' })
    await pane.getByRole('button', { name: '解绑' }).click()
    const confirm = page.getByRole('dialog', { name: '解绑Telegram？' })
    await expect(confirm).toContainText(
      '@ann将不能再登录这个Midden，用它登录的其他设备会退出。',
    )
    await confirm.getByRole('button', { name: '解绑' }).click()
    await expect(
      pane.getByRole('button', { name: '绑定Telegram' }),
    ).toBeVisible()
    expect(sent).toEqual([
      'POST /login-methods/telegram',
      'DELETE /login-methods/telegram',
    ])
  })

  test('Telegram alone is the last method: no unbind, and why', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname.replace(/^\/v1/, '')
      if (path === '/session') return r.fulfill({ json: VIEWER })
      if (path === '/login-methods')
        return r.fulfill({
          json: {
            passkeys: [],
            telegram: {
              bot: 'MiddenBot',
              owner: false,
              binding: {
                name: 'Ann Lee',
                username: 'ann',
                created_at: '2026-11-20T08:00:00.000Z',
              },
              pending: null,
            },
            can: { remove_passkey: true, unbind_telegram: false },
          },
        })
      return r.fallback()
    })
    await page.goto('/settings/login')
    const pane = page.getByRole('region', { name: '登录方式' })
    await expect(pane).toContainText('@ann')
    await expect(pane).toContainText('绑定于')
    await expect(pane).toContainText('唯一的登录方式，不能解绑。')
    await expect(pane.getByRole('button', { name: '解绑' })).toHaveCount(0)
    await expect(pane).toContainText('没有通行密钥')
  })

  test('the admin’s account is the server’s: shown, with nothing to bind or unbind', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname.replace(/^\/v1/, '')
      if (path === '/session') return r.fulfill({ json: ADMIN })
      if (path === '/login-methods')
        return r.fulfill({
          json: {
            passkeys: [],
            telegram: {
              bot: 'MiddenBot',
              owner: true,
              binding: null,
              pending: null,
            },
            can: { remove_passkey: true, unbind_telegram: false },
          },
        })
      return r.fallback()
    })
    await page.goto('/settings/login')
    const pane = page.getByRole('region', { name: '登录方式' })
    await expect(pane).toContainText('管理员账号')
    await expect(pane).toContainText(
      '由服务器的OWNER_TELEGRAM_ID指定，不能解绑。',
    )
    await expect(pane.getByRole('button', { name: '解绑' })).toHaveCount(0)
    await expect(
      pane.getByRole('button', { name: '绑定Telegram' }),
    ).toHaveCount(0)
    // Telegram is no part of Account any more.
    await page.goto('/settings/account')
    const account = page.getByRole('region', { name: '账号' })
    await expect(account.getByRole('button', { name: /^昵称/ })).toBeVisible()
    await expect(account.getByText('Telegram')).toHaveCount(0)
  })
})

test('the admin’s invite has a Telegram link beside the web one', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockDesktop(page)
  const invite = {
    id: 'i1',
    label: '小红',
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    url: `https://midden.test/invite#${TOKEN}`,
    mini_app_url: INVITE_LINK,
  }
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname.replace(/^\/v1/, '')
    if (path === '/session') return r.fulfill({ json: ADMIN })
    if (path === '/users')
      return r.fulfill({
        json: [
          {
            id: 'a1',
            name: '管理员',
            note: null,
            role: 'admin',
            created_at: '2026-01-01T00:00:00Z',
            revoked_at: null,
            passkeys: 1,
            sessions: 1,
            tokens: 0,
          },
        ],
      })
    if (path === '/invites') return r.fulfill({ json: [invite] })
    return r.fallback()
  })
  await page.goto('/settings/admin/users')
  await page
    .getByRole('region', { name: '用户' })
    .getByRole('button', { name: /^小红/ })
    .click()
  const sheet = page.getByRole('dialog', { name: '邀请小红' })
  await expect(sheet.getByLabel('网页')).toHaveValue(invite.url)
  await expect(sheet.getByLabel('Telegram')).toHaveValue(INVITE_LINK)
  await sheet.getByRole('button', { name: '复制Telegram链接' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '已复制链接' }),
  ).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(INVITE_LINK)
})

test.describe('a Mini App link', () => {
  test('to a collection opens it, once', async ({ page }) => {
    await miniApp(page, { startParam: `c_${POST_ID}` })
    await mockDesktop(page)
    await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
    await page.goto('/')
    await expect(page).toHaveURL(new RegExp(`/collection/${POST_ID}$`))
    // The launch data stays for the visit: a reload stays where one went.
    await page.evaluate(() => history.replaceState(null, '', '/settings'))
    await page.reload()
    await expect(page).toHaveURL(/\/settings$/)
  })

  test('to a capture record opens it', async ({ page }) => {
    const record = '01a20000-0000-7000-8000-000000000009'
    await miniApp(page, { startParam: `r_${record}` })
    await mockDesktop(page)
    await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
    await page.goto('/')
    await expect(page).toHaveURL(new RegExp(`/captures/${record}$`))
  })

  test('to an invite joins with a nickname alone, bound and signed in', async ({
    page,
  }) => {
    await miniApp(page, { startParam: `i_${TOKEN}` })
    await mockDesktop(page)
    let session = false
    const joined: unknown[] = []
    await page.route('**/v1/**', (r) => {
      const request = r.request()
      const path = new URL(request.url()).pathname
      if (path === '/v1/session')
        return session
          ? r.fulfill({ json: VIEWER })
          : r.fulfill({ status: 401, json: { error: '需要登录' } })
      if (path === '/v1/auth/invite/check')
        return r.fulfill({ json: { joined: false } })
      if (path === '/v1/auth/invite/telegram') {
        joined.push(request.postDataJSON())
        session = true
        return r.fulfill({ json: { user: VIEWER.user } })
      }
      return r.fallback()
    })
    await page.goto('/')
    await expect(page.locator('h1')).toHaveText('加入Midden')
    // Telegram's first name to start from; no passkey to make.
    await expect(page.getByLabel('昵称')).toHaveValue('Ann')
    await expect(page.getByLabel('通行密钥名称')).toHaveCount(0)
    await page.getByLabel('昵称').fill('安')
    await page.getByRole('button', { name: '加入' }).click()
    await expect(page.locator('h1')).toHaveText('收藏库')
    await expect(page).toHaveURL(/\/$/)
    expect(joined).toEqual([{ token: TOKEN, name: '安', init_data: INIT_DATA }])
  })

  test('to an invite they used already signs them in and goes home', async ({
    page,
  }) => {
    await miniApp(page, { startParam: `i_${TOKEN}` })
    await mockDesktop(page)
    // The web view kept no cookie: the launch data says who asks, then
    // signs them in.
    let session = false
    const checked: unknown[] = []
    await page.route('**/v1/**', (r) => {
      const request = r.request()
      const path = new URL(request.url()).pathname
      if (path === '/v1/session')
        return session
          ? r.fulfill({ json: VIEWER })
          : r.fulfill({ status: 401, json: { error: '需要登录' } })
      if (path === '/v1/auth/invite/check') {
        checked.push(request.postDataJSON())
        return r.fulfill({ json: { joined: true } })
      }
      if (path === '/v1/auth/telegram') {
        session = true
        return r.fulfill({ json: {} })
      }
      return r.fallback()
    })
    await page.goto('/')
    await expect(page.locator('h1')).toHaveText('收藏库')
    await expect(page).toHaveURL(/\/$/)
    expect(checked).toEqual([{ token: TOKEN, init_data: INIT_DATA }])
  })

  test('to a bind link binds the account, then signs in', async ({ page }) => {
    await miniApp(page, { startParam: `b_${TOKEN}` })
    await mockDesktop(page)
    let session = false
    const bound: unknown[] = []
    await page.route('**/v1/**', (r) => {
      const request = r.request()
      const path = new URL(request.url()).pathname
      if (path === '/v1/session')
        return session
          ? r.fulfill({ json: VIEWER })
          : r.fulfill({ status: 401, json: { error: '需要登录' } })
      if (path === '/v1/auth/telegram/bind') {
        bound.push(request.postDataJSON())
        session = true
        return r.fulfill({ json: {} })
      }
      return r.fallback()
    })
    await page.goto('/')
    await expect(
      page.getByRole('status').filter({ hasText: '已绑定Telegram' }),
    ).toBeVisible()
    await expect(page.locator('h1')).toHaveText('收藏库')
    expect(bound).toEqual([{ token: TOKEN, init_data: INIT_DATA }])
  })

  test('to a bind link no longer good says why', async ({ page }) => {
    await miniApp(page, { startParam: `b_${TOKEN}` })
    await mockDesktop(page)
    await page.route('**/v1/auth/telegram/bind', (r) =>
      r.fulfill({ status: 403, json: { error: '绑定链接已失效' } }),
    )
    await page.goto('/')
    await expect(page.getByRole('alert')).toHaveText('绑定链接已失效')
  })
})

test.describe('a post’s links', () => {
  const SLUG = 'my-picks'
  const OWN = [
    { id: 's1', target: 'collection', target_id: POST_ID, slug: SLUG },
  ]
  const DEEP = `https://t.me/MiddenBot?startapp=c_${POST_ID}`
  async function open(page: Page, shares: unknown[] = []) {
    await mockDesktop(page)
    await page.route('**/v1/session', (r) => r.fulfill({ json: ADMIN }))
    await page.route('**/v1/auth/telegram', (r) =>
      r.fulfill({
        json: r.request().method() === 'GET' ? { bot: 'MiddenBot' } : {},
      }),
    )
    await page.route('**/v1/shares?*', (r) => r.fulfill({ json: shares }))
    await page.goto(`/collection/${POST_ID}`)
    await page.getByRole('button', { name: '更多操作' }).first().click()
  }
  const entry = (page: Page, name: string) =>
    page
      .getByRole('menuitem', { name, exact: true })
      .or(page.getByRole('dialog').getByRole('button', { name, exact: true }))
  const shared = async (page: Page) => {
    await expect
      .poll(async () => (await telegramState(page)).telegramLinks.length)
      .toBe(1)
    const link = new URL(
      (await telegramState(page)).telegramLinks[0]!,
      'https://t.me',
    )
    expect(link.pathname).toBe('/share/url')
    return Object.fromEntries(link.searchParams)
  }
  const clipboard = (page: Page) =>
    page.evaluate(() => navigator.clipboard.readText())
  test.beforeEach(({ context }) =>
    context.grantPermissions(['clipboard-read', 'clipboard-write']),
  )

  test('sends the Mini App link alone, and copies it too', async ({ page }) => {
    await miniApp(page)
    await open(page)
    await expect(entry(page, '分享公开链接到Telegram')).toHaveCount(0)
    // From a row, right goes to its send button and down to the next row.
    const item = (name: string) => entry(page, name)
    await item('复制本站链接').focus()
    await page.keyboard.press('ArrowRight')
    await expect(item('分享本站链接到Telegram')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(item('复制本站链接')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    const link = await shared(page)
    expect(link.url).toBe(DEEP)
    // No text goes with it: the link's own preview says what it is.
    expect(link.text ?? '').toBe('')
    await page.getByRole('button', { name: '更多操作' }).first().click()
    await entry(page, '复制本站链接').click()
    await expect(
      page.getByRole('status').filter({ hasText: '已复制本站链接' }),
    ).toBeVisible()
    expect(await clipboard(page)).toBe(DEEP)
  })

  test('sends the public link of a post that has one', async ({ page }) => {
    await miniApp(page)
    await open(page, OWN)
    await entry(page, '分享公开链接到Telegram').click()
    expect((await shared(page)).url).toBe(
      new URL(`/s/${SLUG}`, page.url()).href,
    )
  })

  test('open the original in the device’s browser', async ({ page }) => {
    await miniApp(page)
    await open(page, OWN)
    // On the post's own page its card links to the original: only the
    // public link opens; this site's, the Mini App itself, does not.
    await expect(entry(page, '打开公开页面')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /^打开/ })).toHaveCount(1)
    // A list's row opens its original.
    await page.keyboard.press('Escape')
    await page.goto('/')
    await page
      .locator('.post')
      .first()
      .getByRole('button', { name: '更多操作' })
      .click()
    await entry(page, '打开X原帖').click()
    await expect
      .poll(async () => (await telegramState(page)).opened)
      .toEqual([expect.stringMatching(/^https:\/\/x\.com\//)])
    // The Mini App stays where it was, not navigated.
    await expect(page).toHaveURL(/\/$/)
  })

  test('are copied in a browser, which cannot send them', async ({ page }) => {
    await open(page, OWN)
    await expect(entry(page, '复制本站链接')).toBeVisible()
    await expect(
      page.getByRole('menuitem', { name: /到Telegram/ }),
    ).toHaveCount(0)
    const copy = async (name: string) => {
      await entry(page, `复制${name}`).click()
      await expect(
        page.getByRole('status').filter({ hasText: `已复制${name}` }),
      ).toBeVisible()
      return clipboard(page)
    }
    expect(await copy('本站链接')).toBe(
      new URL(`/collection/${POST_ID}`, page.url()).href,
    )
    await page.getByRole('button', { name: '更多操作' }).first().click()
    expect(await copy('公开链接')).toBe(new URL(`/s/${SLUG}`, page.url()).href)
    await page.getByRole('button', { name: '更多操作' }).first().click()
    expect(await copy('X链接')).toMatch(/^https:\/\/x\.com\//)
  })
})
