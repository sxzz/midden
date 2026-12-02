import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { expect, test, type Page } from './test'

// A passkey's RP ID must be a domain name, so these pages run on localhost
// rather than the configured 127.0.0.1.
// The config exports the port it picked for this worktree.
const HOST = `localhost:${process.env.E2E_PORT}`
const APP = `http://${HOST}/`
const TOKEN = 'T'.repeat(43)
// The login page's link names its origin as the bot reads it
// (server/src/telegram/login-start.ts), worked out here on its own.
const LOGIN_START = `login_${createHash('sha256')
  .update(`http://${HOST}`)
  .digest('base64url')
  .slice(0, 16)}`
const challenge = (n: number) =>
  Buffer.from(`challenge-${n}-${'x'.repeat(20)}`).toString('base64url')

/** Chromium's software authenticator, with a passkey store and a fingerprint. */
async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  )
  return { cdp, authenticatorId }
}

test('a /passkey link adds a passkey, which then signs in', async ({
  page,
}) => {
  const { cdp, authenticatorId } = await virtualAuthenticator(page)
  const scripts: string[] = []
  await page.route('https://telegram.org/**', (r) => {
    scripts.push(r.request().url())
    return r.fulfill({ body: '', contentType: 'text/javascript' })
  })
  let session = false
  let issued = 0
  const registered: {
    token: string
    name: string
    response: { id: string }
  }[] = []
  const logins: {
    response: { id: string; response: { userHandle: string } }
  }[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') {
      if (request.method() === 'DELETE') {
        session = false
        return r.fulfill({ status: 204 })
      }
      return session
        ? r.fulfill({ status: 204 })
        : r.fulfill({ status: 401, json: { error: '需要登录' } })
    }
    if (path === '/v1/auth/telegram' && request.method() === 'GET')
      return r.fulfill({ json: { bot: 'MiddenBot' } })
    if (path === '/v1/auth/passkey/register/options') {
      expect(request.postDataJSON()).toEqual({ token: TOKEN })
      return r.fulfill({
        json: {
          rp: { name: 'Midden', id: 'localhost' },
          user: {
            id: Buffer.from('midden-owner').toString('base64url'),
            name: 'Midden',
            displayName: 'Midden',
          },
          challenge: challenge(++issued),
          pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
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
    if (path === '/v1/auth/passkey/register') {
      registered.push(request.postDataJSON())
      session = true
      return r.fulfill({
        json: {
          id: 'p',
          name: registered[0]!.name,
          rp_id: 'localhost',
          created_at: '2026-11-25T00:00:00.000Z',
        },
      })
    }
    if (path === '/v1/auth/passkey/options')
      return r.fulfill({
        json: {
          rpId: 'localhost',
          challenge: challenge(++issued),
          timeout: 60_000,
          userVerification: 'required',
        },
      })
    if (path === '/v1/auth/passkey') {
      logins.push(request.postDataJSON())
      session = true
      return r.fulfill({ status: 204 })
    }
    if (path === '/v1/collections') return r.fulfill({ json: { items: [] } })
    return r.fulfill({ json: {} })
  })

  await page.goto(`${APP}passkey#${TOKEN}`)
  await expect(page.locator('h1')).toHaveText('添加通行密钥')
  // The link's token is in the address alone: nothing the app keeps for
  // the session (the tabs' pages) has it.
  expect(
    await page.evaluate(() => JSON.stringify({ ...sessionStorage })),
  ).not.toContain(TOKEN)
  // The page starts from a name with this domain in it.
  await expect(page.getByLabel('名称')).toHaveValue(new RegExp(`${HOST}$`))
  await page.getByLabel('名称').fill('测试电脑')
  await page.getByRole('button', { name: '创建通行密钥' }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  expect(registered).toEqual([
    {
      token: TOKEN,
      name: '测试电脑',
      response: expect.objectContaining({ id: expect.any(String) }),
    },
  ])
  const { credentials } = await cdp.send('WebAuthn.getCredentials', {
    authenticatorId,
  })
  expect(credentials).toHaveLength(1)
  expect(credentials[0]).toMatchObject({
    isResidentCredential: true,
    rpId: 'localhost',
  })
  // The link page itself asked telegram.org for nothing.
  expect(scripts.filter((s) => s.includes('telegram-widget'))).toEqual([])

  // Signed out, the same passkey signs in again with no name to type.
  session = false
  await page.goto(APP)
  await expect(
    page.getByRole('button', { name: '使用通行密钥登录' }),
  ).toBeVisible()
  // Telegram signs a browser in too: a link to the server's bot, whose
  // Start asks it for a login link on this page's own domain.
  const telegram = page.getByRole('link', { name: '使用Telegram登录' })
  await expect(telegram).toHaveAttribute(
    'href',
    `https://t.me/MiddenBot?start=${LOGIN_START}`,
  )
  await page.context().route('https://t.me/**', (r) => r.fulfill({ body: '' }))
  const [opened] = await Promise.all([
    page.waitForEvent('popup'),
    telegram.click(),
  ])
  expect(opened.url()).toBe(`https://t.me/MiddenBot?start=${LOGIN_START}`)
  await opened.close()
  await expect(page.getByRole('region', { name: '登录' })).toContainText(
    '在Telegram中点「开始」，再打开Bot回复的链接。',
  )
  await page.screenshot({ path: 'test-results/passkey-login.png' })
  await page.getByRole('button', { name: '使用通行密钥登录' }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  expect(logins).toHaveLength(1)
  expect(logins[0]!.response.id).toBe(registered[0]!.response.id)
  expect(
    Buffer.from(
      logins[0]!.response.response.userHandle,
      'base64url',
    ).toString(),
  ).toBe('midden-owner')
})

test('without a bot the login page has no Telegram option', async ({
  page,
}) => {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  const asked: string[] = []
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/auth/telegram') {
      asked.push(r.request().method())
      return r.fulfill({ json: { bot: null } })
    }
    return r.fulfill({ status: 401, json: { error: '需要登录' } })
  })
  await page.goto(APP)
  await expect(
    page.getByRole('button', { name: '使用通行密钥登录' }),
  ).toBeVisible()
  await expect.poll(() => asked).toEqual(['GET'])
  await expect(page.getByText('Telegram')).toHaveCount(0)
})

test('where the browser has no passkeys the buttons are disabled and say why', async ({
  page,
}) => {
  // As an in-app browser that leaves WebAuthn out.
  await page.addInitScript(() => {
    delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential
  })
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/auth/telegram')
      return r.fulfill({ json: { bot: 'MiddenBot' } })
    return r.fulfill({ status: 401, json: { error: '需要登录' } })
  })
  await page.goto(APP)
  await expect(
    page.getByRole('button', { name: '使用通行密钥登录' }),
  ).toBeDisabled()
  await expect(page.getByText('此浏览器不支持通行密钥。')).toBeVisible()
  // Telegram still signs in.
  await expect(
    page.getByRole('link', { name: '使用Telegram登录' }),
  ).toBeVisible()

  await page.goto(`${APP}passkey#${TOKEN}`)
  await expect(
    page.getByRole('button', { name: '创建通行密钥' }),
  ).toBeDisabled()
  await expect(page.getByText('此浏览器不支持通行密钥。')).toBeVisible()
})

test('a browser that refuses passkeys at once is told to open another', async ({
  page,
}) => {
  // As an app's embedded browser: WebAuthn is there, but refuses before
  // any sheet shows.
  await page.addInitScript(() => {
    navigator.credentials.get = () =>
      Promise.reject(new DOMException('Not allowed', 'NotAllowedError'))
  })
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/auth/telegram') return r.fulfill({ json: { bot: null } })
    if (path === '/v1/auth/passkey/options')
      return r.fulfill({
        json: {
          challenge: challenge(1),
          rpId: 'localhost',
          userVerification: 'required',
          timeout: 60_000,
        },
      })
    return r.fulfill({ status: 401, json: { error: '需要登录' } })
  })
  await page.goto(APP)
  await page.getByRole('button', { name: '使用通行密钥登录' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    '无法使用通行密钥。如果是在应用内置的浏览器中，请在Safari或Chrome中打开。',
  )
})

test('a link that no longer works says so', async ({ page }) => {
  await page.route('**/v1/**', (r) =>
    r.fulfill({
      status: 403,
      json: { error: '链接已失效，请在 Telegram 中重新发送 /passkey' },
    }),
  )
  await page.goto(`${APP}passkey#${TOKEN}`)
  await page.getByRole('button', { name: '创建通行密钥' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    '链接已失效，请在 Telegram 中重新发送 /passkey',
  )
})

test('a /login link signs this browser in once pressed; a dead one says so', async ({
  page,
}) => {
  const scripts: string[] = []
  await page.route('https://telegram.org/**', (r) => {
    scripts.push(r.request().url())
    return r.fulfill({ body: '', contentType: 'text/javascript' })
  })
  let session = false
  let good = true
  const used: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session')
      return session
        ? r.fulfill({ status: 204 })
        : r.fulfill({ status: 401, json: { error: '需要登录' } })
    if (path === '/v1/auth/telegram/link') {
      used.push(request.postDataJSON())
      if (!good)
        return r.fulfill({
          status: 403,
          json: { error: '链接已失效，请在Telegram中重新发送 /login' },
        })
      session = true
      return r.fulfill({ status: 204 })
    }
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    return r.fulfill({ json: { items: [] } })
  })
  good = false
  await page.goto(`${APP}login#${TOKEN}`)
  await expect(page.locator('h1')).toHaveText('登录Midden')
  // Opening the page spends nothing, and asks telegram.org for nothing:
  // its script would read the token from the address and keep it.
  expect(used).toEqual([])
  expect(scripts).toEqual([])
  expect(
    await page.evaluate(() => JSON.stringify({ ...sessionStorage })),
  ).not.toContain(TOKEN)
  await page.screenshot({ path: 'test-results/login-link.png' })
  await page.getByRole('button', { name: '在这个浏览器中登录' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    '链接已失效，请在Telegram中重新发送 /login',
  )
  good = true
  await page.getByRole('button', { name: '在这个浏览器中登录' }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  // The token leaves the address with the page.
  await expect(page).toHaveURL(APP)
  expect(used).toEqual([{ token: TOKEN }, { token: TOKEN }])
})

test('a /login link opened where someone is signed in asks before switching; one with no token goes home', async ({
  page,
}) => {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  let name = '小明'
  const used: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session')
      return r.fulfill({
        json: {
          user: { id: 'u', name, role: 'admin' },
          can: {
            capture: true,
            organize: true,
            share: true,
            delete: true,
            admin: true,
          },
        },
      })
    if (path === '/v1/auth/telegram/link') {
      used.push(request.postDataJSON())
      name = '小红'
      return r.fulfill({ status: 204 })
    }
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    return r.fulfill({ json: { items: [] } })
  })
  // No token in the address: nothing to do here.
  await page.goto(`${APP}login`)
  await expect(page).toHaveURL(APP)
  await expect(page.locator('h1')).toHaveText('收藏库')

  await page.goto(`${APP}login#${TOKEN}`)
  const gate = page.getByRole('region', { name: '登录Midden' })
  await expect(gate).toContainText('已以「小明」登录。')
  await expect(gate).toContainText(
    '这个链接登录的是在Telegram中索取它的账号，可能不是当前账号；切换后，当前的登录会退出。',
  )
  await page.screenshot({ path: 'test-results/login-link-switch.png' })
  // Staying spends nothing.
  await gate.getByRole('button', { name: '留在当前账号' }).click()
  await expect(page).toHaveURL(APP)
  expect(used).toEqual([])

  await page.goto(`${APP}login#${TOKEN}`)
  await gate.getByRole('button', { name: '切换登录' }).click()
  await expect(page).toHaveURL(APP)
  await expect(page.locator('h1')).toHaveText('收藏库')
  expect(used).toEqual([{ token: TOKEN }])
})

test('the settings page lists, adds, renames and deletes passkeys', async ({
  page,
}) => {
  const { cdp, authenticatorId } = await virtualAuthenticator(page)
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  let passkeys = [
    {
      id: 'a',
      name: 'Mac Safari · midden.test',
      rp_id: 'midden.test',
      created_at: '2026-11-01T08:00:00.000Z',
      last_used_at: '2026-11-20T08:00:00.000Z',
    },
  ]
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ status: 204 })
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    if (path === '/v1/login-methods')
      return r.fulfill({
        json: {
          passkeys,
          telegram: { bot: null, owner: false, binding: null, pending: null },
          can: { remove_passkey: passkeys.length > 1, unbind_telegram: false },
        },
      })
    if (path === '/v1/origins')
      return r.fulfill({
        json: [{ origin: 'https://midden.test', passkeys: 0 }],
      })
    if (path === '/v1/login-methods/passkeys/options')
      return r.fulfill({
        json: {
          rp: { name: 'Midden', id: 'localhost' },
          user: {
            id: Buffer.from('midden-owner').toString('base64url'),
            name: 'Midden',
            displayName: 'Midden',
          },
          challenge: challenge(1),
          pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
          attestation: 'none',
          authenticatorSelection: {
            residentKey: 'required',
            userVerification: 'required',
          },
        },
      })
    if (path === '/v1/login-methods/passkeys') {
      const { name } = request.postDataJSON() as { name: string }
      const added = {
        id: 'b',
        name,
        rp_id: 'localhost',
        created_at: '2026-11-25T00:00:00.000Z',
      }
      passkeys = [...passkeys, added]
      return r.fulfill({ json: added })
    }
    const id = path.slice('/v1/login-methods/passkeys/'.length)
    const method = request.method()
    if (method === 'DELETE') {
      passkeys = passkeys.filter((p) => p.id !== id)
      return r.fulfill({ status: 204 })
    }
    if (method === 'PATCH') {
      const { name } = request.postDataJSON() as { name: string }
      passkeys = passkeys.map((p) => (p.id === id ? { ...p, name } : p))
      return r.fulfill({ json: passkeys.find((p) => p.id === id) })
    }
    return r.fulfill({ json: { items: [] } })
  })
  // The old address of the section still opens it.
  await page.goto(`${APP}settings/passkeys`)
  await expect(page).toHaveURL(`${APP}settings/login`)
  // Settings' Login Methods section.
  const section = page.getByRole('region', { name: '登录方式' })
  await expect(section).toContainText('Mac Safari · midden.test')
  await expect(section).toContainText('上次使用')
  // The only login method: it cannot go, and the page says so.
  await expect(section).toContainText('唯一的登录方式，不能删除。')
  await expect(section.getByRole('button', { name: /^删除/ })).toHaveCount(0)

  await section.getByRole('button', { name: '添加通行密钥' }).click()
  await expect(section).toContainText(HOST)
  const { credentials } = await cdp.send('WebAuthn.getCredentials', {
    authenticatorId,
  })
  expect(credentials).toHaveLength(1)

  await page
    .getByRole('button', { name: '重命名 Mac Safari · midden.test' })
    .click()
  await page.locator('dialog[open] input').fill('旧电脑')
  await page.getByRole('button', { name: '保存' }).click()
  await expect(section).toContainText('旧电脑')

  await expect(section).not.toContainText('唯一的登录方式')
  await page.getByRole('button', { name: '删除 旧电脑' }).click()
  await page.getByRole('button', { name: '删除通行密钥' }).click()
  await expect(section).not.toContainText('旧电脑')
  // One left again.
  await expect(section).toContainText('唯一的登录方式，不能删除。')
  await page.screenshot({ path: 'test-results/passkeys.png' })
})

test('the settings page adds a domain and removes it with its passkeys', async ({
  page,
}) => {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  let origins: {
    id?: string
    origin: string
    passkeys: number
    created_at?: string
  }[] = [{ origin: 'https://midden.test', passkeys: 0 }]
  let passkeys = [
    {
      id: 'a',
      name: 'iPhone',
      rp_id: 'archive.example',
      created_at: '2026-11-01T08:00:00.000Z',
    },
  ]
  const added: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ status: 204 })
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    if (path === '/v1/login-methods')
      return r.fulfill({
        json: {
          passkeys,
          telegram: { bot: null, owner: true, binding: null, pending: null },
          can: { remove_passkey: true, unbind_telegram: false },
        },
      })
    const method = request.method()
    if (path === '/v1/origins' && method === 'GET')
      return r.fulfill({ json: origins })
    if (path === '/v1/origins') {
      added.push(request.postDataJSON())
      const origin = {
        id: 'b',
        origin: 'https://archive.example',
        passkeys: 1,
        created_at: '2026-11-25T00:00:00.000Z',
      }
      origins = [...origins, origin]
      return r.fulfill({ json: origin })
    }
    if (path === '/v1/origins/b' && method === 'DELETE') {
      origins = origins.filter((o) => o.id !== 'b')
      passkeys = []
      return r.fulfill({ json: { passkeys: 1 } })
    }
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto(`${APP}settings/admin/origins`)
  const domains = page.getByRole('region', { name: '域名' })
  await expect(domains).toContainText('midden.test')
  await expect(domains).toContainText('Mini App地址')
  await expect(
    domains.getByRole('button', { name: '删除 midden.test' }),
  ).toHaveCount(0)

  await domains.getByRole('button', { name: '添加域名' }).click()
  const sheet = page.getByRole('dialog', { name: '添加域名' })
  await sheet.getByLabel('地址').fill('https://archive.example/')
  await sheet.getByRole('button', { name: '添加', exact: true }).click()
  await expect(domains).toContainText('archive.example')
  expect(added).toEqual([{ origin: 'https://archive.example/' }])

  await domains.getByRole('button', { name: '删除archive.example' }).click()
  const confirm = page.getByRole('dialog', { name: '删除archive.example？' })
  await expect(confirm).toContainText('将同时删除此域名的1个通行密钥')
  await confirm.getByRole('button', { name: '删除域名' }).click()
  await expect(domains).not.toContainText('archive.example')
  // Login Methods reads them again when it is opened.
  await page.goto(`${APP}settings/login`)
  const keys = page.getByRole('region', { name: '登录方式' })
  await expect(keys).toContainText('没有通行密钥')
  await expect(keys).not.toContainText('iPhone')
})
