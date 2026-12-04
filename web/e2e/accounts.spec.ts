import { expect, test, type Page } from './test'

const main = '33333333-3333-4333-8333-333333333333'

test('Instagram, Threads and X choose their accounts independently', async ({
  page,
}) => {
  const instagram = '44444444-4444-4444-8444-444444444444'
  let state = {
    platforms: [
      {
        id: 'x',
        name: 'X',
        public: true,
        can_add: true,
        selected_account_id: main,
        help: 'X Cookie',
      },
      {
        id: 'instagram',
        name: 'Instagram',
        public: false,
        can_add: true,
        selected_account_id: '',
        help: 'instagram.com 的浏览器 Cookie，需包含 sessionid。',
      },
      {
        id: 'threads',
        name: 'Threads',
        public: false,
        can_add: true,
        selected_account_id: '',
        help: 'threads.com 的浏览器 Cookie，需包含 sessionid 和 csrftoken。',
      },
    ],
    accounts: [
      {
        id: main,
        platform: 'x',
        username: 'x_fixture',
        name: 'X 主号',
        state: 'ready',
        selected: true,
      },
    ],
  }
  const selected: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/accounts' && request.method() === 'POST') {
      const body = request.postDataJSON()
      expect(body).toEqual({
        platform: 'instagram',
        credential: 'fixture-cookie',
        name: '',
        scope: 'shared',
      })
      const account = {
        id: instagram,
        platform: 'instagram',
        username: 'fixture.name',
        name: '',
        state: 'ready',
        selected: true,
      }
      state.accounts.push(account)
      state.platforms[1]!.selected_account_id = instagram
      return r.fulfill({ status: 201, json: account })
    }
    if (path === '/v1/accounts/selection') {
      const body = request.postDataJSON()
      selected.push(body)
      state = {
        platforms: state.platforms.map((p) =>
          p.id === body.platform
            ? { ...p, selected_account_id: body.account_id }
            : p,
        ),
        accounts: state.accounts.map((a) =>
          a.platform === body.platform
            ? { ...a, selected: a.id === body.account_id }
            : a,
        ),
      }
      return r.fulfill({ json: state })
    }
    if (path === '/v1/tokens') return r.fulfill({ json: [] })
    if (path === '/v1/origins')
      return r.fulfill({
        json: [{ origin: 'https://midden.test', passkeys: 0 }],
      })
    return r.fulfill({ json: path === '/v1/accounts' ? state : { items: [] } })
  })
  await page.goto('/')
  await openAccounts(page)
  await expect(
    page.getByText('Instagram 需要先添加并选择一个账号才能采集。'),
  ).toBeVisible()
  // Adding is a sheet opened from the platform's own source list.
  await page
    .locator('section')
    .filter({
      has: page.getByRole('heading', {
        name: 'Instagram',
        exact: true,
      }),
    })
    .getByRole('button', { name: '添加账号' })
    .click()
  const form = page.getByRole('dialog', { name: '添加 Instagram 账号' })
  await expect(form).toContainText('sessionid')
  await form.getByLabel('凭据').fill('fixture-cookie')
  await form.getByRole('switch', { name: '公共账号' }).check()
  await form.getByRole('button', { name: '验证并添加' }).click()
  await expect(form).toBeHidden()
  const x = page.getByRole('button', {
    name: '@x_fixture · X 主号',
    exact: true,
  })
  const ig = page.getByRole('button', { name: '@fixture.name', exact: true })
  await expect(ig).toHaveAttribute('aria-pressed', 'true')
  await expect(x).toHaveAttribute('aria-pressed', 'true')
  const source = page.locator('section').filter({
    has: page.getByRole('heading', {
      name: 'Instagram',
      exact: true,
    }),
  })
  await expect(
    source.getByRole('button', { name: '公共来源', exact: true }),
  ).toHaveCount(0)
  await expect(source.locator('.section-footnote')).toHaveCount(0)
  // Threads has its own accounts, added by a threads.com cookie, and no
  // public source either: the Instagram account chosen above is not its.
  const threads = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Threads', exact: true }),
  })
  await expect(
    threads.getByText('Threads 需要先添加并选择一个账号才能采集。'),
  ).toBeVisible()
  await expect(
    threads.getByRole('button', { name: '公共来源', exact: true }),
  ).toHaveCount(0)
  await threads.getByRole('button', { name: '添加账号' }).click()
  const threadsForm = page.getByRole('dialog', { name: '添加 Threads 账号' })
  await expect(threadsForm).toContainText('threads.com')
  await threadsForm.getByRole('button', { name: '关闭' }).click()
  await expect(threadsForm).toBeHidden()
  await expect(x).toHaveAttribute('aria-pressed', 'true')
  await ig.click()
  await expect(ig).toHaveAttribute('aria-pressed', 'true')
  expect(selected.at(-1)).toEqual({
    platform: 'instagram',
    account_id: instagram,
  })
  await page
    .getByRole('button', { name: '删除 @fixture.name', exact: true })
    .click()
  await expect(
    page.getByText('删除后，需要选择其他账号或重新添加才能采集。'),
  ).toBeVisible()
})

test('adds, selects and deletes an X account', async ({ page }) => {
  const platform: Record<string, unknown> = {
    id: 'x',
    name: 'X',
    help: 'x.com 的浏览器 Cookie，需包含 auth_token 和 ct0。',
    public: true,
    can_add: true,
  }
  const accounts: Record<string, unknown>[] = []
  let state = { platforms: [platform], accounts }
  const posted: unknown[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/accounts' && request.method() === 'POST') {
      const body = request.postDataJSON()
      posted.push(body)
      if (body.credential === 'expired')
        return r.fulfill({
          status: 400,
          json: { error: '账号验证失败：X 登录已失效' },
        })
      const account = {
        id: main,
        name: body.name || '采集账号',
        username: 'synthetic',
        state: 'ready',
        platform: 'x',
        selected: true,
      }
      state = {
        platforms: [{ ...state.platforms[0], selected_account_id: main }],
        accounts: [account],
      }
      return r.fulfill({ status: 201, json: account })
    }
    if (path === '/v1/accounts/selection') {
      const { account_id } = request.postDataJSON()
      state = {
        platforms: [
          { ...state.platforms[0], selected_account_id: account_id || '' },
        ],
        accounts: state.accounts.map((a) => ({
          ...a,
          selected: a.id === account_id,
        })),
      }
      return r.fulfill({ json: state })
    }
    if (path === `/v1/accounts/${main}`) {
      state = {
        platforms: [{ ...state.platforms[0], selected_account_id: '' }],
        accounts: [],
      }
      return r.fulfill({ status: 204 })
    }
    if (path === '/v1/accounts') return r.fulfill({ json: state })
    if (path === '/v1/tokens') return r.fulfill({ json: [] })
    if (path === '/v1/origins')
      return r.fulfill({
        json: [{ origin: 'https://midden.test', passkeys: 0 }],
      })
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto('/')
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置' })
    .click()
  await expect(page.locator('h1')).toHaveText('设置')
  // Capture accounts live under Captures now, not a page of Settings.
  await expect(page.getByRole('link', { name: '采集账号' })).toHaveCount(0)
  // About: the same build version as the bot's /start, a commit or dev
  // outside git, and the source.
  await page.getByRole('link', { name: '关于' }).click()
  await expect(page.locator('h1')).toHaveText('关于')
  // The whole row, like Source Code's.
  const version = page.getByRole('link', {
    name: /^版本\s*[0-9a-f]{7}(-dirty)? ↗$/,
  })
  await expect(version).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/sxzz\/midden\/commit\/[0-9a-f]{40}$/,
  )
  await expect(page.getByRole('link', { name: /^源代码/ })).toHaveAttribute(
    'href',
    'https://github.com/sxzz/midden',
  )
  await expect(page.getByText('构建时间')).toBeVisible()
  await openAccounts(page)
  // The form stays out of the source list until asked for.
  await expect(page.getByLabel('凭据')).toBeHidden()
  await page.getByRole('button', { name: '添加账号' }).click()
  const sheet = page.getByRole('dialog', { name: '添加 X 账号' })
  await expect(sheet).toContainText('x.com 的浏览器 Cookie')

  const credential = sheet.getByLabel('凭据')
  const submit = sheet.getByRole('button', { name: '验证并添加' })
  await expect(submit).toBeDisabled()
  await credential.fill('expired')
  await submit.click()
  await expect(sheet.getByRole('alert')).toHaveText(
    '账号验证失败：X 登录已失效',
  )

  await credential.fill('  opaque-cookie  ')
  await sheet.getByLabel('名称（可选）').fill('主号')
  await submit.click()
  await expect(page.getByText('已添加并选择 @synthetic · 主号。')).toBeVisible()
  await expect(sheet).toBeHidden()
  // Opening it again starts from an empty form.
  await page.getByRole('button', { name: '添加账号' }).click()
  await expect(credential).toHaveValue('')
  await sheet.getByRole('button', { name: '关闭' }).click()
  expect(posted.at(-1)).toEqual({
    platform: 'x',
    credential: 'opaque-cookie',
    name: '主号',
    scope: 'personal',
  })
  const account = page.getByRole('button', {
    name: '@synthetic · 主号',
    exact: true,
  })
  await expect(account).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: '公共来源' }).click()
  await expect(account).toHaveAttribute('aria-pressed', 'false')
  await account.click()
  await expect(account).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: '删除 @synthetic · 主号' }).click()
  await page.getByRole('button', { name: '删除账号' }).click()
  await expect(account).toHaveCount(0)

  // Closing the dialog returns to the records it opened over.
  await page
    .getByRole('dialog', { name: '采集账号' })
    .getByRole('button', { name: '关闭' })
    .click()
  await expect(page).toHaveURL(/\/captures$/)
  await expect(page.getByRole('dialog', { name: '采集账号' })).toBeHidden()
})

test('deleting everything shows what goes and needs the phrase typed', async ({
  page,
}) => {
  let deleted: unknown
  let listed = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      url: 'https://example.test/post/1',
      text: '要删除的收藏',
      author_name: '作者',
      saved_at: '2026-09-29T10:00:00Z',
      observed_at: '2026-09-29T10:00:00Z',
      revision_id: 'r1',
      assets: [],
    },
  ]
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/tokens') return r.fulfill({ json: [] })
    if (path === '/v1/origins')
      return r.fulfill({
        json: [{ origin: 'https://midden.test', passkeys: 0 }],
      })
    if (path === '/v1/accounts')
      return r.fulfill({ json: { platforms: [], accounts: [] } })
    if (path === '/v1/library')
      return r.fulfill({ json: { collections: 12, records: 30, running: 2 } })
    if (path === '/v1/library/delete-all') {
      deleted = request.postDataJSON()
      listed = []
      return r.fulfill({ json: { collections: 12, records: 30, running: 0 } })
    }
    if (path === '/v1/collections')
      return r.fulfill({ json: { items: listed } })
    if (path === '/v1/instance')
      return r.fulfill({ json: { dev: true, litestream: { enabled: false } } })
    return r.fulfill({ json: {} })
  })
  await page.goto('/')
  await expect(page.getByText('要删除的收藏')).toBeVisible()
  await openSettings(page, '管理员面板')
  await page
    .getByRole('button', { name: '删除全部收藏和采集记录', exact: true })
    .click()
  const sheet = page.getByRole('dialog', { name: '删除全部收藏和采集记录？' })
  await expect(sheet).toContainText(
    '12条收藏、30条采集记录（2条进行中），无法恢复。',
  )
  const confirm = sheet.getByRole('button', { name: '永久删除' })
  await expect(confirm).toBeDisabled()
  await sheet.getByLabel('输入「删除全部」以确认').fill('删除')
  await expect(confirm).toBeDisabled()
  // Closing forgets what was typed.
  await sheet.getByRole('button', { name: '关闭' }).click()
  await page
    .getByRole('button', { name: '删除全部收藏和采集记录', exact: true })
    .click()
  await expect(sheet.getByLabel('输入「删除全部」以确认')).toHaveValue('')
  expect(deleted).toBeUndefined()
  await sheet.getByLabel('输入「删除全部」以确认').fill('删除全部')
  await confirm.click()
  await expect(page.getByText('已删除12条收藏和30条采集记录。')).toBeVisible()
  expect(deleted).toEqual({ confirm: 'delete all' })
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '探索' })
    .click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(page.locator('.row')).toHaveCount(0)
  await expect(page.getByText(/暂无/)).toHaveCount(0)
})

test('deleting everything is not offered outside development', async ({
  page,
}) => {
  let asked = false
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/origins')
      return r.fulfill({
        json: [{ origin: 'https://midden.test', passkeys: 0 }],
      })
    if (path === '/v1/instance')
      return r.fulfill({ json: { dev: false, litestream: { enabled: false } } })
    if (path === '/v1/library/delete-all') asked = true
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto('/settings/admin')
  await expect(page.locator('h1')).toHaveText('管理员面板')
  await expect(page.getByRole('link', { name: /^域名/ })).toBeVisible()
  await expect(page.getByText('删除全部收藏和采集记录')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '开发模式' })).toHaveCount(0)
  expect(asked).toBe(false)
})

/** Settings, through the bottom bar, then one of its sections, a page of its own. */
async function openSettings(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置' })
    .click()
  await page.getByRole('link', { name }).click()
  await expect(page.locator('h1')).toHaveText(name)
}

test("the panel's rows are in the text colour: only delete is red", async ({
  page,
}) => {
  let fail = true
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path !== '/v1/accounts') return r.fulfill({ json: { items: [] } })
    if (fail) return r.fulfill({ status: 500, json: { error: '读取失败' } })
    return r.fulfill({
      json: {
        platforms: [
          { id: 'x', name: 'X', public: true, can_add: true },
          {
            id: 'telegram',
            name: 'Telegram',
            public: false,
            can_add: false,
            login: 'qr',
            selected_account_id: main,
          },
        ],
        accounts: [
          {
            id: main,
            platform: 'telegram',
            username: 'orla_fixture',
            name: 'Orla',
            state: 'ready',
            scope: 'shared',
            selected: true,
          },
        ],
      },
    })
  })
  await page.goto('/')
  await openAccounts(page)
  const dialog = page.getByRole('dialog', { name: '采集账号' })
  /** Each row's label and colour, with the page's text colour. */
  const colours = () =>
    dialog.evaluate((el) => {
      // As channels from 0 to 1, however the browser writes the colour.
      const channels = (of: Element) => {
        const color = getComputedStyle(of).color
        const values = color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
        return color.startsWith('rgb') ? values.map((v) => v / 255) : values
      }
      return {
        text: channels(el),
        rows: [...el.querySelectorAll('.row, section button')].map((row) => ({
          label: (row.querySelector('.label') ?? row).textContent!.trim(),
          colour: channels(row.querySelector('.label') ?? row),
        })),
      }
    })
  const plain = async (labels: string[]) => {
    const { text, rows } = await colours()
    for (const label of labels) {
      const row = rows.find((r) => r.label.startsWith(label))
      expect(row, label).toBeDefined()
      row!.colour.forEach((v, i) => expect(v, label).toBeCloseTo(text[i]!, 2))
    }
    return rows
  }
  // What could not be read offers to try again, as a plain row.
  await expect(dialog.getByRole('button', { name: '重试' })).toBeVisible()
  await plain(['重试'])
  fail = false
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog.getByRole('button', { name: '扫码登录' })).toBeVisible()
  const rows = await plain([
    '公共来源',
    '添加账号',
    '@orla_fixture',
    '扫码登录',
  ])
  // Deleting an account alone is in the destructive red.
  const [red, green] = rows.find((r) => r.label === '删除')!.colour
  expect(red! - green!).toBeGreaterThan(0.3)
})

/** Captures, through the bottom bar, then its Capture Accounts dialog. */
test('choosing an account shows at once, without greying the panel', async ({
  page,
}) => {
  const other = '55555555-5555-4555-8555-555555555555'
  let state = {
    platforms: [
      {
        id: 'x',
        name: 'X',
        public: true,
        can_add: true,
        selected_account_id: main,
      },
    ],
    accounts: [main, other].map((id, i) => ({
      id,
      platform: 'x',
      username: `x_fixture_${i + 1}`,
      name: '',
      state: 'ready',
      scope: 'personal',
      selected: id === main,
    })),
  }
  let answer: (() => void) | undefined
  let fail = false
  await page.route('**/v1/**', async (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    if (path === '/v1/accounts/selection') {
      const body = request.postDataJSON()
      // Held until the test lets it go.
      const held = Promise.withResolvers<void>()
      answer = held.resolve
      await held.promise
      if (fail) return r.fulfill({ status: 500, json: { error: '保存失败' } })
      state = {
        ...state,
        platforms: state.platforms.map((p) => ({
          ...p,
          selected_account_id: body.account_id,
        })),
        accounts: state.accounts.map((a) => ({
          ...a,
          selected: a.id === body.account_id,
        })),
      }
      return r.fulfill({ json: state })
    }
    return r.fulfill({ json: path === '/v1/accounts' ? state : { items: [] } })
  })
  await page.goto('/')
  await openAccounts(page)
  const dialog = page.getByRole('dialog', { name: '采集账号' })
  const first = dialog.getByRole('button', {
    name: '@x_fixture_1',
    exact: true,
  })
  const second = dialog.getByRole('button', {
    name: '@x_fixture_2',
    exact: true,
  })
  // Whether a button shown in the panel became disabled, from now on (the
  // closed sheets inside it follow the save too, unseen).
  const watchDisabled = () =>
    dialog.evaluate((el: HTMLElement) => {
      const before = new Set(el.querySelectorAll('button:disabled'))
      new MutationObserver(() => {
        for (const button of el.querySelectorAll('button:disabled'))
          if (!before.has(button) && button.checkVisibility())
            el.dataset.greyed = 'true'
      }).observe(el, { subtree: true, attributes: true, childList: true })
    })
  const greyed = () => dialog.evaluate((el: HTMLElement) => el.dataset.greyed)
  // Soon: well before a save counts as slow (300 ms) and greys the panel.
  const released = async () => {
    while (!answer) await page.waitForTimeout(10)
    answer()
    answer = undefined
  }

  await watchDisabled()
  await second.click()
  // Chosen before the answer comes, and nothing greys out meanwhile.
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(first).toHaveAttribute('aria-pressed', 'false')
  await released()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  expect(await greyed()).toBeUndefined()

  // A save that fails puts the choice back.
  fail = true
  await first.click()
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await released()
  await expect(page.getByText('保存失败')).toBeVisible()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(first).toHaveAttribute('aria-pressed', 'false')
})

async function openAccounts(page: Page) {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '采集' })
    .click()
  await page.getByRole('link', { name: '采集账号' }).click()
  await expect(page).toHaveURL(/\/captures\?dialog=accounts$/)
  await expect(page.getByRole('dialog', { name: '采集账号' })).toBeVisible()
}
