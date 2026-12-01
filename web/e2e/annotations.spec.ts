import { expect, test, type Page } from './test'

const id = '33333333-3333-4333-8333-333333333333'
const post = {
  id,
  url: 'https://x.com/SyntheticMiracle/status/3',
  external_id: '3',
  provider_id: 'x',
  revision_id: 'r',
  text: '一条帖子',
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
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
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
            json: { error: { code: 'internal', message: '保存失败' } },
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

async function openAnnotations(page: Page) {
  await page.goto(`/collection/${id}`)
  await page.getByRole('button', { name: /我的整理/ }).click()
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
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(first).toBeChecked()
  await page.getByRole('textbox', { name: '新标签名称' }).fill('乙')
  await page.getByRole('button', { name: '创建' }).click()
  await expect(chips.getByRole('checkbox', { name: '乙' })).toHaveCount(0)
  await expect(first).toBeChecked()
})

test('on a phone the update button is a round icon and the name stays on one line', async ({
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
