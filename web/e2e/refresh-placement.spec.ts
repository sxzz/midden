import { FOLDER_SLUG, mockDesktop, PROFILE_ID } from './desktop-mock'
import { expect, test, type Page } from './test'
import type { Locator } from '@playwright/test'

// Refresh has one place on each page, which it holds from the first paint: the
// toolbar row under the lists' filters and under the capture form, the same on a
// phone and a desktop; on a page with no toolbar (Follows), the header.

const refresh = (page: Page) => page.getByRole('button', { name: '刷新' })
/**
 * Where a button sits in the column, from its top and right edge: the
 * scrollbar a longer page brings moves the column, not what is in it.
 */
const place = (button: Locator) =>
  button.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const column = el.closest('main')!.getBoundingClientRect()
    return {
      top: Math.round(box.top - column.top),
      right: Math.round(column.right - box.right),
    }
  })

for (const width of [390, 1280]) {
  test(`refresh is in the toolbar from the first paint, and stays put (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDesktop(page)
    // The lists and the records answer only once let go.
    let release = () => {}
    let held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/v1\/(collections|captures)(\?|$)/, async (route) => {
      await held
      await route.fallback()
    })
    for (const [address, toolbar, loaded] of [
      ['/', 'main .layout-bar', 'main .row'],
      [
        '/?entity_type=x.profile,instagram.profile,threads.profile,telegram.profile',
        'main .layout-bar',
        'main .row',
      ],
      // The mock has no records: read once the placeholder rows go.
      ['/captures', 'main .toolbar', 'main .toolbar'],
    ] as const) {
      held = new Promise<void>((resolve) => (release = resolve))
      await page.goto(address)
      // Before anything is read: already there, in the row below the tabs.
      const button = page.locator(toolbar).getByRole('button', { name: '刷新' })
      await expect(button, address).toBeVisible()
      await expect(refresh(page)).toHaveCount(1)
      await expect(
        page.locator('.page-tabs').getByRole('button', { name: '刷新' }),
      ).toHaveCount(0)
      const before = await place(button)
      const read = page.waitForResponse(/\/v1\/(collections|captures)(\?|$)/)
      release()
      await read
      await page.locator(loaded).first().waitFor()
      await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
      // Read: the same button, in the same place.
      await expect(refresh(page)).toHaveCount(1)
      expect(await place(button), address).toEqual(before)
    }
    // Follows has no toolbar: refresh is in the header.
    release()
    await page.goto(`/collection/${PROFILE_ID}/history/follows`)
    await expect(
      page.locator('header').getByRole('button', { name: '刷新' }),
    ).toBeVisible()
    // A public folder's list has its toolbar too.
    await page.goto(`/s/${FOLDER_SLUG}`)
    await page.locator('main .row').first().waitFor()
    await expect(refresh(page)).toHaveCount(1)
  })
}

for (const width of [390, 1280]) {
  test(`Library and Captures have their tabs and no title (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDesktop(page)
    for (const [address, tabs, title] of [
      ['/', '类型', '收藏库'],
      ['/captures', '采集', '采集'],
      ['/captures/watches', '采集', '采集'],
    ] as const) {
      await page.goto(address)
      const nav = page.getByRole('navigation', { name: tabs }).first()
      await expect(nav).toBeVisible()
      // Named for screen readers, not shown; no header above the tabs.
      const heading = page.getByRole('heading', { level: 1, name: title })
      await expect(heading).toHaveCount(1)
      expect(
        await heading.evaluate((h) => h.getBoundingClientRect().width),
        address,
      ).toBeLessThanOrEqual(1)
      await expect(page.locator('main > header')).toHaveCount(0)
      expect((await nav.boundingBox())!.y, address).toBeLessThan(2)
    }
    // Show Sensitive Media is in Settings, not by the tabs.
    await page.goto('/')
    await expect(
      page.getByRole('navigation', { name: '类型' }).first(),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: '显示敏感内容' }),
    ).toHaveCount(0)
    // A folder keeps its title.
    await page.goto(`/s/${FOLDER_SLUG}`)
    await expect(page.locator('main h1').first()).toBeVisible()
  })
}
