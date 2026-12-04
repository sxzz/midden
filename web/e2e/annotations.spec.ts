import { expect, test, type Page } from './test'

const id = '33333333-3333-4333-8333-333333333333'
const post = {
  id,
  url: 'https://x.com/SyntheticMiracle/status/3',
  external_id: '3',
  provider_id: 'x',
  revision_id: 'r',
  text: '一条动态',
  text_kind: 'plain',
  adapter_version: '1',
  author_name: 'SyntheticMiracle',
  author_handle: 'SyntheticMiracle',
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
        external_id: '3',
        data: {},
        resource_indices: [],
      },
    ],
  },
}

type Tag = { id: string; name: string }
/** One stored annotation behind the page, kept across reloads. `patch` may
    hold a write open or fail it. */
async function serve(
  page: Page,
  stored: { note: string; tags: Tag[] },
  patch: (body: Record<string, unknown>) => number | Promise<number> = () =>
    200,
) {
  const sent: Record<string, unknown>[] = []
  await page.route('**/v1/**', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({ json: { items: [post] } })
    if (path === `/v1/collections/${id}`) return r.fulfill({ json: post })
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    if (path.endsWith('/annotation')) {
      if (r.request().method() === 'PATCH') {
        const body = r.request().postDataJSON()
        sent.push(body)
        const status = await patch(body)
        if (status !== 200)
          return r.fulfill({
            status,
            json: { error: '保存失败' },
          })
        if (typeof body.note === 'string') stored.note = body.note
        if (Array.isArray(body.tag_names))
          stored.tags = body.tag_names.map((name: string) => ({
            id: `id-${name}`,
            name,
          }))
      }
      return r.fulfill({ json: stored })
    }
    if (path === '/v1/tags') return r.fulfill({ json: stored.tags })
    if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
    if (path === '/v1/shares' || path === '/v1/folders')
      return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })
  return sent
}

/** The page with its notes, which are open from the start. */
async function openAnnotations(page: Page) {
  await page.goto(`/collection/${id}`)
  await expect(page.getByRole('button', { name: /我的整理/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
}

/** The fewest tag chips shown at any moment from now on. */
async function watchChips(page: Page) {
  await page.evaluate(() => {
    const count = () =>
      document.querySelectorAll('[aria-label="选择标签"] label').length
    const state = globalThis as unknown as { fewestChips: number }
    state.fewestChips = count()
    new MutationObserver(() => {
      state.fewestChips = Math.min(state.fewestChips, count())
    }).observe(document.body, { childList: true, subtree: true })
  })
  return () =>
    page.evaluate(
      () => (globalThis as unknown as { fewestChips: number }).fewestChips,
    )
}

test('the notes are open from the start, the tags under the note with no heading or line', async ({
  page,
}) => {
  await serve(page, { note: '', tags: [{ id: 'id-甲', name: '甲' }] })
  await openAnnotations(page)
  const form = page.locator('form.annotations')
  await expect(form.getByRole('textbox', { name: '备注' })).toBeVisible()
  await expect(form.getByRole('checkbox', { name: '甲' })).toBeVisible()
  await expect(form.getByText('标签', { exact: true })).toHaveCount(0)
  // A scroll at the chips' end carries on to the page.
  await expect(form.getByRole('group', { name: '选择标签' })).toHaveCSS(
    'overscroll-behavior-y',
    'auto',
  )
  // The note is a filled field in the card, as the capture link field,
  // its edge where the toggle's title and the chips start.
  const note = form.getByRole('textbox', { name: '备注' })
  await expect(note).toHaveAttribute('placeholder', '备注')
  await expect(note).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(note).toHaveCSS('border-top-left-radius', '12px')
  await expect(note).toHaveCSS('padding-top', '11px')
  await expect(note).toHaveCSS('padding-bottom', '11px')
  // The same field as the capture link (style.css's .row-field).
  await expect(note).toHaveCSS('font-size', '15px')
  const textStart = (await note.boundingBox())!.x
  const title = (await page
    .getByRole('button', { name: /我的整理/ })
    .getByText('我的整理', { exact: true })
    .boundingBox())!
  const chips = (await form
    .getByRole('group', { name: '选择标签' })
    .boundingBox())!
  expect(Math.abs(textStart - title.x)).toBeLessThan(1)
  // The chips' list keeps 4px of room for focus rings (TagChips).
  expect(Math.abs(textStart - (chips.x + 4))).toBeLessThan(1)
  // Nothing drawn between the note and the chips.
  const line = await form
    .locator('.field.tags')
    .evaluate((el) => getComputedStyle(el, '::before').content)
  expect(line).toBe('none')
  // Folding still works, and the page remembers it.
  await page.getByRole('button', { name: /我的整理/ }).click()
  await expect(form.getByRole('textbox', { name: '备注' })).toBeHidden()
  await page.reload()
  await expect(page.getByRole('button', { name: /我的整理/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
})

test('the note saves itself without a button and survives a reload', async ({
  page,
}) => {
  const sent = await serve(page, { note: '', tags: [] })
  await openAnnotations(page)
  const note = page.getByRole('textbox', { name: '备注' })
  await expect(note).toHaveAttribute('placeholder', '备注')
  await expect(page.getByRole('button', { name: '保存备注' })).toHaveCount(0)
  await note.pressSequentially('自动保存的备注')
  await expect(page.getByText('已保存')).toBeVisible()
  expect(sent).toEqual([{ note: '自动保存的备注' }])
  // The page comes back as it was left: the card still unfolded.
  await page.reload()
  await expect(page.getByRole('textbox', { name: '备注' })).toHaveValue(
    '自动保存的备注',
  )
})

test('a note still pausing is written when the page navigates away', async ({
  page,
}) => {
  const sent = await serve(page, { note: '', tags: [] })
  await openAnnotations(page)
  await page.getByRole('textbox', { name: '备注' }).fill('离开前的备注')
  // Straight away, well inside the pause that would have saved it.
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click()
  await expect.poll(() => sent).toEqual([{ note: '离开前的备注' }])
  await expect(page).toHaveURL(/\/settings/)
})

test('tag edits apply at once and the list never empties while they save', async ({
  page,
}) => {
  let release = () => {}
  const sent = await serve(
    page,
    { note: '', tags: [{ id: 'id-甲', name: '甲' }] },
    () => new Promise((resolve) => (release = () => resolve(200))),
  )
  await openAnnotations(page)
  const chips = page.getByRole('group', { name: '选择标签' })
  const first = chips.getByRole('checkbox', { name: '甲' })
  await expect(first).toBeChecked()
  const fewest = await watchChips(page)
  // Removing the only chosen tag: unchosen at once, and still offered.
  await chips.locator('label', { hasText: '甲' }).click()
  await expect(first).not.toBeChecked()
  await expect.poll(() => sent.length).toBe(1)
  release()
  await expect(page.getByText('添加备注或标签')).toBeVisible()
  await expect(first).not.toBeChecked()
  // Creating one: shown and chosen before the server answers.
  await page.getByRole('textbox', { name: '新标签名称' }).fill('乙')
  await page.getByRole('button', { name: '创建' }).click()
  await expect(chips.getByRole('checkbox', { name: '乙' })).toBeChecked()
  await expect.poll(() => sent.length).toBe(2)
  release()
  await expect(page.getByRole('button', { name: /我的整理/ })).toContainText(
    '乙',
  )
  await expect(chips.getByRole('checkbox', { name: '乙' })).toBeChecked()
  expect(sent).toEqual([{ tag_names: [] }, { tag_names: ['乙'] }])
  expect(await fewest()).toBe(1)
})

test('a failed tag save rolls the chips back and says so', async ({ page }) => {
  await serve(
    page,
    { note: '', tags: [{ id: 'id-甲', name: '甲' }] },
    () => 500,
  )
  await openAnnotations(page)
  const chips = page.getByRole('group', { name: '选择标签' })
  const first = chips.getByRole('checkbox', { name: '甲' })
  await expect(first).toBeChecked()
  await chips.locator('label', { hasText: '甲' }).click()
  // The toast says so; the section keeps no message of its own.
  await expect(page.locator('.toast')).toHaveText('保存失败')
  await expect(first).toBeChecked()
  await expect(page.locator('form.annotations')).not.toContainText('保存失败')
  await page.getByRole('textbox', { name: '新标签名称' }).fill('乙')
  await page.getByRole('button', { name: '创建' }).click()
  await expect(chips.getByRole('checkbox', { name: '乙' })).toHaveCount(0)
  await expect(first).toBeChecked()
})

test('a failed note save rolls the note back with a toast', async ({
  page,
}) => {
  await serve(page, { note: '原备注', tags: [] }, () => 500)
  await openAnnotations(page)
  const note = page.getByRole('textbox', { name: '备注' })
  await expect(note).toHaveValue('原备注')
  await note.fill('改过的备注')
  await note.blur()
  await expect(page.locator('.toast')).toHaveText('保存失败')
  await expect(note).toHaveValue('原备注')
})

test('the note and the tags share one save state in the toggle row', async ({
  page,
}) => {
  let release = () => {}
  await serve(
    page,
    { note: '', tags: [{ id: 'id-甲', name: '甲' }] },
    () => new Promise((resolve) => (release = () => resolve(200))),
  )
  await openAnnotations(page)
  const toggle = page.getByRole('button', { name: /我的整理/ })
  const state = page.locator('.annotations-block > .state')
  await page
    .getByRole('group', { name: '选择标签' })
    .locator('label', { hasText: '甲' })
    .click()
  // One progress for the section, in its toggle row, none inside the parts.
  await expect(page.getByRole('status', { name: '正在保存' })).toHaveCount(1)
  await expect(state.getByRole('status', { name: '正在保存' })).toBeVisible()
  // Between the summary and the chevron, on the toggle's row.
  const row = (await toggle.boundingBox())!
  const slot = (await state.boundingBox())!
  expect(slot.y).toBeGreaterThanOrEqual(row.y)
  expect(slot.y + slot.height).toBeLessThanOrEqual(row.y + row.height + 1)
  release()
  await expect(state).toHaveText('已保存')
  await page.getByRole('textbox', { name: '备注' }).fill('新的备注')
  await expect(state).not.toHaveText('已保存')
  await page.getByRole('textbox', { name: '备注' }).blur()
  await expect(page.getByRole('status', { name: '正在保存' })).toHaveCount(1)
  release()
  await expect(state).toHaveText('已保存')
})

test("on a phone a post's update button is a round icon and the name stays on one line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serve(page, { note: '', tags: [] })
  await page.goto(`/collection/${id}`)
  const update = page.getByRole('button', { name: '更新', exact: true })
  await expect(update).toBeVisible()
  await expect(update).toHaveAttribute('title', '更新')
  const box = (await update.boundingBox())!
  const open = (await page
    .getByRole('link', { name: '打开原文' })
    .boundingBox())!
  expect(box.width).toBe(open.width)
  expect(box.height).toBe(open.height)
  await expect(update.getByText('更新')).toBeHidden()
  const name = page.locator('.post .name').first()
  await expect(name).toHaveText('SyntheticMiracle')
  // The text's own lines (the lock beside it is not text).
  const lines = await name.locator('.name-text').evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return new Set([...range.getClientRects()].map((rect) => rect.top)).size
  })
  expect(lines).toBe(1)
})

test('a wide window keeps the update label', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await serve(page, { note: '', tags: [] })
  await page.goto(`/collection/${id}`)
  const update = page.getByRole('button', { name: '更新', exact: true })
  await expect(update.getByText('更新')).toBeVisible()
})

for (const width of [390, 1280]) {
  test(`under an account the notes start folded, and the page remembers them open (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await serve(page, { note: '账号备注', tags: [] })
    const account = {
      ...post,
      text: undefined,
      graph: {
        root: 'profile',
        relations: [],
        entities: [
          {
            key: 'profile',
            type: 'x.profile',
            external_id: '1',
            data: { name: '合成账号', username: 'synthetic', metadata: {} },
          },
        ],
      },
    }
    await page.route(`**/v1/collections/${id}`, (r) =>
      r.fulfill({ json: account }),
    )
    await page.goto(`/collection/${id}`)
    const toggle = page.getByRole('button', { name: /我的整理/ })
    const note = page.getByRole('textbox', { name: '备注' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toContainText('有备注')
    await expect(note).toBeHidden()
    await toggle.click()
    await expect(note).toHaveValue('账号备注')
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })
}
