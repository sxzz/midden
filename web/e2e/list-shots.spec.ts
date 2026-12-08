import { mkdirSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { LIST_SCREENS, mockLists, showScreen } from './list-screens'
import { expect, test } from './test'

// Screenshots of every screen with list rows, light and dark, at a phone's
// width: to compare before and after a change to the rows. Off unless
// SHOTS names the directory to write them to. Beside each, a JSON of where
// the rows of each card and open sheet are.
const SHOTS = process.env.SHOTS

test.skip(!SHOTS, 'set SHOTS to a directory to take the screenshots')
test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })

for (const screen of LIST_SCREENS)
  for (const scheme of ['light', 'dark'] as const)
    test(`${screen.name} (${scheme})`, async ({ page }) => {
      mkdirSync(SHOTS!, { recursive: true })
      await page.emulateMedia({ colorScheme: scheme })
      // The reader's choice (theme.ts), so the page does not follow the system's.
      await page.addInitScript(
        (value) => localStorage.setItem('midden.theme', value),
        scheme,
      )
      await mockLists(page)
      await showScreen(page, screen)
      await expect(page.locator('html')).toHaveClass(
        scheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/,
      )
      const file = `${SHOTS}/${screen.name}-${scheme}`
      // A sheet covers the window: the page under it, scrolled, shows nothing more.
      await page.screenshot({ path: `${file}.png`, fullPage: !screen.card })
      if (scheme === 'dark') return
      const cards = await page.evaluate(() => {
        const box = (el: Element) => {
          const r = el.getBoundingClientRect()
          return {
            x: Math.round(r.x),
            y: Math.round(r.y + scrollY),
            width: Math.round(r.width),
            height: Math.round(r.height),
          }
        }
        return [
          ...document.querySelectorAll('.section-body, dialog[open]'),
        ].map((card) => ({
          card: card.matches('dialog')
            ? `dialog ${card.getAttribute('aria-label') ?? ''}`.trim()
            : (card
                .closest('section')
                ?.querySelector('.section-title')
                ?.textContent?.trim() ?? '.section-body'),
          box: box(card),
          rows: [...card.querySelectorAll(':scope > *, .rows > *, li')]
            .filter((row) => row.getBoundingClientRect().height > 0)
            .map((row) => ({
              text: row.textContent
                ?.trim()
                .replaceAll(/\s+/g, ' ')
                .slice(0, 40),
              ...box(row),
            })),
        }))
      })
      writeFileSync(`${file}.json`, `${JSON.stringify(cards, null, 2)}\n`)
    })
