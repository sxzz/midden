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
      expect(
        page
          .getByRole('dialog', { name: '采集账号' })
          .getByRole('heading', { name: 'X', exact: true }),
      ).toBeVisible(),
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
    await expect(
      dialog.getByRole('heading', { name: 'X', exact: true }),
    ).toBeVisible()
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

const RECORD = {
  id: '11111111-1111-4111-8111-111111111111',
  job_id: 'job',
  collection_id: '44444444-4444-4444-8444-444444444444',
  saved: true,
  url: 'https://x.com/fixture/status/1',
  input: 'https://x.com/fixture/status/1',
  platform: 'x',
  kind: 'post',
  state: 'succeeded',
  media: { total: 0, ready: 0, failed: 0 },
  created_at: '2026-10-14T08:00:00Z',
  done: true,
}

// The ring is read where it is drawn: a card at the top of the settings
// column meets its sticky header, which once covered a ring outside it.
for (const width of [390, 1280]) {
  for (const [name, path] of [
    ['settings', '/settings/account'],
    ['the capture page', '/captures'],
  ] as const) {
    test(`every card of ${name} has its top edge in light (${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: 'light' })
      await mockDesktop(page)
      // One record, for the card under the form.
      await page.route(/\/v1\/captures(\?|$)/, (r) =>
        r.fulfill({ json: { items: [RECORD] } }),
      )
      await page.goto(path)
      const cards = page.locator('.section-body.card:visible')
      await expect(cards.first()).toBeVisible()
      if (path === '/captures') await expect(cards.nth(1)).toBeVisible()
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded()
        const box = (await card.boundingBox())!
        // The card's first row of device pixels, and the page above it.
        const x = box.x + box.width / 2
        const edge = await pixel(page, x, Math.round(box.y))
        expect(edge[0]).toBeLessThan(240)
      }
    })
  }
}
