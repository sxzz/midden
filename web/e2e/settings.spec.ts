import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

// Settings like X's: the list of sections, a section with its entries, an entry.
const list = (page: Page) =>
  page.getByRole('navigation', { name: '设置的分区' })
const pane = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true })
/** How far the page scrolls past the window. */
const overflow = (page: Page) =>
  page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)

test.describe('on a wide window', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('shows the list beside the chosen section', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/settings')
    // The first section is chosen until another is.
    await expect(
      page.getByRole('heading', { name: '设置', exact: true }),
    ).toBeVisible()
    await expect(list(page).getByRole('link')).toHaveText([
      /界面/,
      /账号/,
      /登录方式/,
      /API令牌/,
      /关于/,
      /公开链接/,
      /用户/,
      /域名/,
      /存储用量/,
      /后台任务/,
      /数据库备份/,
      /Telegram/,
    ])
    // Everyone's, then the admin's own, each group under its heading.
    await expect(list(page).getByRole('heading')).toHaveText(['通用', '管理'])
    await expect(
      list(page).getByRole('link', { name: /界面/ }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(
      pane(page, '界面').getByRole('slider', { name: '字号' }),
    ).toBeVisible()
    await list(page).getByRole('link', { name: /账号/ }).click()
    await expect(
      pane(page, '账号').getByRole('button', { name: /^昵称/ }),
    ).toBeVisible()
    await list(page)
      .getByRole('link', { name: /登录方式/ })
      .click()
    // Its name says what it is: no line, the methods themselves.
    await expect(
      pane(page, '登录方式').getByRole('heading', { name: '通行密钥' }),
    ).toBeVisible()
    // No sidebar: the chosen section takes its room.
    await expect(page.getByRole('complementary')).toHaveCount(0)

    // An admin's page is a section on the first level, its line under its title.
    await list(page)
      .getByRole('link', { name: /后台任务/ })
      .click()
    await expect(page).toHaveURL(/\/settings\/jobs$/)
    const jobs = pane(page, '后台任务')
    await expect(jobs).toContainText('队列、暂停与限流')
    await expect(jobs).toContainText('暂停全部')
    await expect(
      list(page).getByRole('link', { name: /后台任务/ }),
    ).toHaveAttribute('aria-current', 'page')
    await expect(jobs.getByRole('link', { name: /^返回/ })).toHaveCount(0)
  })

  test('takes the Admin Panel’s old addresses to its pages', async ({
    page,
  }) => {
    await mockDesktop(page)
    for (const name of [
      'users',
      'origins',
      'storage',
      'jobs',
      'backup',
      'telegram',
    ]) {
      await page.goto(`/settings/admin/${name}`)
      await expect(page).toHaveURL(new RegExp(`/settings/${name}$`))
    }
    await page.goto('/settings/admin')
    await expect(page).toHaveURL(/\/settings$/)
    await expect(list(page).getByRole('heading')).toHaveText(['通用', '管理'])
  })

  test('opens what a link names', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/settings/origins')
    await expect(pane(page, '域名')).toContainText('添加域名')
    await expect(
      list(page).getByRole('link', { name: /域名/ }),
    ).toHaveAttribute('aria-current', 'page')
    await page.goto('/settings/about')
    await expect(pane(page, '关于')).toContainText('构建时间')
    await expect(
      pane(page, '关于').getByRole('link', { name: /源代码/ }),
    ).toHaveAttribute('href', 'https://github.com/sxzz/midden')
  })

  test('searches its sections and entries', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/settings')
    const search = page.getByRole('searchbox', { name: '搜索设置' })
    await search.fill('空间')
    // Found by the line under it, under its group's heading.
    await expect(list(page).getByRole('link')).toHaveText([/^存储用量/])
    await expect(list(page).getByRole('heading')).toHaveText(['管理'])
    // An entry, by the section it belongs to.
    await search.fill('设备')
    await expect(list(page).getByRole('link')).toContainText('登录方式')
    await search.fill('令牌')
    await expect(list(page).getByRole('link')).toHaveCount(1)
    await expect(list(page).locator('mark')).toHaveText('令牌')
    // Account by what it holds.
    await search.fill('昵称')
    await expect(list(page).getByRole('link')).toHaveText([/^账号/])
    await search.fill('没有这一项')
    await expect(list(page)).toContainText('没有找到「没有这一项」')
    await search.fill('')
    await expect(list(page).getByRole('link')).toHaveCount(12)
  })

  test('reads Background Jobs only while it is shown', async ({ page }) => {
    await mockDesktop(page)
    let polls = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/v1/queue') polls++
    })
    await page.goto('/settings/jobs')
    await expect(pane(page, '后台任务')).toContainText('暂停全部')
    await expect.poll(() => polls).toBeGreaterThan(0)
    await list(page)
      .getByRole('link', { name: /存储用量/ })
      .click()
    await expect(page).toHaveURL(/\/settings\/storage$/)
    const after = polls
    // It reads again every 5 seconds while open.
    await page.waitForTimeout(6000)
    expect(polls).toBe(after)
  })

  test('does not scroll when its columns fit', async ({ page }) => {
    await mockDesktop(page)
    for (const [path, name] of [
      ['/settings', '界面'],
      ['/settings/about', '关于'],
    ]) {
      await page.goto(path)
      await expect(pane(page, name)).toBeVisible()
      expect(await overflow(page)).toBe(0)
    }
  })

  test('the storage chat for inline mode: one the bot administers, or one entered', async ({
    page,
  }) => {
    await mockDesktop(page)
    // Made-up chats.
    const channel = { id: '-1001234567890', type: 'channel', title: '存图' }
    const chats = [
      {
        id: '-1009876543210',
        type: 'supergroup',
        title: '备份群',
        can_post: true,
      },
      { ...channel, can_post: true },
    ]
    let chat: object | null = null
    const sent: unknown[] = []
    await page.route('**/v1/instance', (route) =>
      route.fulfill({
        json: {
          dev: false,
          bot: 'running',
          litestream: { enabled: false },
          telegram_app: { api_id: null, api_hash: null },
          telegram_storage: { chat, chats },
        },
      }),
    )
    await page.route('**/v1/instance/telegram-storage', (route) => {
      const asked = route.request().postDataJSON().chat as string | null
      sent.push(asked)
      if (asked === '@nope')
        return route.fulfill({
          status: 400,
          json: {
            error: '找不到这个频道或群组：请先把机器人添加进去，并设为管理员',
          },
        })
      chat = chats.find((c) => c.id === asked) ?? (asked ? channel : null)
      return route.fulfill({ json: { chat, chats } })
    })
    await page.goto('/settings/telegram')
    const section = page.locator('.section', {
      has: page.getByRole('heading', { name: '存图频道' }),
    })
    await expect(section.locator('.row')).toHaveText([
      /不使用✓/,
      /备份群群组/,
      /存图频道/,
      /填写ID或链接/,
    ])
    await section.locator('.row', { hasText: '存图' }).click()
    await expect(section.locator('.row', { hasText: '存图' })).toContainText(
      '✓',
    )
    await expect(
      section.locator('.row', { hasText: '不使用' }),
    ).not.toContainText('✓')
    // Entered: the server's refusal shows in the sheet.
    await section.getByRole('button', { name: '填写ID或链接' }).click()
    const sheet = page.getByRole('dialog', { name: '存图频道' })
    await sheet.getByRole('textbox').fill('@nope')
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(sheet.getByRole('alert')).toContainText('找不到这个频道或群组')
    await sheet.getByRole('button', { name: '关闭' }).click()
    await expect(sheet).toBeHidden()
    await section.getByRole('button', { name: '不使用' }).click()
    await expect(section.locator('.row', { hasText: '不使用' })).toContainText(
      '✓',
    )
    expect(sent).toEqual([channel.id, '@nope', null])
  })

  test('the preview groups: listed, and removed', async ({ page }) => {
    await mockDesktop(page)
    // Made-up groups.
    let chats = [
      {
        id: '-1001111111111',
        title: '读书会',
        username: null,
        problem: null,
        added_at: '2026-01-02T03:04:05.000Z',
      },
      {
        id: '-1002222222222',
        title: '旅行',
        username: 'trips',
        problem:
          'Bot 看不到成员的消息：把 Bot 设为该群管理员（不需要任何权限）。',
        added_at: '2026-01-03T03:04:05.000Z',
      },
    ]
    const removed: string[] = []
    await page.route('**/v1/instance', (route) =>
      route.fulfill({
        json: {
          dev: false,
          bot: 'running',
          litestream: { enabled: false },
          telegram_app: { api_id: null, api_hash: null },
          telegram_storage: { chat: null, chats: [] },
        },
      }),
    )
    await page.route('**/v1/instance/telegram-previews**', (route) => {
      if (route.request().method() === 'DELETE') {
        const id = new URL(route.request().url()).pathname.split('/').at(-1)!
        removed.push(id)
        chats = chats.filter((c) => c.id !== id)
      }
      return route.fulfill({ json: chats })
    })
    await page.goto('/settings/telegram')
    const section = page.locator('.section', {
      has: page.getByRole('heading', { name: '预览群组' }),
    })
    await expect(section).toContainText('读书会')
    await expect(section).toContainText('@trips')
    await expect(section).toContainText('Bot 看不到成员的消息')
    await section.getByRole('button', { name: '移除读书会' }).click()
    await expect(section).not.toContainText('读书会')
    await expect(page.getByText('已移除「读书会」。')).toBeVisible()
    expect(removed).toEqual(['-1001111111111'])
  })
})

test('on a phone, each level is a page of its own', async ({ page }) => {
  await mockDesktop(page)
  await page.route('**/v1/sessions', (r) => r.fulfill({ json: [] }))
  await page.goto('/settings')
  await expect(page.locator('h1')).toHaveText('设置')
  await expect(list(page).getByRole('heading')).toHaveText(['通用', '管理'])
  await list(page).getByRole('link', { name: /域名/ }).click()
  await expect(page).toHaveURL(/\/settings\/origins$/)
  await expect(page.locator('h1')).toHaveText('域名')
  await expect(list(page)).toHaveCount(0)
  await expect(pane(page, '域名')).toContainText('添加域名')
  // An entry is a level below its section, and Back climbs one at a time.
  await page.goto('/settings/login')
  await pane(page, '登录方式')
    .getByRole('link', { name: /已登录的设备/ })
    .click()
  await expect(page.locator('h1')).toHaveText('已登录的设备')
  await page.getByRole('link', { name: '返回', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('登录方式')
  await page.getByRole('link', { name: '返回', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('设置')
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible()
})

test.describe('text size on a wide window', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('sizes the text alone and is remembered', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/settings/interface')
    // A computer has no motor: no haptics toggle.
    await expect(page.getByRole('switch', { name: '触感反馈' })).toHaveCount(0)
    const label = page.getByRole('heading', { name: '字号' })
    const row = list(page).getByRole('link', { name: /关于/ })
    const before = await row.boundingBox()
    await page.getByRole('slider', { name: '字号' }).focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('html')).toHaveCSS('font-size', '18px')
    await expect(label).toHaveCSS('font-size', `${(15 * 18) / 16}px`)
    // Everything scales with the text: a row grows with it (18px over 16px).
    expect((await row.boundingBox())!.height).toBe((before!.height * 18) / 16)
    await page.reload()
    await expect(page.getByRole('slider', { name: '字号' })).toHaveValue('8')
    await expect(page.locator('html')).toHaveCSS('font-size', '18px')
  })

  test('is applied before the app runs', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('midden.textSize', '12'),
    )
    // Only index.html's own script: the app (and style.css) never loads.
    await page.route('**/src/main.ts', (route) => route.abort())
    await page.goto('/settings/interface')
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--text-scale'),
      ),
    ).toBe('75%')
  })
})

test.describe('on a phone that can vibrate', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('a switch ticks until haptics is turned off', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'vibrate', {
        value: () => {
          const root = document.documentElement
          root.dataset.pulses = String(Number(root.dataset.pulses || 0) + 1)
          return true
        },
      })
    })
    await mockDesktop(page)
    await page.goto('/settings')
    const html = page.locator('html')
    await page.getByRole('switch', { name: '显示敏感内容' }).click()
    await expect(html).toHaveAttribute('data-pulses', '1')
    await page.goto('/settings/interface')
    const haptics = page.getByRole('switch', { name: '触感反馈' })
    await haptics.click()
    await expect(haptics).not.toBeChecked()
    await page.goto('/settings')
    await page.getByRole('switch', { name: '显示敏感内容' }).click()
    await expect(
      page.getByRole('switch', { name: '显示敏感内容' }),
    ).not.toBeChecked()
    await expect(html).not.toHaveAttribute('data-pulses', /.+/)
    await page.goto('/settings/interface')
    await expect(haptics).not.toBeChecked()
    await haptics.click()
    // Turned on, it ticks itself.
    await expect(html).toHaveAttribute('data-pulses', '1')
  })

  test("a sheet's submission gives feedback on its outcome, not on the press", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'vibrate', {
        value: (pattern: number | number[]) => {
          const root = document.documentElement
          root.dataset.pulses = `${root.dataset.pulses ?? ''}${JSON.stringify(pattern)};`
          return true
        },
      })
    })
    await mockDesktop(page)
    let fail = true
    await page.route('**/v1/session', (route) =>
      route.request().method() === 'PATCH'
        ? fail
          ? route.fulfill({ status: 500, json: { error: '保存失败' } })
          : route.fulfill({ json: {} })
        : route.fallback(),
    )
    await page.goto('/settings/account')
    const html = page.locator('html')
    const sheet = page.getByRole('dialog', { name: '昵称' })
    await page.getByRole('button', { name: /^昵称/ }).click()
    // Closing gives nothing.
    await sheet.getByRole('button', { name: '关闭' }).click()
    await expect(sheet).toBeHidden()
    await page.getByRole('button', { name: /^昵称/ }).click()
    await sheet.getByRole('textbox').fill('新的名字')
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(sheet.getByRole('alert')).toBeVisible()
    await expect(html).toHaveAttribute('data-pulses', '[20,45,20];')
    fail = false
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(sheet).toBeHidden()
    await expect(html).toHaveAttribute('data-pulses', '[20,45,20];14;')
  })
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('a tapped row keeps no hover shade', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/settings')
    expect(
      await page.evaluate(() => matchMedia('(hover: hover)').matches),
    ).toBe(false)
    const shade = (name: RegExp) =>
      list(page)
        .locator('.row', { hasText: name })
        .evaluate((el) => getComputedStyle(el).backgroundColor)
    const clear = 'rgba(0, 0, 0, 0)'
    // A row that leads away, and back: nothing left on it once the press
    // (`:active`, the same colour) has let go.
    await list(page).getByRole('link', { name: /界面/ }).tap()
    await expect(page).toHaveURL(/\/settings\/interface$/)
    await page.getByRole('link', { name: '返回', exact: true }).tap()
    await expect(page).toHaveURL(/\/settings$/)
    await expect.poll(() => shade(/界面/)).toBe(clear)
    // A row that stays: its switch flips, the row stays clear.
    const sensitive = page.getByRole('switch', { name: '显示敏感内容' })
    await list(page).locator('.row', { hasText: '显示敏感内容' }).tap()
    await expect(sensitive).toBeChecked()
    await expect.poll(() => shade(/显示敏感内容/)).toBe(clear)
    await sensitive.tap()
    await expect(sensitive).not.toBeChecked()
  })
})
