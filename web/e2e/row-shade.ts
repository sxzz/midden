import type { Page } from './test'

/** A shade narrower than its card, found by `narrowShades`. */
export interface NarrowShade {
  /** What was hovered: its accessible name or its text. */
  hovered: string
  /** The element that took the shade, as `tag.class.class`. */
  shaded: string
  /** How far its edges stop short of the card's inner edges, in px. */
  left: number
  right: number
}

/**
 * Hovers every control inside a card on the page (a rounded box that clips
 * its rows: a ListSection, a sheet, an action menu; or Settings' lists of
 * sections, `.rows`) and reports each shade
 * that appears on a square-cornered box narrower than that card. A row's
 * shade spans its card from edge to edge (UNOCSS.md, States); only a round
 * control (a pill, an icon button, a chip) shades around itself, and tiles
 * side by side (a profile's follows) share the width between them.
 * Whatever takes the shade counts, not only the hovered element: a row
 * shaded through `:has(:hover)` is checked too. `hovered` is how many
 * controls it hovered, so a screen that lost its rows does not pass empty.
 */
export async function narrowShades(
  page: Page,
): Promise<{ hovered: number; narrow: NarrowShade[] }> {
  const count = await page.evaluate(() => {
    // A card clips its rows to its round corners; Settings' lists of
    // sections and entries (`.rows`) have no card, and are their own.
    const cardOf = (el: Element) => {
      for (let up = el.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up)
        if (
          up.classList.contains('rows') ||
          (style.overflowX !== 'visible' && style.borderTopLeftRadius !== '0px')
        )
          return up
      }
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      '[data-shade-probe], [data-shade-card]',
    )) {
      delete el.dataset.shadeProbe
      delete el.dataset.shadeCard
    }
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button, summary, label, [role="button"]',
      ),
    ].filter((el) => {
      if ((el as HTMLButtonElement).disabled || !el.checkVisibility())
        return false
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height) return false
      // Only what the pointer can reach where it is.
      const top = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      )
      const card = cardOf(el)
      // Marked, for the calls below to find it again: the nearest marked
      // box above a control is its card, as no other card is between.
      if (card) card.dataset.shadeCard = ''
      return !!card && !!top && (el === top || el.contains(top))
    })
    controls.forEach((el, i) => (el.dataset.shadeProbe = String(i)))
    return controls.length
  })
  const found: NarrowShade[] = []
  for (let i = 0; i < count; i++) {
    const probe = page.locator(`[data-shade-probe="${i}"]`)
    const box = await probe.boundingBox()
    if (!box) continue
    // Away first, so what is shaded under the pointer is new.
    await page.mouse.move(0, 0)
    await settle(page)
    const before = await probe.evaluate((el) => {
      const card = el.closest('[data-shade-card]')!
      return [card, ...card.querySelectorAll('*')].map(
        (e) => getComputedStyle(e).backgroundColor,
      )
    })
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await settle(page)
    found.push(
      ...(await probe.evaluate((hovered, earlier) => {
        const card = hovered.closest('[data-shade-card]')!
        const inner = card.getBoundingClientRect()
        const left = inner.left + card.clientLeft
        const right = left + card.clientWidth
        const spans = (box: DOMRect) =>
          box.left - left < 0.5 && right - box.right < 0.5
        const all = [card, ...card.querySelectorAll('*')]
        const now = all.map((e) => getComputedStyle(e).backgroundColor)
        const out = []
        for (const [n, el] of all.entries()) {
          if (el === card) continue
          if (now[n] === earlier[n] || now[n] === 'rgba(0, 0, 0, 0)') continue
          // A round control shades around itself.
          if (getComputedStyle(el).borderTopLeftRadius !== '0px') continue
          const box = el.getBoundingClientRect()
          if (spans(box)) continue
          // Tiles side by side, together as wide as the card.
          const row = el.parentElement!
          const tiles = [...row.children].map((t) => t.getBoundingClientRect())
          if (
            tiles.length > 1 &&
            spans(row.getBoundingClientRect()) &&
            tiles.every((t) => t.top === box.top && t.height === box.height) &&
            Math.abs(
              tiles.reduce((sum, t) => sum + t.width, 0) - (right - left),
            ) < 1
          )
            continue
          out.push({
            hovered: (
              hovered.getAttribute('aria-label') ??
              hovered.textContent ??
              ''
            )
              .trim()
              .slice(0, 30),
            shaded: [
              el.tagName.toLowerCase(),
              ...[...el.classList].slice(0, 2),
            ].join('.'),
            left: Math.round(box.left - left),
            right: Math.round(right - box.right),
          })
        }
        return out
      }, before)),
    )
  }
  await page.mouse.move(0, 0)
  return { hovered: count, narrow: found }
}

/** Lets a shade's transition finish. */
function settle(page: Page) {
  return page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    ),
  )
}
