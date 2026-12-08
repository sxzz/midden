import { expect, test, type Page } from './test'

interface Share {
  id: string
  slug: string
  target: 'folder' | 'collection'
  target_id: string
  name?: string
  kind: 'folder' | 'account' | 'post'
  title: string
  created_at: string
}

const FOLDER = '00000000-0000-7000-8000-00000000000f'
const ACCOUNT = '00000000-0000-7000-8000-000000000002'
const POST = '00000000-0000-7000-8000-000000000003'
const RANDOM = 'AbCdEfGhIjKlMnOpQrStUv_-'

/** The API as far as Settings → 公开链接 needs it, keeping the links. */
async function mock(page: Page) {
  const shares: Share[] = [
    {
      id: 's1',
      slug: '猫猫-精选',
      target: 'folder',
      target_id: FOLDER,
      name: '精选',
      kind: 'folder',
      title: '精选',
      created_at: '2026-11-01T08:00:00.000Z',
    },
    {
      id: 's2',
      slug: RANDOM,
      target: 'collection',
      target_id: ACCOUNT,
      kind: 'account',
      title: '示例账号 @example',
      created_at: '2026-11-02T08:00:00.000Z',
    },
    {
      id: 's3',
      slug: 'ZyXwVuTsRqPoNmLkJiHgFeDc',
      target: 'collection',
      target_id: POST,
      kind: 'post',
      title: '示例账号：一条公开的动态',
      created_at: '2026-11-03T08:00:00.000Z',
    },
  ]
  const sent: { method: string; path: string; body?: unknown }[] = []
  await page.route('**/v1/**', (r) => {
    const request = r.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    const body = request.postData() ? request.postDataJSON() : undefined
    if (path.startsWith('/v1/shares')) sent.push({ method, path, body })
    if (path === '/v1/session') return r.fulfill({ status: 204 })
    if (path === '/v1/shares' && method === 'GET')
      return r.fulfill({ json: shares })
    const one = shares.find((s) => path === `/v1/shares/${s.id}`)
    if (one && method === 'PATCH') {
      one.slug = (body as { slug: string }).slug
      return r.fulfill({ json: one })
    }
    if (one && method === 'DELETE') {
      shares.splice(shares.indexOf(one), 1)
      return r.fulfill({ status: 204 })
    }
    return r.fulfill({ json: { items: [] } })
  })
  return sent
}

const rows = (page: Page) => page.locator('.share-row')
const sheet = (page: Page) => page.locator('dialog[open]')

test('lists every public link, copies, edits and stops one', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const sent = await mock(page)
  await page.goto('/settings/shares')
  await expect(
    page.getByRole('heading', { name: '公开链接', exact: true }),
  ).toBeVisible()
  await expect(rows(page)).toHaveCount(3)
  const origin = new URL(page.url()).origin
  // What it shares, its address as people read it, the kind of slug.
  await expect(rows(page).nth(0)).toContainText('精选收藏夹')
  await expect(rows(page).nth(0)).toContainText('/s/猫猫-精选')
  await expect(rows(page).nth(0)).toContainText('自定义链接 · 创建于')
  await expect(rows(page).nth(1)).toContainText('示例账号 @example账号')
  await expect(rows(page).nth(1)).toContainText('随机链接')
  await expect(rows(page).nth(2)).toContainText('动态')

  // Copied escaped; opened in a new tab.
  await page.getByRole('button', { name: '复制精选的链接' }).click()
  await expect(page.getByText('已复制链接')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${origin}/s/${encodeURIComponent('猫猫-精选')}`)
  const open = page.getByRole('link', { name: '打开精选的公开页面' })
  await expect(open).toHaveAttribute('target', '_blank')
  await expect(open).toHaveAttribute(
    'href',
    `${origin}/s/${encodeURIComponent('猫猫-精选')}`,
  )

  // The row opens the share sheet: a custom slug for the account.
  await page.getByRole('button', { name: /^示例账号 @example，/ }).click()
  await expect(sheet(page)).toContainText('公开分享这个账号')
  await sheet(page).getByLabel('自定义链接').fill('🐱-示例')
  await sheet(page).getByRole('button', { name: '保存' }).click()
  await expect(page.getByText('已更新链接')).toBeVisible()
  expect(sent.filter((s) => s.method === 'PATCH')).toEqual([
    { method: 'PATCH', path: '/v1/shares/s2', body: { slug: '🐱-示例' } },
  ])
  await sheet(page).press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await expect(rows(page).nth(1)).toContainText('/s/🐱-示例')
  await expect(rows(page).nth(1)).toContainText('自定义链接')

  // Stopped after asking; the row goes.
  await page
    .getByRole('button', { name: '取消公开示例账号：一条公开的动态' })
    .click()
  await expect(sheet(page)).toContainText('取消公开示例账号：一条公开的动态？')
  await sheet(page).getByRole('button', { name: '取消公开' }).click()
  await expect(page.getByText('已取消公开')).toBeVisible()
  await expect(rows(page)).toHaveCount(2)
  expect(sent.filter((s) => s.method === 'DELETE')).toEqual([
    { method: 'DELETE', path: '/v1/shares/s3', body: undefined },
  ])
})

test('no public links: where they come from', async ({ page }) => {
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ status: 204 })
    return r.fulfill({ json: path === '/v1/shares' ? [] : { items: [] } })
  })
  await page.goto('/settings/shares')
  await expect(
    page.getByText(
      '还没有公开链接。在收藏夹、账号或动态的菜单中选「公开分享」。',
    ),
  ).toBeVisible()
})
