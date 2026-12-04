import {
  FOLDER_SLUG,
  mockDesktop,
  POST_ID,
  PROFILE_ID,
  PROFILE_SLUG,
} from './desktop-mock'
import { expect, test, type Page } from './test'

const rail = (page: Page) => page.getByRole('banner')
const nav = (page: Page) => page.getByRole('navigation', { name: '主导航' })
const item = (page: Page, name: string) =>
  nav(page).getByRole('link', { name, exact: true })
const sidebar = (page: Page) =>
  page.getByRole('complementary', { name: '侧栏' })
/** The rail with labels and the column from 1280px (style.css). */
const RAIL = 200
const COLUMN = 680
/** Nothing sticks out past the window's right edge. */
const fits = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  )

test.describe('from 700px', () => {
  test.use({ viewport: { width: 800, height: 900 } })

  test('the rail of icons takes the bottom bar’s place', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/')
    await expect(page.locator('h1')).toHaveText('收藏库')
    await expect(rail(page)).toBeVisible()
    await expect(page.locator('[data-tab-bar-nav]')).toHaveCount(0)
    expect(
      await page.evaluate(() => document.body.dataset.tabBar),
    ).toBeUndefined()
    // Icons only, and no sidebar before 1000px.
    await expect(item(page, '探索')).toBeVisible()
    await expect(
      item(page, '探索').getByText('探索', { exact: true }),
    ).toBeHidden()
    await expect(sidebar(page)).toHaveCount(0)
    await expect(item(page, '探索')).toHaveAttribute('aria-current', 'page')
    // Without a sidebar the list's own toolbar says how many it holds; Library
    // has no header to say it.
    await expect(
      page.locator('main').getByText('1,280条', { exact: true }),
    ).toBeVisible()
    await expect(page.locator('.subtitle')).toHaveCount(0)
    await expect(rail(page).getByRole('button', { name: '抓取' })).toHaveCount(
      0,
    )
    // The column is 600px between the rail and the window's edge.
    const column = await page.locator('main.page').boundingBox()
    expect(Math.round(column!.width)).toBe(600)
  })

  test('moves between the tabs, Cmd-click opening a new tab', async ({
    page,
    context,
  }) => {
    await mockDesktop(page)
    await page.goto('/')
    await page.locator('.row').first().locator('.head').click()
    await expect(page.locator('h1')).toHaveText('动态')
    await item(page, '关系').click()
    await expect(page.locator('h1')).toHaveText('关系')
    await expect(item(page, '关系')).toHaveAttribute('aria-current', 'page')
    // Captures is a tab of its own.
    await item(page, '采集').click()
    await expect(page.locator('h1')).toHaveText('采集')
    await expect(item(page, '采集')).toHaveAttribute('aria-current', 'page')
    await expect(item(page, '探索')).not.toHaveAttribute('aria-current')
    // Explore still returns to the post it was left on, not to Captures.
    await expect(item(page, '探索')).toHaveAttribute('href', /\/collection\//)
    await item(page, '设置').click()
    await expect(page.locator('h1')).toHaveText('设置')
    await expect(item(page, '采集')).toHaveAttribute('href', '/captures')
    await item(page, '探索').click()
    await expect(page.locator('h1')).toHaveText('动态')

    const opened = context.waitForEvent('page')
    await item(page, '关系').click({ modifiers: ['ControlOrMeta'] })
    const other = await opened
    await expect(other).toHaveURL(/\/relations/)
    await other.close()
    await expect(page.locator('h1')).toHaveText('动态')
  })
})

test.describe('from 1000px', () => {
  test.use({ viewport: { width: 1000, height: 800 } })

  test('the sidebar sits beside the rail of icons', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/')
    await expect(sidebar(page)).toBeVisible()
    await expect(
      item(page, '探索').getByText('探索', { exact: true }),
    ).toBeHidden()
    // The count is the sidebar's now, said once.
    await expect(sidebar(page)).toContainText('1,280条')
    await expect(page.locator('.subtitle')).toHaveCount(0)
    expect(await fits(page)).toBe(true)
    for (const width of [1024, 1100, 1279]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(sidebar(page)).toBeVisible()
      expect(await fits(page), `at ${width}px`).toBe(true)
      const column = await page.locator('main.page').boundingBox()
      expect(Math.round(column!.width), `at ${width}px`).toBe(600)
    }
  })
})

test.describe('from 1280px', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('the rail has labels and the sidebar shows', async ({ page }) => {
    await mockDesktop(page)
    await page.goto('/')
    await expect(
      item(page, '探索').getByText('探索', { exact: true }),
    ).toBeVisible()
    await expect(
      item(page, '探索').getByText('探索', { exact: true }),
    ).toHaveText('探索')
    await expect(
      item(page, '采集').getByText('采集', { exact: true }),
    ).toHaveText('采集')
    await expect(sidebar(page)).toBeVisible()
    // On the library's lists: its folders, and the list's count.
    await expect(
      sidebar(page).getByRole('link', { name: /风景摄影/ }),
    ).toHaveAttribute('href', /\/folder\//)
    await expect(sidebar(page)).toContainText('1,280条')
    // Who is signed in to Midden (one owner for now), and the instance's
    // menu; capture accounts live under Captures.
    await expect(rail(page)).toContainText('管理员')
    await page.getByRole('button', { name: '账号菜单' }).click()
    await expect(
      page.getByRole('menuitem', { name: '管理员面板' }),
    ).toHaveAttribute('href', '/settings/admin')
    await expect(page.getByRole('menuitem', { name: '退出登录' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '采集账号' })).toHaveCount(
      0,
    )
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('the sidebar searches the library', async ({ page }) => {
    const { searches } = await mockDesktop(page)
    await page.goto('/captures')
    const box = sidebar(page).getByRole('combobox', { name: '搜索收藏' })
    await box.fill('云海')
    await box.press('Enter')
    await expect(page.locator('h1')).toHaveText('收藏库')
    await expect(page).toHaveURL(/\/\?q=%E4%BA%91%E6%B5%B7$/)
    await expect.poll(() => searches).toContain('云海')
    // The list has its own search box, so the sidebar's goes.
    await expect(box).toHaveCount(0)
  })

  test('the sidebar opens its search and Settings in their own tabs', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.goto('/captures')
    await expect(item(page, '采集')).toHaveAttribute('aria-current', 'page')
    // The sidebar is navigation, as the rail is: its search is Explore's.
    const box = sidebar(page).getByRole('combobox', { name: '搜索收藏' })
    await box.fill('云海')
    await box.press('Enter')
    await expect(page).toHaveURL(/\/\?q=%E4%BA%91%E6%B5%B7$/)
    await expect(item(page, '探索')).toHaveAttribute('aria-current', 'page')
    // On Explore's own root: no way back, and Captures as it was left.
    await expect(
      page.getByRole('link', { name: '返回', exact: true }),
    ).toHaveCount(0)
    await expect(item(page, '采集')).toHaveAttribute('href', '/captures')
    // The browser's Back is still the visit before.
    await page.goBack()
    await expect(page).toHaveURL(/\/captures$/)
    await expect(item(page, '采集')).toHaveAttribute('aria-current', 'page')
    // Its link to Settings switches to Settings.
    await sidebar(page).getByRole('link', { name: '设置', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(item(page, '设置')).toHaveAttribute('aria-current', 'page')
    await expect(item(page, '采集')).toHaveAttribute('href', '/captures')
    // A link in the page stays in the open tab (tab-history.spec.ts).
  })

  test('a profile’s sidebar sums up its relations and captures', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.goto(`/collection/${PROFILE_ID}`)
    await expect(page.locator('h1')).toHaveText('账号')
    await expect(page.locator('.subtitle')).toHaveText('@mountain_log')
    const relations = sidebar(page).getByRole('region', { name: '关系网' })
    await expect(relations).toContainText('4,820')
    await expect(relations.getByRole('link', { name: /粉丝/ })).toHaveAttribute(
      'href',
      /rel=followers/,
    )
    const captures = sidebar(page).getByRole('region', { name: '采集信息' })
    await expect(captures).toContainText('3次')
    await expect(captures).toContainText('173.6 MB')
    // When it was last captured, once, in the sidebar and not on the card.
    await expect(
      captures
        .locator('div')
        .filter({ hasText: /^最后抓取/ })
        .locator('time'),
    ).toHaveAttribute('datetime', '2026-11-25T10:00:00Z')
    await expect(page.locator('main.page')).not.toContainText('最后抓取')
    await expect(captures).toContainText(/定期更新\s*每天 · 下次/)
    // A graph has the sidebar's room instead, so the rail stays put.
    const railAt = (await rail(page).boundingBox())!.x
    await relations.getByRole('link', { name: '关系图谱' }).click()
    await expect(page.locator('h1')).toHaveText('关系图谱')
    await expect(sidebar(page)).toHaveCount(0)
    const column = await page.locator('main.page').boundingBox()
    expect(Math.round(column!.width)).toBe(COLUMN + 30 + 350)
    expect((await rail(page).boundingBox())!.x).toBe(railAt)
  })
})

// From 1280px the rail is only as wide as its labels need, and the column
// takes the room: the block of rail, column and sidebar stays centred.
test.describe('the widths from 1280px', () => {
  for (const width of [1280, 1366, 1440, 1600]) {
    test(`at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockDesktop(page)
      await page.goto('/')
      await expect(sidebar(page)).toBeVisible()
      expect(await fits(page)).toBe(true)
      const [r, c, s] = await Promise.all(
        [rail(page), page.locator('main.page'), sidebar(page)].map(
          async (part) => (await part.boundingBox())!,
        ),
      )
      expect(Math.round(r.width)).toBe(RAIL)
      expect(Math.round(c.width)).toBe(COLUMN)
      expect(Math.round(s.width)).toBe(350)
      expect(Math.round(s.x - (c.x + c.width))).toBe(30)
      // Centred: as much room on the left as on the right.
      const right = await page.evaluate(
        () => document.documentElement.clientWidth,
      )
      expect(Math.abs(r.x - (right - s.x - s.width))).toBeLessThanOrEqual(1)
      // The rail's words fit it, the signed-in row cut short if need be.
      for (const label of ['Midden', '探索', '采集', '关系', '设置'])
        await expect(rail(page).getByText(label, { exact: true })).toBeVisible()
      const overflow = await rail(page).evaluate(
        (el) =>
          [...el.querySelectorAll<HTMLElement>('a > span, .lines')].filter(
            (part) =>
              part.getBoundingClientRect().right >
              el.getBoundingClientRect().right,
          ).length,
      )
      expect(overflow).toBe(0)
    })
  }
})

test.describe('at 1280px, scrolled', () => {
  test.use({ viewport: { width: 1280, height: 700 } })

  test('the rail and the sidebar stay in the window', async ({ page }) => {
    await mockDesktop(page)
    await page.goto(`/collection/${PROFILE_ID}`)
    await expect(
      sidebar(page).getByRole('region', { name: '关系网' }),
    ).toBeVisible()
    await page.mouse.move(640, 400)
    await page.mouse.wheel(0, 1200)
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(500)
    for (const part of [rail(page), sidebar(page)]) {
      const box = await part.boundingBox()
      expect(Math.round(box!.y)).toBe(0)
    }
    await expect(
      page.getByRole('button', { name: '账号菜单' }),
    ).toBeInViewport()
  })
})

// Nothing may widen the page: scrolling down must never scroll it sideways.
for (const width of [390, 800, 1024, 1280, 1600]) {
  test(`nothing sticks out sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDesktop(page)
    for (const [address, ready] of [
      ['/', '.row'],
      // A long bio, URL, place and counts, a banner, wide pictures.
      [`/collection/${PROFILE_ID}`, '.row'],
      [`/collection/${POST_ID}`, '.post'],
      ['/settings/admin/origins', '.pane'],
    ] as const) {
      await page.goto(address)
      await page.locator(ready).first().waitFor()
      await page.mouse.move(width / 2, 450)
      await page.mouse.wheel(0, 2000)
      await page.waitForTimeout(300)
      const [scroll, inner] = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        innerWidth,
      ])
      expect(scroll, address).toBeLessThanOrEqual(inner!)
    }
  })
}

test.describe('captures tab', () => {
  test('shows archive stats in the sidebar, as the library does', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockDesktop(page)
    const stats = sidebar(page).getByRole('region', { name: '全站统计' })
    for (const address of ['/', '/captures', '/captures/watches']) {
      await page.goto(address)
      await expect(stats, address).toBeVisible()
      await expect(stats.locator('dt').first(), address).toHaveText('动态')
      await expect(stats.locator('dt'), address).toContainText(['今天采集'])
    }
    // Neither the library's folders nor its count come with it.
    await expect(
      sidebar(page).getByRole('region', { name: '收藏夹' }),
    ).toHaveCount(0)
    await expect(
      sidebar(page).getByRole('region', { name: '结果' }),
    ).toHaveCount(0)
  })

  test('has two tabs of its own and the capture accounts in a dialog', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await mockDesktop(page)
    await page.goto('/captures')
    const tabs = page.getByRole('navigation', { name: '采集', exact: true })
    await expect(tabs.getByRole('link')).toHaveText([
      '采集记录',
      '定期更新',
      '',
    ])
    await expect(tabs.getByRole('link', { name: '采集记录' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await tabs.getByRole('link', { name: '定期更新' }).click()
    await expect(page).toHaveURL(/\/captures\/watches$/)
    await expect(tabs.getByRole('link', { name: '定期更新' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(item(page, '采集')).toHaveAttribute('aria-current', 'page')
    // Capture Accounts sits at the right of the tabs, and opens in the middle.
    const accounts = tabs.getByRole('link', { name: '采集账号' })
    await expect(accounts).toHaveAttribute('title', '采集账号')
    await accounts.click()
    // Over the tab it was opened from, which stays.
    await expect(page).toHaveURL(/\/captures\/watches\?dialog=accounts$/)
    const dialog = page.getByRole('dialog', { name: '采集账号' })
    await expect(
      dialog.getByRole('heading', { name: 'X', exact: true }),
    ).toBeVisible()
    await expect(tabs.getByRole('link', { name: '定期更新' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    const box = (await dialog.boundingBox())!
    expect(box.y).toBeGreaterThan(20)
    expect(Math.abs(box.y + box.height / 2 - 450)).toBeLessThan(40)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/\/captures\/watches$/)
  })

  for (const [tab, path] of [
    ['采集记录', '/captures'],
    ['定期更新', '/captures/watches'],
  ] as const) {
    test(`opens the capture accounts over ${tab}, and closes back to it`, async ({
      page,
    }) => {
      await mockDesktop(page)
      await page.goto(path)
      const tabs = page.getByRole('navigation', { name: '采集', exact: true })
      const shown = tabs.getByRole('link', { name: tab })
      await expect(shown).toHaveAttribute('aria-current', 'page')
      const url = new RegExp(`${path.replaceAll('/', String.raw`\/`)}$`)
      const withDialog = new RegExp(
        String.raw`${path.replaceAll('/', String.raw`\/`)}\?dialog=accounts$`,
      )
      const dialog = page.getByRole('dialog', { name: '采集账号' })
      for (const close of ['button', 'back'] as const) {
        await tabs.getByRole('link', { name: '采集账号' }).click()
        await expect(page).toHaveURL(withDialog)
        await expect(dialog).toBeVisible()
        await expect(shown).toHaveAttribute('aria-current', 'page')
        if (close === 'button')
          await dialog.getByRole('button', { name: '关闭' }).click()
        else await page.goBack()
        await expect(dialog).toBeHidden()
        await expect(page).toHaveURL(url)
        await expect(shown).toHaveAttribute('aria-current', 'page')
      }
      // A link opens the tab with the dialog over it; closing stays there.
      await page.goto(`${path}?dialog=accounts`)
      await expect(dialog).toBeVisible()
      await expect(shown).toHaveAttribute('aria-current', 'page')
      await dialog.getByRole('button', { name: '关闭' }).click()
      await expect(page).toHaveURL(url)
      await expect(shown).toHaveAttribute('aria-current', 'page')
    })
  }

  test('on a phone, the tabs stay under the header and the dialog is a sheet', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.goto('/captures?dialog=accounts')
    const dialog = page.getByRole('dialog', { name: '采集账号' })
    await expect(
      dialog.getByRole('heading', { name: 'X', exact: true }),
    ).toBeVisible()
    const box = (await dialog.boundingBox())!
    expect(Math.round(box.y + box.height)).toBeGreaterThan(844 - 20)
    await dialog.getByRole('button', { name: '关闭' }).click()
    await expect(page).toHaveURL(/\/captures$/)
    const tabs = page.getByRole('navigation', { name: '采集', exact: true })
    await expect(tabs).toBeVisible()
    await expect(tabs).toHaveCSS('position', 'sticky')
  })
})

test('the icons are linked, also from a public link', async ({ page }) => {
  await mockDesktop(page)
  for (const address of ['/', `/s/${FOLDER_SLUG}`]) {
    await page.goto(address)
    for (const [selector, path] of [
      ['link[rel=icon][type="image/svg+xml"]', '/favicon.svg'],
      ['link[rel=icon][sizes]', '/favicon.ico'],
      ['link[rel=apple-touch-icon]', '/apple-touch-icon.png'],
    ] as const) {
      const href = await page.locator(selector).getAttribute('href')
      expect(href).toBe(path)
      const response = await page.request.get(href!)
      expect(response.ok(), path).toBe(true)
    }
  }
})

test('below 700px the phone layout stays', async ({ page }) => {
  await page.setViewportSize({ width: 699, height: 900 })
  await mockDesktop(page)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('收藏库')
  const bar = page.locator('[data-tab-bar-nav]')
  await expect(bar).toBeVisible()
  await expect(rail(page)).toHaveCount(0)
  await expect(sidebar(page)).toHaveCount(0)
  await expect(page.locator('.subtitle')).toHaveCount(0)
  // Captures is a tab there too.
  await expect(bar.getByRole('link')).toHaveText([
    '探索',
    '采集',
    '关系',
    '设置',
  ])
  // Widening the window swaps the bar for the rail.
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect(rail(page)).toBeVisible()
  await expect(bar).toHaveCount(0)
})

test('the breakpoints and widths grow with the text size', async ({ page }) => {
  // 20px text is 125%: the rail from 875px, the sidebar from 1250px, the
  // labels from 1600px, every width a quarter wider.
  await page.addInitScript(() => localStorage.setItem('midden.textSize', '20'))
  await page.setViewportSize({ width: 860, height: 900 })
  await mockDesktop(page)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(page.locator('[data-tab-bar-nav]')).toBeVisible()
  await expect(rail(page)).toHaveCount(0)
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect(rail(page)).toBeVisible()
  await expect(sidebar(page)).toHaveCount(0)
  const column = await page.locator('main.page').boundingBox()
  expect(Math.round(column!.width)).toBe(750)
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(sidebar(page)).toBeVisible()
  await expect(
    item(page, '探索').getByText('探索', { exact: true }),
  ).toBeHidden()
  expect(await fits(page)).toBe(true)
})

test.describe('a public link', () => {
  test('keeps its column on a phone', async ({ page }) => {
    await mockDesktop(page)
    await page.goto(`/s/${FOLDER_SLUG}`)
    await expect(page.locator('h1')).toHaveText('公开的风景')
    await expect(page.locator('.row').first()).toBeVisible()
    await expect(sidebar(page)).toHaveCount(0)
    await expect(rail(page)).toHaveCount(0)
  })

  test('has a column from 700px and a sidebar from 1000px, no rail', async ({
    page,
  }) => {
    const { searches } = await mockDesktop(page)
    await page.setViewportSize({ width: 800, height: 900 })
    await page.goto(`/s/${FOLDER_SLUG}`)
    await expect(page.locator('h1')).toHaveText('公开的风景')
    const column = await page.locator('main.page').boundingBox()
    expect(Math.round(column!.width)).toBe(600)
    await expect(sidebar(page)).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(sidebar(page)).toBeVisible()
    await expect(rail(page)).toHaveCount(0)
    await expect(nav(page)).toHaveCount(0)
    const shared = sidebar(page).getByRole('region', { name: '公开分享' })
    await expect(shared).toContainText('公开的风景')
    await expect(shared).toContainText('128条动态')
    // The folder's list has its own search box; below it, the sidebar's.
    await expect(sidebar(page).getByRole('searchbox')).toHaveCount(0)
    await page.locator('.row').first().locator('.head').click()
    await expect(page.locator('h1')).toHaveText('动态')
    await expect(shared.getByRole('link', { name: '分享首页' })).toBeVisible()
    const box = sidebar(page).getByRole('searchbox', { name: '在分享中搜索' })
    await box.fill('湖')
    await box.press('Enter')
    await expect(page).toHaveURL(
      new RegExp(String.raw`/s/${FOLDER_SLUG}\?q=%E6%B9%96$`),
    )
    await expect.poll(() => searches).toContain('湖')
    expect(await fits(page)).toBe(true)
  })

  test('sums up a shared account without leaving the share', async ({
    page,
  }) => {
    await mockDesktop(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/s/${PROFILE_SLUG}`)
    await expect(page.locator('h1')).toHaveText('账号')
    const shared = sidebar(page).getByRole('region', { name: '公开分享' })
    await expect(shared).toContainText('山野记录')
    await expect(shared).toContainText('@mountain_log')
    const relations = sidebar(page).getByRole('region', { name: '关系网' })
    await expect(relations).toContainText('4,820')
    // The counts are no links into the owner's library, and every link
    // stays within the share.
    await expect(relations.getByRole('link', { name: /粉丝/ })).toHaveCount(0)
    const links = await sidebar(page)
      .locator('a[href^="/"]')
      .evaluateAll((all) => all.map((a) => a.getAttribute('href')))
    expect(links.length).toBeGreaterThan(0)
    for (const href of links) expect(href).toMatch(/^\/s\//)
  })
})

/** The card's corner, by each button's or link's name, left to right. */
const corner = (page: Page) =>
  page
    .locator('.card-actions > *')
    .evaluateAll((items) =>
      items.map(
        (item) => item.getAttribute('aria-label') || item.textContent?.trim(),
      ),
    )

for (const width of [390, 800])
  test(`at ${width}px the card has update and overflow, with public share in its menu`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDesktop(page)
    await page.goto(`/collection/${PROFILE_ID}`)
    await expect.poll(() => corner(page)).toEqual(['更新', '更多操作'])
    // A profile's corner has room for the label even on a phone.
    await expect(
      page
        .locator('.card-actions')
        .getByRole('button', { name: '更新', exact: true })
        .getByText('更新'),
    ).toBeVisible()
    // The account's line under its name opens it on X instead.
    await expect(page.getByRole('link', { name: '打开原文' })).toHaveCount(0)
    await expect(
      page.getByRole('link', { name: 'X @mountain_log' }),
    ).toHaveCount(1)
    await page
      .locator('.card-actions')
      .getByRole('button', { name: '更多操作' })
      .click()
    await expect(
      page.getByRole('menuitem', { name: /^公开分享/ }),
    ).toBeVisible()
  })

test('at 1280px the card has overflow, and the sidebar has update', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockDesktop(page)
  await page.goto(`/collection/${PROFILE_ID}`)
  await expect.poll(() => corner(page)).toEqual(['更多操作'])
  await expect(
    sidebar(page)
      .getByRole('region', { name: '采集信息' })
      .getByRole('button', { name: '更新', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: '打开原文' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'X @mountain_log' })).toHaveCount(
    1,
  )
  await expect(page.getByText('打开原文 ↗')).toHaveCount(0)
})
