import { mockDesktop, PROFILE_ID } from './desktop-mock'
import { expect, test } from './test'

// A page's action rows (ListButton) are in the text colour, as the rows of
// settings and of the sheets are (settings-split.spec.ts, accounts.spec.ts):
// what a row does is not said by colour. Only a row that deletes is red,
// and only a link to another site is blue.
test.use({ viewport: { width: 430, height: 900 } })

test("an account page's action rows are in the text colour", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('midden.theme', 'light'))
  await mockDesktop(page)
  await page.goto(`/collection/${PROFILE_ID}`)
  await expect(page.locator('.row', { hasText: '定期更新' })).toBeVisible()
  await expect(page.locator('.row', { hasText: '关系图谱' })).toBeVisible()
  const colours = await page.evaluate(() => {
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
      text: channels(document.documentElement),
      rows: [...document.querySelectorAll('main .row')]
        .filter((row) => row.querySelector('.label'))
        .map((row) => ({
          label: row.querySelector('.label')!.firstChild!.textContent!.trim(),
          // Another site's row is a link, and stays in the link colour.
          external: row.matches('a[target="_blank"]'),
          colour: channels(row.querySelector('.label')!),
        })),
    }
  })
  const labels = colours.rows.map((row) => row.label)
  expect(labels).toEqual(
    expect.arrayContaining(['定期更新', '历史', '关系图谱']),
  )
  for (const { label, external, colour } of colours.rows) {
    if (external) continue
    colour.forEach((v, i) => expect(v, label).toBeCloseTo(colours.text[i]!, 2))
  }
})
