import { mockDesktop, POST_ID, PROFILE_ID, PROFILE_SLUG } from './desktop-mock'
import { expect, test, type Locator } from './test'

// Every author and account says which platform it is on: a logo after
// its handle, and on a profile's page a line naming the kind of account,
// linking to it there.

/** The box of each, read in one frame. */
const boxes = (locators: Locator[]) =>
  Promise.all(locators.map(async (l) => (await l.boundingBox())!))

for (const width of [390, 1280])
  test(`at ${width}px a row's and a card's handle end with the platform's logo`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockDesktop(page)
    await page.goto('/')
    const row = page.locator('.row').first()
    const handle = row.locator('.handle')
    await expect(handle).toHaveText('@mountain_log')
    const icon = handle.getByRole('img', { name: 'X' })
    await expect(icon).toHaveAttribute('title', 'X')
    // In the handle's colour and size, on its line.
    const [color, iconColor] = await Promise.all([
      handle.evaluate((el) => getComputedStyle(el).color),
      icon.evaluate((el) => getComputedStyle(el).backgroundColor),
    ])
    expect(iconColor).toBe(color)
    const [line, text, mark] = await boxes([
      handle,
      handle.getByText('@mountain_log'),
      icon,
    ])
    expect(mark!.width).toBeCloseTo(13, 0)
    expect(mark!.height).toBeCloseTo(13, 0)
    // Just after the text: 0.25em, about 3.3px at 13px.
    expect(mark!.x - (text!.x + text!.width)).toBeCloseTo(3.25, 0)
    expect(mark!.x + mark!.width).toBeCloseTo(line!.x + line!.width, 0)
    expect(mark!.y).toBeGreaterThanOrEqual(line!.y)
    expect(mark!.y + mark!.height).toBeLessThanOrEqual(line!.y + line!.height)

    await page.goto(`/collection/${POST_ID}`)
    const card = page.locator('.post .author')
    await expect(card.locator('.handle')).toHaveText('@mountain_log')
    await expect(
      card.locator('.handle').getByRole('img', { name: 'X' }),
    ).toBeVisible()
  })

for (const width of [390, 1280])
  test(`at ${width}px a profile has X's logo and its handle under its name, on one line, linking to it on X`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(() => localStorage.setItem('midden.theme', 'dark'))
    await mockDesktop(page)
    for (const path of [`/collection/${PROFILE_ID}`, `/s/${PROFILE_SLUG}`]) {
      await page.goto(path)
      const header = page.locator('.post .author')
      const line = header.getByRole('link', { name: 'X @mountain_log' })
      await expect(line).toHaveText('@mountain_log↗')
      await expect(line).toHaveAttribute('href', 'https://x.com/mountain_log')
      await expect(line).toHaveAttribute('target', '_blank')
      // Its logo names the platform, which the text no longer does.
      await expect(line.getByRole('img', { name: 'X' })).toBeVisible()
      // One line beside the card's buttons (update with its label), also
      // in dark, whose card is inset and narrower.
      const oneLine = await line.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const tops = [...range.getClientRects()].map((rect) => rect.top)
        // The logo sits a little lower than the text, never a line lower.
        return Math.max(...tops) - Math.min(...tops) < 8
      })
      expect(oneLine).toBe(true)
      // Under the name, and the only handle on the card.
      const [name, under] = await boxes([header.locator('.name'), line])
      expect(under!.y).toBeGreaterThanOrEqual(name!.y + name!.height - 1)
      await expect(header.locator('.handle')).toHaveCount(0)
      await expect(page.getByRole('link', { name: '打开原文' })).toHaveCount(0)
    }
  })

test("a list of one platform's only leaves out each row's platform", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockDesktop(page)
  const handle = page.locator('.row').first().locator('.handle')
  await page.goto(`/?q=${encodeURIComponent('platform:x')}`)
  await expect(handle).toHaveText('@mountain_log')
  await expect(handle.getByRole('img')).toHaveCount(0)
  // Several platforms: every row says its own.
  await page.goto(
    `/?q=${encodeURIComponent('platform:x OR platform:telegram')}`,
  )
  await expect(handle.getByRole('img', { name: 'X' })).toBeVisible()
  // The post's own page keeps it, whatever list it was opened from.
  await page.goto(`/collection/${POST_ID}`)
  await expect(
    page.locator('.post .author .handle').getByRole('img', { name: 'X' }),
  ).toBeVisible()
})
