import { mockDesktop, PROFILE_ID } from './desktop-mock'
import { expect, test } from './test'

// Every clickable row of a list shades under a hovering pointer (UNOCSS.md,
// States): a link or button that is a row of a grouped section
// (ListSection), of Settings' list of sections or of a sidebar box.
// The row of the page shown is shaded already. Reduced motion makes the
// shade immediate.
test.use({
  viewport: { width: 1280, height: 900 },
  reducedMotion: 'reduce',
})

const ROWS = [
  '.section-body > :is(a[href], button)',
  '.rows > :is(a[href], button)',
  '.aside-box :is(.aside-row, .aside-more)',
].join(', ')

const SCREENS = [
  '/',
  `/collection/${PROFILE_ID}`,
  '/captures',
  '/settings',
  '/settings/admin',
  '/settings/interface',
  '/settings/about',
]

test('every clickable list row shades under the pointer', async ({ page }) => {
  await mockDesktop(page)
  const flat: string[] = []
  let checked = 0
  for (const path of SCREENS) {
    await page.goto(path)
    await expect(page.locator('main.page'), path).toBeVisible()
    await page.waitForLoadState('networkidle')
    const rows = page.locator(ROWS)
    for (let i = 0, n = await rows.count(); i < n; i++) {
      const row = rows.nth(i)
      if (
        !(await row.isVisible()) ||
        (await row.isDisabled()) ||
        (await row.getAttribute('aria-current'))
      )
        continue
      const background = () =>
        row.evaluate((el) => getComputedStyle(el).backgroundColor)
      await page.mouse.move(0, 0)
      const before = await background()
      await row.hover()
      const after = await background()
      checked++
      if (after === before)
        flat.push(`${path}: ${(await row.textContent())?.trim().slice(0, 30)}`)
    }
  }
  expect(checked).toBeGreaterThan(10)
  expect(flat).toEqual([])
})
