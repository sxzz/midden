import process from 'node:process'
import { mockDesktop } from './desktop-mock'
import { expect, test } from './test'

const id = '22222222-2222-4222-8222-222222222222'
const post = {
  id,
  url: 'https://x.com/synthetic/status/2',
  external_id: '2',
  provider_id: 'x',
  revision_id: 'r',
  text: '一条帖子',
  text_kind: 'plain',
  adapter_version: '1',
  author_name: '作者',
  warnings: [],
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  created_at: '2026-09-29T10:00:00Z',
  storage_bytes: 1000,
  assets: [],
  graph: {
    root: 'post',
    relations: [],
    entities: [
      {
        key: 'post',
        type: 'x.post',
        external_id: '2',
        data: {},
        resource_indices: [],
      },
    ],
  },
}

/** Grouped lists draw hairlines only between rows: a first row that paints a
    separator at its top edge reads as a stray line above the card. */
const firstRowsWithSeparator = () =>
  [...document.querySelectorAll('.section-body')].flatMap((body) => {
    const first = body.firstElementChild
    if (!first) return []
    const atTop = (pseudo: '::before' | '::after') => {
      const style = getComputedStyle(first, pseudo)
      return style.content !== 'none' && style.top === '0px'
    }
    return atTop('::before') || atTop('::after')
      ? [first.className || first.tagName]
      : []
  })

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`first row of a section has no top separator (${scheme}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.route('https://telegram.org/**', (r) =>
        r.fulfill({ body: '' }),
      )
      await page.route('**/v1/**', (r) => {
        const path = new URL(r.request().url()).pathname
        if (path === '/v1/session') return r.fulfill({ json: {} })
        if (path === '/v1/collections')
          return r.fulfill({ json: { items: [post] } })
        if (path === `/v1/collections/${id}`) return r.fulfill({ json: post })
        if (path.endsWith('/availability'))
          return r.fulfill({ json: { available: true } })
        if (path === '/v1/shares') return r.fulfill({ json: [] })
        if (path.endsWith('/annotation'))
          return r.fulfill({ json: { tags: [], note: '' } })
        if (path === '/v1/tags') return r.fulfill({ json: [] })
        if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
        if (path === '/v1/folders') return r.fulfill({ json: [] })
        return r.fulfill({ json: {} })
      })
      await page.goto(`/collection/${id}`)
      const toggle = page.getByRole('button', { name: /我的整理/ })
      await expect(toggle).toBeVisible()
      await toggle.scrollIntoViewIfNeeded()
      if (process.env.SHOTS)
        await page.screenshot({
          path: `${process.env.SHOTS}-${scheme}-${width}.png`,
        })
      // Open from the start; folded, the toggle is the card's only row.
      await expect(page.getByLabel('备注')).toBeVisible()
      expect(await page.evaluate(firstRowsWithSeparator)).toEqual([])
      await toggle.click()
      await expect(page.getByLabel('备注')).toBeHidden()
      expect(await page.evaluate(firstRowsWithSeparator)).toEqual([])
    })
  }
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`the feed's rows have a hairline at each end, lighter than the page only in the dark (${scheme}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await mockDesktop(page)
      await page.goto('/')
      const body = page.locator('.feed .section-body').first()
      await expect(body.locator('.row').first()).toBeVisible()
      if (process.env.SHOTS)
        await page.screenshot({
          path: `${process.env.SHOTS}-feed-${scheme}-${width}.png`,
        })
      const look = await body.evaluate((el) => {
        const style = getComputedStyle(el)
        const probe = document.createElement('i')
        probe.style.color = 'var(--card)'
        el.append(probe)
        const card = getComputedStyle(probe).color
        probe.remove()
        return {
          background: style.backgroundColor,
          card,
          page: getComputedStyle(document.body).backgroundColor,
          top: style.borderTopWidth,
          bottom: style.borderBottomWidth,
        }
      })
      expect(look.background).toBe(look.card)
      // Light is one white surface; the dark's rows are lighter than the page.
      if (scheme === 'light') {
        expect(look.background).toBe('rgb(255, 255, 255)')
        expect(look.page).toBe(look.background)
      } else {
        expect(look.background).not.toBe(look.page)
      }
      expect(look.top).toBe('1px')
      expect(look.bottom).toBe('1px')
    })
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test(`a row takes a subtle shade under a pointer, lighter than the press (${scheme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.emulateMedia({ colorScheme: scheme })
    await mockDesktop(page)
    await page.goto('/')
    const row = page.locator('.feed .row').first()
    await expect(row).toBeVisible()
    const background = () =>
      row.evaluate((el) => getComputedStyle(el).backgroundColor)
    const before = await background()
    await row.locator('.text, .post').first().hover()
    const hovered = await background()
    expect(hovered).not.toBe(before)
    await page.mouse.down()
    const pressed = await background()
    await page.mouse.up({ button: 'left' })
    expect(pressed).not.toBe(hovered)
  })
}

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true })

  test('a tapped row keeps no hover shade', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockDesktop(page)
    await page.goto('/')
    const row = page.locator('.feed .row').first()
    await expect(row).toBeVisible()
    expect(
      await page.evaluate(() => matchMedia('(hover: hover)').matches),
    ).toBe(false)
    const before = await row.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    )
    await row.hover()
    expect(
      await row.evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe(before)
  })
})
