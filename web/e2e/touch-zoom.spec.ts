import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

// A phone: touch input and a coarse pointer, as iOS reports.
test.use({ hasTouch: true, isMobile: true })

test.beforeEach(async ({ page }) => {
  await page.route('**/v1/**', (r) =>
    r.fulfill({ json: { items: [], count: 0, types: {} } }),
  )
})

test('fields are at least 16px on a touch screen, so focusing one never zooms', async ({
  page,
}) => {
  const smallest = () =>
    page
      .locator('input, textarea, select')
      .evaluateAll((fields) =>
        fields
          .filter(
            (field) =>
              !['checkbox', 'radio', 'range', 'hidden'].includes(
                (field as HTMLInputElement).type,
              ),
          )
          .map((field) =>
            Number(getComputedStyle(field).fontSize.replace('px', '')),
          ),
      )
  await page.goto('/')
  await page.getByRole('button', { name: '筛选' }).click()
  const library = await smallest()
  expect(library.length).toBeGreaterThan(1)
  expect(Math.min(...library)).toBeGreaterThanOrEqual(16)
  await page.goto('/captures')
  await expect(page.getByLabel('链接或用户名', { exact: true })).toBeVisible()
  const captures = await smallest()
  expect(captures.length).toBeGreaterThan(0)
  expect(Math.min(...captures)).toBeGreaterThanOrEqual(16)
  // Focusing a field leaves the page at its own scale.
  await page.getByLabel('链接或用户名', { exact: true }).focus()
  expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1)
})

/** Elements a pinch or a double tap could still zoom the page on, outside the
 * media viewer: touch-action is not inherited, and the root's stops at the
 * nearest scroll container. */
const zoomable = (page: Page, within = 'body') =>
  page.locator(within).evaluate((root) =>
    [root, ...root.querySelectorAll('*')]
      .filter((el) => !el.closest('dialog.viewer'))
      .filter((el) =>
        /auto|manipulation|pinch-zoom/.test(getComputedStyle(el).touchAction),
      )
      .map((el) => `${el.tagName.toLowerCase()}.${el.classList[0] ?? ''}`),
  )

test('the page zooms by neither a pinch nor a double tap, inside scroll containers and sheets too', async ({
  page,
}) => {
  await mockDesktop(page)
  await page.goto('/')
  expect(
    await page.evaluate(
      () => getComputedStyle(document.documentElement).touchAction,
    ),
  ).toBe('pan-x pan-y')
  await expect(page.locator('main').first()).toBeVisible()
  expect(await zoomable(page)).toEqual([])
  // No viewport limit outside Telegram (host.ts): touch-action does it.
  await expect(page.locator('meta[name=viewport]')).toHaveAttribute(
    'content',
    'width=device-width, initial-scale=1, viewport-fit=cover',
  )
  // Safari's pinch gesture (a Mac's trackpad) is cancelled too.
  expect(
    await page.evaluate(() => {
      const event = new Event('gesturestart', {
        bubbles: true,
        cancelable: true,
      })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    }),
  ).toBe(true)
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: '设置' }).first(),
  ).toBeVisible()
  expect(await zoomable(page)).toEqual([])
  // A sheet's content is a scroll container in the top layer.
  await page.goto('/captures?dialog=accounts')
  const sheet = page.getByRole('dialog', { name: '采集账号' })
  await expect(
    sheet.getByRole('heading', { name: 'X', exact: true }),
  ).toBeVisible()
  expect(await zoomable(page, 'dialog[open]')).toEqual([])
  const touchAction = (selector: string) =>
    sheet
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).touchAction)
  // The card's own rules still win over the global one.
  expect(await touchAction('.sheet-head')).toBe('none')
  expect(await touchAction('.sheet-panel')).toBe('pan-x')
  expect(await touchAction('.sheet-body')).toBe('pan-x pan-y')
})
