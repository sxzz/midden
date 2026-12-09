import { expect, type Locator } from './test'

/**
 * A SegmentedControl shows every label whole: each inside its own segment,
 * no two segments over each other, nothing scrolled out of the row, and
 * only the chosen segment raised. Retried, as the raised background fades
 * in for 120ms after a choice.
 */
export async function expectSegmentsFit(group: Locator) {
  await expect(group).toBeVisible()
  await expect(() => fits(group)).toPass()
}

async function fits(group: Locator) {
  const found = await group.evaluate((el) => {
    const box = (e: Element) => e.getBoundingClientRect()
    const segments = [...el.querySelectorAll('label')].map((label) => {
      const text = label.querySelector('span')!
      const outer = box(label)
      const inner = box(text)
      return {
        name: text.textContent,
        left: outer.left,
        right: outer.right,
        clipped:
          inner.left < outer.left - 0.5 ||
          inner.right > outer.right + 0.5 ||
          text.scrollWidth > text.clientWidth + 0.5,
        raised: getComputedStyle(label).backgroundColor !== 'rgba(0, 0, 0, 0)',
        checked: label.querySelector('input')!.checked,
      }
    })
    return {
      segments,
      scrolls: el.scrollWidth > el.clientWidth + 0.5,
      within:
        box(el).left >= -0.5 &&
        box(el).right <= el.ownerDocument.documentElement.clientWidth + 0.5,
    }
  })
  expect(found.scrolls).toBe(false)
  expect(found.within).toBe(true)
  const { segments } = found
  expect(segments.filter((s) => s.clipped).map((s) => s.name)).toEqual([])
  for (let i = 1; i < segments.length; i++)
    expect(segments[i].left).toBeGreaterThanOrEqual(segments[i - 1].right)
  expect(segments.filter((s) => s.raised).map((s) => s.name)).toEqual(
    segments.filter((s) => s.checked).map((s) => s.name),
  )
}
