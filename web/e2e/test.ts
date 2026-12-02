import process from 'node:process'
import { test as base, expect, type Page } from '@playwright/test'

export { expect, type Page }

/**
 * A Chromium already running, reached over CDP at `E2E_CDP`
 * (`http://localhost:9222`), when Playwright's own cannot start here. Tests
 * get contexts of their own in it, and leave it running. Off unless set.
 */
const CDP = process.env.E2E_CDP

/**
 * Playwright's test, failing any test during which a page threw an uncaught
 * error. Otherwise a mock that lacks a field the app reads breaks the page
 * where no assertion looks, and the test still passes.
 */
export const test = base.extend<{
  pageErrors: Error[]
  /**
   * The filters' mode the browser starts with (filter-mode.ts). The specs
   * were written for the advanced one, with its query box and summary; a
   * spec of the basic mode says so with `test.use({ filterMode: 'basic' })`.
   * Set once per context, so a mode chosen in a test lasts across reloads.
   */
  filterMode: 'basic' | 'advanced'
}>({
  filterMode: ['advanced', { option: true }],
  context: async ({ context, filterMode }, use) => {
    if (filterMode === 'advanced')
      await context.addInitScript(() => {
        // Pages without storage (about:blank, other origins) have no mode.
        try {
          if (localStorage.getItem('e2e.filterMode')) return
          localStorage.setItem('e2e.filterMode', '1')
          localStorage.setItem('midden.filterMode', 'advanced')
        } catch {}
      })
    await use(context)
  },
  ...(CDP
    ? {
        browser: [
          async ({ playwright }, use) => {
            const browser = await playwright.chromium.connectOverCDP(CDP)
            await use(browser)
            // Disconnects, closing only the contexts the tests made.
            await browser.close()
          },
          { scope: 'worker' },
        ],
      }
    : {}),
  pageErrors: [
    async ({ context }, use) => {
      const errors: Error[] = []
      const watch = (page: Page) =>
        page.on('pageerror', (error) => errors.push(error))
      context.pages().forEach(watch)
      context.on('page', watch)
      await use(errors)
      expect(
        errors.map((error) => error.stack ?? error.message),
        'uncaught errors in the page',
      ).toEqual([])
    },
    { auto: true },
  ],
})

/** An icon, as presetIcons draws it (`i-lucide-*`, `i-midden-*`): a masked span. */
export const ICON = '[class^="i-"], [class*=" i-"]'
