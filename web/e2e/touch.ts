import { expect, type Page } from '@playwright/test'

export async function swipeImage(page: Page) {
  await expect(page.locator('.pswp')).toHaveCSS('opacity', '1')
  const client = await page.context().newCDPSession(page)
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 320, y: 350 }],
    })
    for (const x of [290, 250, 200, 150, 100, 60]) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: 350 }],
      })
      await page.waitForTimeout(20) // Allow the library's gesture animation frame.
    }
    // The image follows the finger before release, rather than jumping afterward.
    await expect
      .poll(() =>
        page
          .locator('.pswp__container')
          .evaluate(
            (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41,
          ),
      )
      .toBeLessThan(-100)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
  } finally {
    await client.detach()
  }
}

type Point = { x: number; y: number }

/**
 * One finger from `from` to `to` in `steps` moves, a frame apart, as a hand
 * would; `from` alone is a tap. `held` runs before the finger lifts.
 */
export async function touchDrag(
  page: Page,
  from: Point,
  to: Point = from,
  steps = 8,
  held?: () => Promise<void>,
) {
  const client = await page.context().newCDPSession(page)
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [from],
    })
    if (to.x !== from.x || to.y !== from.y)
      for (let step = 1; step <= steps; step++) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            {
              x: from.x + ((to.x - from.x) * step) / steps,
              y: from.y + ((to.y - from.y) * step) / steps,
            },
          ],
        })
        await page.waitForTimeout(20) // Allow the library's gesture frame.
      }
    await held?.()
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
  } finally {
    await client.detach()
  }
}
