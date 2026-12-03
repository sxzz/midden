import { mockDesktop } from './desktop-mock'
import { pixel } from './pixel'
import { expect, test, type Page } from './test'

// Light and dark differ only in colour: every card, group and row of a
// screen has the same place, size, corners and padding in both. A rule
// that changed a shape for one theme (light's groups were once flat lists
// from edge to edge) shows up here as a box that moved.

/** What a screen's cards and rows look like, colours aside. */
const shapes = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return {
        box: [box.x, box.y, box.width, box.height].map(Math.round),
        radius: style.borderRadius,
        padding: style.padding,
        border: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ],
      }
    }),
  )

interface Screen {
  name: string
  path: string
  /** What the screen is ready with. */
  ready: (page: Page) => Promise<void>
  /** Its cards, groups and rows. */
  selector: string
  /** Opens the part to compare, once loaded. */
  open?: (page: Page) => Promise<void>
}

const CARDS = '.section-body, .section-body > *'
const screens: Screen[] = [
  {
    name: 'the capture form and records',
    path: '/captures',
    ready: (page) =>
      expect(page.getByLabel('链接或用户名', { exact: true })).toBeVisible(),
    selector: `${CARDS}, textarea, .capture-options`,
  },
  {
    name: 'Capture Accounts',
    path: '/captures?dialog=accounts',
    ready: (page) =>
      expect(page.getByRole('dialog', { name: '采集账号' })).toContainText(
        'X 采集来源',
      ),
    selector: `dialog[open], dialog[open] :is(${CARDS})`,
  },
  {
    name: 'settings',
    path: '/settings/interface',
    ready: (page) => expect(page.getByRole('slider').first()).toBeVisible(),
    selector: CARDS,
  },
  {
    name: 'the filter panel',
    path: '/',
    ready: (page) => expect(page.locator('.row').first()).toBeVisible(),
    open: async (page) => {
      // On a phone a panel under its toggle (kept open across a reload);
      // beside the sidebar, the sidebar's card.
      const toggle = page.getByRole('button', { name: '筛选', exact: true })
      if (
        (await toggle.isVisible()) &&
        (await toggle.getAttribute('aria-expanded')) !== 'true'
      )
        await toggle.click()
      await expect(
        page.locator('.panel:visible, .filter-card:visible').first(),
      ).toBeVisible()
    },
    selector: '.panel, .panel > *, .filter-card, .filter-card > *',
  },
]

for (const width of [390, 1280]) {
  for (const screen of screens) {
    test(`${screen.name} has the same shapes in light and dark (${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockDesktop(page)
      const measure = async (scheme: 'light' | 'dark') => {
        await page.emulateMedia({ colorScheme: scheme })
        await page.goto(screen.path)
        await expect(page.locator('html')).toHaveClass(
          scheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/,
        )
        await screen.ready(page)
        await screen.open?.(page)
        // Sheets slide in: measure where they come to rest.
        await page.evaluate(() =>
          Promise.all(document.getAnimations().map((a) => a.finished)),
        )
        return shapes(page, screen.selector)
      }
      const light = await measure('light')
      expect(light.length).toBeGreaterThan(1)
      expect(await measure('dark')).toEqual(light)
    })
  }
}

for (const width of [390, 1280]) {
  test(`a sheet's groups stand apart from the sheet in light too (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: 'light' })
    await mockDesktop(page)
    await page.goto('/captures?dialog=accounts')
    const dialog = page.getByRole('dialog', { name: '采集账号' })
    await expect(dialog).toContainText('X 采集来源')
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((a) => a.finished)),
    )
    const group = (await dialog.locator('.section-body').first().boundingBox())!
    // Drawn colours (the tokens mix in different colour spaces): inside the
    // first group, before its rows' text, and beside it, in the sheet's
    // margin. The page behind stays white.
    const y = group.y + group.height / 2
    const inside = await pixel(page, group.x + 6, y)
    const beside = await pixel(page, group.x - 6, y)
    expect(inside).toEqual([255, 255, 255])
    expect(beside).toEqual([242, 242, 247])
    expect(
      await page.evaluate(
        () => getComputedStyle(document.body).backgroundColor,
      ),
    ).toBe('rgb(255, 255, 255)')
  })
}

for (const scheme of ['light', 'dark'] as const) {
  test(`a text field in a card is filled, as in the other theme (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await mockDesktop(page)
    await page.goto('/captures')
    const field = page.getByLabel('链接或用户名', { exact: true })
    await expect(field).toBeVisible()
    const box = (await field.boundingBox())!
    const x = box.x + box.width / 2
    // Below its one line of placeholder, and in the card's margin above it.
    const inside = await pixel(page, x, box.y + box.height - 12)
    const card = await pixel(page, x, box.y - 6)
    // The fill, a shade off the card: darker in light, lighter in the dark.
    const lighter = inside[0] > card[0]
    expect(inside).not.toEqual(card)
    expect(lighter).toBe(scheme === 'dark')
  })
}
