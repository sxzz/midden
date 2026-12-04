import { inlineScriptSources } from '../../scripts/inline-scripts.ts'
import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

// The text size applies when a drag of its slider ends: until then the
// slider stays where it is and as large as it was.

async function open(page: Page) {
  await mockDesktop(page)
  await page.goto('/settings/interface')
  const slider = page.getByRole('slider', { name: '字号' })
  await expect(slider).toHaveValue('6')
  const box = (await slider.boundingBox())!
  // The middle of the knob at a step: it travels the width less its own.
  const knob = box.height * (28 / 44)
  const at = (step: number) => ({
    x: box.x + knob / 2 + ((box.width - knob) * step) / 10,
    y: box.y + box.height / 2,
  })
  return { slider, box, at }
}
const root = (page: Page) => page.locator('html')

test('a mouse drag applies the size on release', async ({ page }) => {
  const { slider, box, at } = await open(page)
  await page.mouse.move(at(6).x, at(6).y)
  await page.mouse.down()
  await page.mouse.move(at(10).x, at(10).y, { steps: 8 })
  await expect(slider).toHaveValue('10')
  await expect(slider).toHaveAttribute('aria-valuetext', '125%')
  await expect(root(page)).toHaveCSS('font-size', '16px')
  expect(await slider.boundingBox()).toEqual(box)
  await page.mouse.up()
  await expect(root(page)).toHaveCSS('font-size', '20px')
  await expect(slider).toHaveValue('10')
})

test('Escape during a drag restores the step', async ({ page }) => {
  const { slider, at } = await open(page)
  await page.mouse.move(at(6).x, at(6).y)
  await page.mouse.down()
  await page.mouse.move(at(2).x, at(2).y, { steps: 4 })
  await expect(slider).toHaveValue('2')
  await page.keyboard.press('Escape')
  await expect(slider).toHaveValue('6')
  await page.mouse.move(at(0).x, at(0).y, { steps: 2 })
  await expect(slider).toHaveValue('6')
  await page.mouse.up()
  await expect(slider).toHaveValue('6')
  await expect(root(page)).toHaveCSS('font-size', '16px')
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true })

  for (const end of ['touchEnd', 'touchCancel'] as const) {
    test(`a drag that ends in ${end}`, async ({ page }) => {
      const { slider, box, at } = await open(page)
      const session = await page.context().newCDPSession(page)
      const touch = (
        type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
        step?: number,
      ) =>
        session.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: step === undefined ? [] : [at(step)],
        })
      await touch('touchStart', 6)
      for (const step of [7, 8, 9, 10]) await touch('touchMove', step)
      await expect(slider).toHaveValue('10')
      await expect(root(page)).toHaveCSS('font-size', '16px')
      expect(await slider.boundingBox()).toEqual(box)
      await touch(end)
      const applied = end === 'touchEnd'
      await expect(root(page)).toHaveCSS('font-size', applied ? '20px' : '16px')
      await expect(slider).toHaveValue(applied ? '10' : '6')
    })
  }
})

// As deployed, under a CSP that allows inline scripts only by their hash
// (scripts/prepare-web-assets.ts). A stored size applied any later than
// index.html's script leaves some container queries answered at 16px.
test.describe('a stored size under the deployed CSP', () => {
  async function serve(page: Page) {
    await page.addInitScript(() =>
      localStorage.setItem('midden.textSize', '20'),
    )
    await mockDesktop(page)
    await page.route(
      (url) => url.pathname === '/',
      async (route) => {
        const response = await route.fetch()
        const inline = inlineScriptSources(await response.text())
        await route.fulfill({
          response,
          headers: {
            ...response.headers(),
            'content-security-policy': `script-src 'self' ${inline.join(' ')}`,
          },
        })
      },
    )
  }

  test('applies before the app’s modules run', async ({ page }) => {
    await serve(page)
    await page.route('**/src/main.ts*', (route) => route.abort())
    await page.goto('/')
    // The property, not the size: in development the stylesheet that reads
    // it comes with those modules.
    await expect(root(page)).toHaveAttribute('style', /--text-scale: 125%/)
  })

  // At 20px the labels start at 1600px: this width has them at 16px only.
  // A scrollbar narrows the root, so the expectation is read from it.
  for (const width of [1560, 1660])
    test(`the rail's labels follow it on every reload (${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await serve(page)
      await page.goto('/')
      const label = page
        .getByRole('banner')
        .getByRole('link', { name: '探索', exact: true })
        .getByText('探索', { exact: true })
      for (let load = 0; load < 6; load++) {
        if (load) await page.reload()
        await expect(page.getByRole('banner')).toBeVisible()
        const wide = await page.evaluate(
          () => document.querySelector('#app')!.clientWidth >= 80 * 20,
        )
        expect(wide).toBe(width > 1600)
        await expect(label).toBeVisible({ visible: wide })
      }
    })
})
