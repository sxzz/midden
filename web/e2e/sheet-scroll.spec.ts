import process from 'node:process'
import { devices } from '@playwright/test'
import { folders, mockDesktop } from './desktop-mock'
import { expect, test, type Locator, type Page } from './test'
import { touchDrag } from './touch'

// On a phone a sheet is one of two (SheetDialog): a card with content to
// work with, rising from the bottom edge, with a ✕ and swiped down to
// close; or an action sheet for a plain confirmation, a little above the
// bottom with Cancel under it. The page behind stays where it was scrolled.
// On a touch phone in Chromium; with E2E_WEBKIT=1 in an iPhone's WebKit,
// which needs the system libraries Playwright's WebKit asks for (and has no
// CDP for the swipes).
const { defaultBrowserType: _, ...iPhone } = devices['iPhone 13']
test.use(
  process.env.E2E_WEBKIT
    ? { ...iPhone, browserName: 'webkit', channel: undefined }
    : { viewport: iPhone.viewport, hasTouch: true, isMobile: true },
)

async function openTagEdit(page: Page) {
  await mockDesktop(page)
  await page.route('**/v1/tags', (r) =>
    r.fulfill({
      json: [
        { id: 't1', name: '旅行' },
        { id: 't2', name: '猫' },
      ],
    }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const chip = page.getByRole('button', { name: '编辑标签「猫」' })
  await expect(chip).toBeVisible()
  // Scrolled so that the chip is still in view, well below the top.
  const { y } = (await chip.boundingBox())!
  await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), y - 120)
  const scrolled = await page.evaluate(() => scrollY)
  expect(scrolled).toBeGreaterThan(0)
  return {
    chip,
    scrolled,
    sheet: page.getByRole('dialog', { name: '编辑标签' }),
  }
}

/** The card: the screen's width, down to its bottom edge, still. */
async function expectCard(page: Page, sheet: Locator) {
  await expect(sheet).toBeVisible()
  await expect(sheet).toHaveClass(/sheet-card/)
  await expect
    .poll(() => sheet.evaluate((el) => el.getAnimations().length))
    .toBe(0)
  const viewport = page.viewportSize()!
  const box = (await sheet.boundingBox())!
  expect(Math.round(box.x)).toBe(0)
  expect(Math.round(box.width)).toBe(viewport.width)
  expect(Math.round(box.y + box.height)).toBe(viewport.height)
  await expect(sheet.getByRole('button', { name: '关闭' })).toBeVisible()
  await expect(sheet.getByRole('button', { name: '取消' })).toHaveCount(0)
  await expect(sheet.locator('.sheet-grabber').first()).toBeVisible()
}

/** One finger down from the sheet's title. */
async function swipeDown(page: Page, sheet: Locator, distance: number) {
  const title = (await sheet.locator('.sheet-title').first().boundingBox())!
  const from = { x: title.x + title.width / 2, y: title.y + title.height / 2 }
  await touchDrag(page, from, { x: from.x, y: from.y + distance })
}

test('editing a tag is a card from the bottom, closed by ✕, and the list stays where it was scrolled', async ({
  page,
}) => {
  const { chip, scrolled, sheet } = await openTagEdit(page)
  await chip.tap()
  await expectCard(page, sheet)
  const field = sheet.getByRole('textbox')
  await field.tap()
  await expect(field).toBeFocused()
  await field.fill('小猫')
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  await sheet.getByRole('button', { name: '关闭' }).tap()
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
})

/** Whether the window may scroll: not while a sheet is open. */
const rootOverflow = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).overflowY)

/**
 * Tries to scroll the page behind every way a reader would, a finger on the
 * dim and a wheel, and checks it stayed at `scrolled`.
 */
async function expectHeld(page: Page, scrolled: number) {
  expect(await rootOverflow(page)).toBe('hidden')
  if (!process.env.E2E_WEBKIT) {
    // On the dim above the sheet, upward and downward.
    await touchDrag(page, { x: 200, y: 60 }, { x: 200, y: 20 })
    await touchDrag(page, { x: 200, y: 20 }, { x: 200, y: 120 })
  }
  await page.mouse.move(200, 40)
  await page.mouse.wheel(0, 400)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
}

test('the page behind holds still under a card, an action sheet over it and an action menu, until the last closes', async ({
  page,
}) => {
  const { chip, scrolled, sheet } = await openTagEdit(page)
  expect(await rootOverflow(page)).not.toBe('hidden')
  // Sticky bars keep their place behind the dim.
  const sticky = page.locator('.page-tabs, [data-page-head]').first()
  const bar = await sticky.boundingBox()
  await chip.tap()
  await expectCard(page, sheet)
  await expectHeld(page, scrolled)
  if (bar) expect(await sticky.boundingBox()).toEqual(bar)
  // An action sheet over the card: still held, and after it closes too,
  // while the card is open.
  await sheet.getByRole('button', { name: '删除标签' }).tap()
  const confirm = page.getByRole('dialog', { name: /删除标签「猫」/ })
  await expect(confirm).toBeVisible()
  await expectHeld(page, scrolled)
  await confirm.getByRole('button', { name: '取消' }).tap()
  await expect(confirm).toBeHidden()
  await expect(sheet).toBeVisible()
  await expectHeld(page, scrolled)
  await sheet.getByRole('button', { name: '关闭' }).tap()
  await expect(sheet).toBeHidden()
  expect(await rootOverflow(page)).not.toBe('hidden')
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  // A row's ⋯ by touch is an action sheet too.
  await page.getByRole('button', { name: '完成' }).first().tap()
  await page.getByRole('button', { name: /^筛选/ }).tap()
  // The last row's, so the page has to scroll to reach it, however tall
  // the rows above are.
  const more = page.getByRole('button', { name: '更多操作' }).last()
  await more.tap()
  const menu = page.locator('dialog.sheet[open]')
  await expect(menu).toBeVisible()
  const at = await page.evaluate(() => scrollY)
  expect(at).toBeGreaterThan(0)
  await expectHeld(page, at)
  await menu.getByRole('button', { name: '取消' }).tap()
  await expect(menu).toBeHidden()
  expect(await rootOverflow(page)).not.toBe('hidden')
  expect(await page.evaluate(() => scrollY)).toBe(at)
})

test('a card follows a swipe down, springs back from a short one and closes from a long one', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
  const { chip, scrolled, sheet } = await openTagEdit(page)
  await chip.tap()
  await expectCard(page, sheet)
  const top = (await sheet.boundingBox())!.y
  await swipeDown(page, sheet, 30)
  await expect(sheet).toBeVisible()
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(top)
  await swipeDown(page, sheet, 300)
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  // With an unsaved edit it resists and stays.
  await chip.tap()
  await expectCard(page, sheet)
  await sheet.getByRole('textbox').fill('小猫')
  await swipeDown(page, sheet, 300)
  await expect(sheet).toBeVisible()
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(top)
})

test('a card pulled up stretches less and less with its colour under it, and springs back without closing', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
  const { chip, scrolled, sheet } = await openTagEdit(page)
  await chip.tap()
  await expectCard(page, sheet)
  const top = (await sheet.boundingBox())!.y
  // The card's colour runs on below its bottom edge.
  const skirt = await sheet.evaluate((el) => {
    const after = getComputedStyle(el, '::after')
    const px = (value: string) => Number(value.replace('px', ''))
    return {
      top: px(after.top),
      height: px(after.height),
      colour: after.backgroundColor,
      card: getComputedStyle(el).backgroundColor,
      bottom: el.getBoundingClientRect().height,
    }
  })
  expect(skirt.top).toBeCloseTo(skirt.bottom, 1)
  expect(skirt.height).toBeGreaterThan(400)
  expect(skirt.colour).toBe(skirt.card)
  const title = (await sheet.locator('.sheet-title').boundingBox())!
  const from = { x: title.x + title.width / 2, y: title.y + title.height / 2 }
  for (const distance of [200, 400]) {
    let stretched = 0
    await touchDrag(
      page,
      from,
      { x: from.x, y: from.y - distance },
      8,
      async () => {
        stretched = top - (await sheet.boundingBox())!.y
      },
    )
    // Up, by much less than the finger went.
    expect(stretched).toBeGreaterThan(20)
    expect(stretched).toBeLessThan(distance * 0.55)
    await expect(sheet).toBeVisible()
    await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(top)
  }
  // Down still closes it.
  await swipeDown(page, sheet, 300)
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
})

/** Each `transition` the card is given inline, from now on. */
async function recordTransitions(sheet: Locator) {
  await sheet.evaluate((el: HTMLElement) => {
    const seen: string[] = []
    Object.assign(globalThis, { seen })
    new MutationObserver(() => {
      if (el.style.transition) seen.push(el.style.transition)
    }).observe(el, { attributes: true, attributeFilter: ['style'] })
  })
  return () =>
    sheet
      .page()
      .evaluate(() => (globalThis as unknown as { seen: string[] }).seen)
}
/** How long the last of `transitions` slides the card, in ms. */
function lastDuration(transitions: string[]) {
  const last = transitions.at(-1) ?? ''
  // The browser writes the points back with their percentages.
  expect(last).toMatch(/^translate [\d.]+ms linear\(0 0%, /)
  return Number(/translate ([\d.]+)ms/.exec(last)![1])
}

test('a card let go carries on at its speed: a flick slides out sooner than a slow pull', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
  const { chip, sheet } = await openTagEdit(page)
  const title = () => sheet.locator('.sheet-title').first().boundingBox()
  const slideOut = async (steps: number) => {
    await chip.tap()
    await expectCard(page, sheet)
    const seen = await recordTransitions(sheet)
    const box = (await title())!
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await touchDrag(page, from, { x: from.x, y: from.y + 150 }, steps)
    await expect(sheet).toBeHidden()
    return lastDuration(await seen())
  }
  // 150px in 4 moves (about 2px/ms), then in 30 (about 0.25px/ms).
  const flicked = await slideOut(4)
  const pulled = await slideOut(30)
  expect(flicked).toBeLessThan(pulled)
  expect(pulled).toBeLessThanOrEqual(260)
  // A short one springs back, by a traced spring too.
  await chip.tap()
  await expectCard(page, sheet)
  const top = (await sheet.boundingBox())!.y
  const seen = await recordTransitions(sheet)
  await swipeDown(page, sheet, 30)
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBe(top)
  expect(lastDuration(await seen())).toBeGreaterThan(80)
  // Its own transition again once back, for the keyboard.
  await expect.poll(() => sheet.evaluate((el) => el.style.transition)).toBe('')
})

test('a card caught as it rises stops under the finger, then goes on to its place', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The touches go through CDP.')
  const { chip, sheet } = await openTagEdit(page)
  // Where the card is as the finger lands, and just after.
  await page.evaluate(() => {
    const at: number[] = []
    Object.assign(globalThis, { at })
    addEventListener(
      'touchstart',
      () => {
        const card = document.querySelector('dialog.sheet-card[open]')
        if (!card) return
        at.push(card.getBoundingClientRect().top)
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            at.push(card.getBoundingClientRect().top),
          ),
        )
      },
      { capture: true },
    )
  })
  const client = await page.context().newCDPSession(page)
  try {
    // A tenth of the speed, so the finger surely lands on the way up.
    await client.send('Animation.enable')
    await client.send('Animation.setPlaybackRate', { playbackRate: 0.1 })
    await chip.tap()
    await expect(sheet).toBeVisible()
    const viewport = page.viewportSize()!
    // On the screen, and still well below where it goes.
    const head = sheet.locator('.sheet-head')
    await expect
      .poll(async () => (await head.boundingBox())!.y)
      .toBeLessThan(viewport.height - 100)
    const box = (await head.boundingBox())!
    expect(box.y).toBeGreaterThan(viewport.height / 2)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + 12 }],
    })
    await page.waitForTimeout(150)
    const [landed, after] = await page.evaluate(
      () => (globalThis as unknown as { at: number[] }).at,
    )
    // Still on its way, and held where it was.
    expect(landed!).toBeGreaterThan(viewport.height / 2)
    expect(Math.abs(after! - landed!)).toBeLessThanOrEqual(1)
    expect(Math.abs((await sheet.boundingBox())!.y - landed!)).toBeLessThan(1)
    expect(await sheet.evaluate((el) => el.getAnimations().length)).toBe(0)
    await client.send('Animation.setPlaybackRate', { playbackRate: 1 })
    // Then it follows the finger from there, up a little, and let go
    // still below its place it goes on up rather than closing.
    const x = box.x + box.width / 2
    for (const y of [box.y + 4, box.y - 8, box.y - 20])
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y }],
      })
    await expect
      .poll(async () => (await sheet.boundingBox())!.y)
      .toBeCloseTo(landed! - 32, 0)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
  } finally {
    await client.detach()
  }
  await expectCard(page, sheet)
})

/** Capture Accounts, a card, with Add Account opened over it from inside. */
async function openAddAccount(page: Page) {
  await mockDesktop(page)
  await page.goto('/captures?dialog=accounts')
  const accounts = page.getByRole('dialog', { name: '采集账号' })
  await expect(
    accounts.getByRole('heading', { name: 'X', exact: true }),
  ).toBeVisible()
  await expectCard(page, accounts)
  const before = (await accounts.boundingBox())!
  await expect(accounts).toHaveCSS('scale', 'none')
  await accounts.getByRole('button', { name: '添加账号' }).first().tap()
  const add = page.getByRole('dialog', { name: /^添加 .* 账号$/ })
  await expect(add).toBeVisible()
  return { accounts, before, add }
}

test('a card under another sheet steps back, and comes forward as that closes', async ({
  page,
}) => {
  const { accounts, before, add } = await openAddAccount(page)
  await expect(accounts).toHaveAttribute('data-covered', '')
  await expect(accounts).toHaveCSS('scale', '0.94')
  await expect
    .poll(() => accounts.evaluate((el) => el.getAnimations().length))
    .toBe(0)
  // Smaller, and up a little towards a point above the screen.
  const covered = (await accounts.boundingBox())!
  expect(covered.width).toBeCloseTo(before.width * 0.94, 0)
  expect(covered.y).toBeLessThan(before.y)
  // The one on top, inside it, is not scaled with it.
  await expect(add).not.toHaveAttribute('data-covered')
  await expectCard(page, add)
  await add.getByRole('button', { name: '关闭' }).tap()
  await expect(add).toBeHidden()
  await expect(accounts).not.toHaveAttribute('data-covered')
  await expect(accounts).toHaveCSS('scale', 'none')
  await expectCard(page, accounts)
})

test.describe('with less motion', () => {
  test.use({ reducedMotion: 'reduce' })

  test('a card under another sheet stays as it is', async ({ page }) => {
    const { accounts, before } = await openAddAccount(page)
    await expect(accounts).toHaveAttribute('data-covered', '')
    await expect(accounts).toHaveCSS('scale', 'none')
    expect(await accounts.boundingBox()).toEqual(before)
  })

  test('a card closes at once from a swipe, with nothing traced', async ({
    page,
  }) => {
    test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
    const { chip, sheet } = await openTagEdit(page)
    await chip.tap()
    await expectCard(page, sheet)
    const seen = await recordTransitions(sheet)
    const top = (await sheet.boundingBox())!.y
    await swipeDown(page, sheet, 30)
    expect((await sheet.boundingBox())!.y).toBe(top)
    await swipeDown(page, sheet, 300)
    await expect(sheet).toBeHidden()
    expect(await seen()).toEqual([])
  })
})

test('a finger up or down a single-line field moves neither the card nor the page behind', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
  const { chip, scrolled, sheet } = await openTagEdit(page)
  await chip.tap()
  await expectCard(page, sheet)
  const top = (await sheet.boundingBox())!.y
  // Whether each move over the sheet was held from the page.
  await page.evaluate(() => {
    const held: boolean[] = []
    Object.assign(globalThis, { held })
    document.addEventListener(
      'touchmove',
      (event) => held.push(event.defaultPrevented),
      { passive: true },
    )
  })
  const box = (await sheet.getByRole('textbox').boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  for (const dy of [120, -120]) {
    await touchDrag(page, at, { x: at.x, y: at.y + dy }, 8, async () => {
      expect((await sheet.boundingBox())!.y).toBe(top)
    })
    expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  }
  const held = await page.evaluate(
    () => (globalThis as unknown as { held: boolean[] }).held,
  )
  expect(held.length).toBeGreaterThan(0)
  expect(held.every(Boolean)).toBe(true)
  await expect(sheet).toBeVisible()
})

test('a card rises onto the keyboard and fits above it, and the page behind goes back should it have moved', async ({
  page,
}) => {
  const { chip, scrolled, sheet } = await openTagEdit(page)
  await chip.tap()
  await expectCard(page, sheet)
  const viewport = page.viewportSize()!
  // The keyboard as iOS reports it: a visual viewport shorter by its height.
  const keyboard = (height: number) =>
    page.evaluate((height) => {
      const view = visualViewport!
      if (height)
        Object.defineProperty(view, 'height', {
          configurable: true,
          get: () => innerHeight - height,
        })
      else Reflect.deleteProperty(view, 'height')
      view.dispatchEvent(new Event('resize'))
    }, height)
  await keyboard(336)
  await expect(sheet).toHaveAttribute('data-keyboard', '')
  await expect
    .poll(async () => {
      const box = (await sheet.boundingBox())!
      return Math.round(box.y + box.height)
    })
    .toBe(viewport.height - 336)
  // Its colour fills the keyboard's place below it, with nothing laid out
  // again: the dialog still stands on the window's bottom edge.
  await expect(sheet).toHaveCSS('bottom', '0px')
  expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(16)
  // Moved behind all the same (as iOS does to show a field): back as the
  // keyboard goes down.
  await page.evaluate(
    (top) => scrollTo({ top, behavior: 'instant' }),
    scrolled + 80,
  )
  await keyboard(0)
  await expect(sheet).not.toHaveAttribute('data-keyboard')
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  await expect
    .poll(async () => {
      const box = (await sheet.boundingBox())!
      return Math.round(box.y + box.height)
    })
    .toBe(viewport.height)
  // And as the sheet closes.
  await page.evaluate(
    (top) => scrollTo({ top, behavior: 'instant' }),
    scrolled + 80,
  )
  await sheet.getByRole('button', { name: '关闭' }).tap()
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
})

test('a plain confirmation is an action sheet above the bottom, with cancel and no close icon', async ({
  page,
}) => {
  const { chip, sheet } = await openTagEdit(page)
  await chip.tap()
  await sheet.getByRole('button', { name: '删除标签' }).tap()
  const confirm = page.getByRole('dialog', { name: /删除标签「猫」/ })
  await expect(confirm).toBeVisible()
  await expect(confirm).toHaveClass(/sheet-action/)
  const viewport = page.viewportSize()!
  const cancel = confirm.getByRole('button', { name: '取消' })
  const box = (await cancel.boundingBox())!
  expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.8)
  // Clear of the home indicator and the screen's round corners.
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 34)
  await expect(confirm.getByRole('button', { name: '关闭' })).toBeHidden()
  await expect(confirm.locator('.sheet-grabber')).toHaveCount(0)
  // Not swiped away.
  if (!process.env.E2E_WEBKIT) {
    await swipeDown(page, confirm, 300)
    await expect(confirm).toBeVisible()
  }
  await cancel.tap()
  await expect(confirm).toBeHidden()
})

test('Capture Accounts is a card on the sheet’s grey, closed by a swipe down', async ({
  page,
}) => {
  test.skip(!!process.env.E2E_WEBKIT, 'The swipes go through CDP.')
  await mockDesktop(page)
  await page.goto('/captures?dialog=accounts')
  const dialog = page.getByRole('dialog', { name: '采集账号' })
  await expect(
    dialog.getByRole('heading', { name: 'X', exact: true }),
  ).toBeVisible()
  await expectCard(page, dialog)
  // Light: a grey of its own, not the page's white (theme-shapes.spec.ts).
  await expect(dialog).toHaveCSS('background-color', 'rgb(242, 242, 247)')
  await swipeDown(page, dialog, 300)
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/captures$/)
})

test('updating, whose options come after loading, is a card too', async ({
  page,
}) => {
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({
        json: {
          items: [1, 2].map((n) => ({
            id: `11111111-1111-4111-8111-11111111111${n}`,
            url: `https://example.test/post/${n}`,
            text: `第 ${n} 条收藏`,
            author_name: `作者${n}`,
            saved_at: '2026-09-29T10:00:00Z',
            observed_at: '2026-09-29T10:00:00Z',
            revision_id: `r${n}`,
            assets: [],
          })),
        },
      })
    if (path === '/v1/updates/preview')
      return r.fulfill({ json: { posts: 2, profiles: 0, listable: 0 } })
    return r.fulfill({ status: 404, json: { error: '内容不存在或已删除' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '多选' }).tap()
  await page.getByRole('checkbox', { name: /作者1/ }).tap()
  await page.getByRole('checkbox', { name: /作者2/ }).tap()
  await page.getByRole('button', { name: '更新', exact: true }).tap()
  const sheet = page.getByRole('dialog', { name: '更新2条动态' })
  await expect(sheet.getByLabel('采集引用、转发的原帖')).toBeVisible()
  await expectCard(page, sheet)
  await sheet.getByRole('button', { name: '关闭' }).tap()
  await expect(sheet).toBeHidden()
})

test.describe('from 700px', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('a card and an action sheet are both a dialog in the middle', async ({
    page,
  }) => {
    const folder = folders[0]!
    await mockDesktop(page)
    await page.goto(`/folder/${folder.id}`)
    await page.getByRole('button', { name: '管理收藏夹' }).click()
    await page.getByRole('menuitem', { name: '删除收藏夹' }).click()
    const confirm = page.getByRole('dialog', {
      name: `删除收藏夹「${folder.name}」`,
    })
    const centered = async (dialog: Locator) => {
      await expect(dialog).toBeVisible()
      const box = (await dialog.boundingBox())!
      expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(2)
      expect(Math.abs(box.y + box.height / 2 - 400)).toBeLessThan(2)
      await expect(dialog.getByRole('button', { name: '关闭' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: '取消' })).toBeHidden()
      await expect(dialog.locator('.sheet-grabber').first()).toBeHidden()
    }
    await centered(confirm)
    // The page's scrollbar keeps its room: nothing behind moves sideways.
    const width = () =>
      page.evaluate(() => document.querySelector('#app')!.clientWidth)
    const open = await width()
    await confirm.getByRole('button', { name: '关闭' }).click()
    await expect(confirm).toBeHidden()
    expect(await width()).toBe(open)
    await page.getByRole('button', { name: '管理收藏夹' }).click()
    await page.getByRole('menuitem', { name: '删除收藏夹' }).click()
    await centered(confirm)
    await confirm.getByRole('button', { name: '关闭' }).click()
    await expect(confirm).toBeHidden()
    await page.goto('/captures?dialog=accounts')
    await centered(page.getByRole('dialog', { name: '采集账号' }))
  })
})
