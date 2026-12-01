import { Buffer } from 'node:buffer'
import { expect, test } from './test'
import { swipeImage } from './touch'
import { thumb } from './viewer'
const id = '11111111-1111-4111-8111-111111111111'
/** The capture record a refresh of the collection answers with. */
const recordId = '99999999-9999-4999-8999-999999999999'
const collection = {
  id,
  url: 'https://example.test/post',
  text: '这是一条保存在 Midden 的测试收藏。',
  author_name: '测试作者',
  published_at: '2026-09-28T10:00:00Z',
  saved_at: '2026-09-29T10:00:00Z',
  observed_at: '2026-09-29T10:00:00Z',
  revision_id: 'r1',
  assets: [],
  warnings: [],
}
test('browse, filter, history, refresh and remove a saved post', async ({
  page,
}) => {
  let deleted = false
  const captureBodies: unknown[] = []
  /** The order each list request asked for. */
  const sorts: string[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', async (r) => {
    const u = new URL(r.request().url())
    const path = u.pathname
    let body: unknown
    switch (path) {
      case '/v1/session': {
        body = {}
        break
      }
      case '/v1/collections': {
        sorts.push(u.searchParams.get('sort') ?? '')
        body = {
          items:
            deleted || u.searchParams.get('q') === '不存在' ? [] : [collection],
        }
        break
      }
      case '/v1/updates': {
        captureBodies.push(r.request().postDataJSON())
        body = { id: recordId }
        break
      }
      case '/v1/collections/count': {
        const none = deleted || u.searchParams.get('q') === '不存在'
        body = {
          count: none ? 0 : 1,
          types: none ? {} : { 'x.post': 1 },
        }
        break
      }
      case '/v1/updates/preview': {
        body = { posts: 1, profiles: 0, listable: 0 }
        break
      }
      case '/v1/collections/delete/preview':
      case '/v1/collections/delete': {
        if (path === '/v1/collections/delete') deleted = true
        body = {
          profiles: 0,
          posts: 1,
          related: 0,
          kept: { listed: 0, saved: 0, annotated: 0, quoted: 0 },
        }
        break
      }
      case `/v1/collections/${id}`: {
        body = collection
        break
      }
      default:
        if (path.endsWith('/availability')) body = { available: true }
        else if (path.endsWith('/history'))
          body = {
            items: [
              {
                capture_id: 'c1',
                observed_at: collection.observed_at,
                revision_id: 'r1',
              },
              {
                capture_id: 'c0',
                observed_at: '2026-09-27T10:00:00Z',
                revision_id: 'r0',
              },
            ],
          }
        else if (path.endsWith('/history/c0'))
          body = {
            ...collection,
            revision_id: 'r0',
            text: '历史正文',
            observed_at: '2026-09-27T10:00:00Z',
          }
        else {
          await r.fulfill({
            status: 404,
            json: { error: '内容不存在或已删除' },
          })
          return
        }
    }
    await r.fulfill({ json: body })
  })
  const openRow = () =>
    page.locator('.head').filter({ hasText: '测试作者' }).first().click()
  await page.goto('/')
  await expect(page.getByText(collection.text)).toBeVisible()
  await expect(page.locator('.total')).toHaveText('1条')
  await page.screenshot({
    path: 'test-results/library-mobile.png',
    fullPage: true,
  })
  await openRow()
  await expect(page.locator('.post .details')).toContainText('保存于')
  await expect(page.locator('.post .detail').nth(0)).toContainText('发布于')
  await expect(page.locator('.post .detail').nth(1)).toContainText('保存于')
  await expect(
    page.locator('.section-footnote').filter({ hasText: '保存于' }),
  ).toHaveCount(0)
  const timeline = page.getByRole('slider', { name: '内容版本' })
  await expect(page.getByText('内容变化')).toBeVisible()
  await timeline.focus()
  await page.keyboard.press('Home')
  await expect(page.getByText('历史正文')).toBeVisible()
  // The last capture is still the newest one, not the version's.
  const captured = page.locator('.post .detail').filter({ hasText: '最后抓取' })
  await expect(captured.locator('time')).toHaveAttribute(
    'datetime',
    collection.observed_at,
  )
  // Its label stays on one line beside the time.
  const label = (await captured.locator('.label').boundingBox())!
  const time = (await captured.locator('time').boundingBox())!
  expect(label.height).toBeLessThan(time.height * 1.5)
  await expect(page.getByText(/版本抓取于/)).toHaveCount(0)
  await expect(page.locator('.timeline .when')).toContainText('2026年9月27日')
  await page.keyboard.press('End')
  await expect(page.getByText(collection.text)).toBeVisible()
  await expect(page.locator('.timeline .when')).toContainText('最新版本')
  // A post's sheet has its references alone.
  await page.getByRole('button', { name: '更新', exact: true }).click()
  const updateSheet = page.getByRole('dialog', { name: '更新1条帖子' })
  await expect(updateSheet.getByLabel('采集引用、转发的原帖')).toBeChecked()
  await expect(updateSheet.getByText('抓帖子')).toHaveCount(0)
  await updateSheet.getByRole('button', { name: '开始更新' }).click()
  await page.getByRole('link', { name: '查看进度' }).click()
  await expect(page).toHaveURL(new RegExp(`/captures/${recordId}$`))
  expect(captureBodies.at(-1)).toEqual({
    target: { target: 'collection', id },
    options: {
      posts: 'latest',
      count: 100,
      media_only: false,
      include_shared: true,
      capture_references: true,
      relations: false,
    },
  })
  await page.getByRole('link', { name: '返回' }).click()
  await expect(page).toHaveURL(new RegExp(`/collection/${id}$`))
  await page.getByRole('link', { name: '返回' }).click()
  await page.getByRole('combobox', { name: '搜索或筛选' }).fill('不存在')
  await page.getByRole('combobox', { name: '搜索或筛选' }).press('Enter')
  await expect(page.getByText('没有匹配的收藏', { exact: true })).toBeVisible()
  await expect(page.locator('.total')).toHaveText('0条')
  // A search is ordered by relevance; the other orders still apply within it.
  const order = page.getByRole('combobox', { name: '排序', exact: true })
  await expect(order).toHaveValue('relevance')
  expect(sorts.at(-1)).toBe('relevance')
  await expect(
    page.getByRole('combobox', { name: '排序方向', exact: true }),
  ).toHaveCount(0)
  await order.selectOption('published')
  await expect(page).toHaveURL(/sort=published/)
  await expect.poll(() => sorts.at(-1)).toBe('published')
  await order.selectOption('relevance')
  await expect(page).not.toHaveURL(/sort=/)
  await page.getByRole('combobox', { name: '搜索或筛选' }).fill('')
  await page.getByRole('combobox', { name: '搜索或筛选' }).press('Enter')
  await openRow()
  // In the card's ⋯ menu.
  await page.getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '删除这条收藏' }).click()
  const sheet = page.getByRole('dialog', { name: '删除这条收藏？' })
  // A post has no posts of its own to offer.
  await expect(sheet.getByText('将删除1条帖子')).toBeVisible()
  await expect(sheet.getByRole('checkbox')).toHaveCount(0)
  await sheet.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('收藏库')
  await expect(page.locator('.row')).toHaveCount(0)
  await expect(page.getByText(/暂无/)).toHaveCount(0)
})
test('the Mini App signs in with the launch data in its address', async ({
  page,
}) => {
  // Stands in for Telegram's script, which reads the launch data from the
  // address as it loads: it must run before the router rewrites it.
  await page.route('https://telegram.org/js/telegram-web-app.js', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `(() => {
        const data = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || ''
        const noop = () => {}
        window.Telegram = { WebApp: {
          initData: data, themeParams: {}, colorScheme: 'dark',
          ready: noop, expand: noop, onEvent: noop, offEvent: noop,
          BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
        } }
      })()`,
    }),
  )
  const logins: unknown[] = []
  let session = false
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session')
      return session
        ? r.fulfill({ json: {} })
        : r.fulfill({ status: 401, json: { error: '需要登录' } })
    if (path === '/v1/auth/telegram') {
      logins.push(r.request().postDataJSON())
      session = true
      return r.fulfill({ json: {} })
    }
    if (path === '/v1/collections') return r.fulfill({ json: { items: [] } })
    return r.fulfill({ json: {} })
  })
  await page.goto('/#tgWebAppData=user%3D42%26hash%3Dabc')
  await expect(page.locator('h1')).toHaveText('收藏库')
  expect(logins).toEqual([{ init_data: 'user=42&hash=abc' }])
  // Its theme is applied from the start.
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
})

test('sensitive image stays blurred until revealed and opens inside the page', async ({
  page,
}) => {
  let requests = 0
  const sensitive = {
    ...collection,
    assets: [
      {
        id: 'media',
        url: '/v1/assets/media?inline=1',
        mime: 'image/png',
        state: 'ready',
        sensitive: true,
        alt_text: '合成测试图片',
      },
    ],
  }
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      requests++
      await r.fulfill({
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
          'base64',
        ),
      })
      return
    }
    const body =
      path === '/v1/session'
        ? {}
        : path.endsWith('/availability')
          ? { available: true }
          : path === `/v1/collections/${id}`
            ? sensitive
            : { items: [sensitive] }
    await r.fulfill({ json: body })
  })
  await page.goto('/')
  // Sensitive thumbnails and detail previews must remain blurred until revealed.
  await expect(page.locator('.thumbs img')).toBeVisible()
  await expect(page.locator('.thumbs img')).toHaveCSS('filter', 'blur(8px)')
  await page.locator('.head').filter({ hasText: '测试作者' }).first().click()
  await expect(
    page.getByRole('button', { name: '敏感内容，点按显示' }),
  ).toBeVisible()
  await expect(page.locator('.sensitive img')).toHaveCSS('filter', 'blur(18px)')
  await page.getByRole('button', { name: '敏感内容，点按显示' }).click()
  await expect(page.getByAltText('合成测试图片')).toBeVisible()
  await expect(page.getByAltText('合成测试图片')).toHaveCSS('filter', 'none')
  await page.getByRole('button', { name: '放大图片' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: '关闭图片' }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  expect(requests).toBeGreaterThan(0)
})

test('loading skeletons, one revision and touch image navigation', async ({
  page,
}) => {
  const media = {
    ...collection,
    assets: [1, 2].map((n) => ({
      id: `image${n}`,
      url: `/v1/assets/image${n}?inline=1`,
      state: 'ready',
      mime: 'image/png',
      sensitive: false,
      alt_text: `图片${n}`,
    })),
  }
  const { promise: detailGate, resolve: releaseDetail } =
    Promise.withResolvers<void>()
  const { promise: imageGate, resolve: releaseImage } =
    Promise.withResolvers<void>()
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      await imageGate
      return r.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#3390ec"/></svg>',
      })
    }
    if (path === `/v1/collections/${id}`) await detailGate
    const body =
      path === '/v1/session'
        ? {}
        : path.endsWith('/availability')
          ? { available: true }
          : path.endsWith('/history')
            ? {
                items: [
                  {
                    capture_id: 'c1',
                    observed_at: collection.observed_at,
                    revision_id: 'r1',
                  },
                ],
              }
            : path === `/v1/collections/${id}`
              ? media
              : { items: [media] }
    await r.fulfill({ json: body })
  })
  await page.goto('/')
  const history = page.waitForResponse((r) =>
    new URL(r.url()).pathname.endsWith('/history'),
  )
  await page.locator('.head').filter({ hasText: '测试作者' }).click()
  await expect(page.getByRole('status', { name: '正在加载收藏' })).toBeVisible()
  releaseDetail()
  await history
  // A post with a single revision has no history to show.
  await expect(page.getByRole('slider')).toHaveCount(0)
  await expect(page.getByText(/历史版本|内容变化/)).toHaveCount(0)
  await expect(page.locator('.media .skeleton')).toHaveCount(2)
  releaseImage()
  await expect(page.locator('.media .skeleton')).toHaveCount(0)
  await page.getByRole('button', { name: '放大图片' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('status')).toHaveText('1 / 2')
  await expect(thumb(page, 1)).toHaveAttribute('aria-current', 'true')
  await swipeImage(page)
  await expect(dialog.getByRole('status')).toHaveText('2 / 2')
  await expect(thumb(page, 2)).toHaveAttribute('aria-current', 'true')
  await expect(dialog.getByAltText('图片2')).toHaveCSS('opacity', '1')
  await page.screenshot({ path: 'test-results/viewer-mobile.png' })
  await thumb(page, 1).click()
  await expect(dialog.getByRole('status')).toHaveText('1 / 2')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: '放大图片' }).first(),
  ).toBeFocused()
})

test('scroll loads the next page and retries without losing existing items', async ({
  page,
}) => {
  let attempts = 0
  const cursors: (string | null)[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', async (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/collections') {
      const cursor = url.searchParams.get('cursor')
      cursors.push(cursor)
      if (cursor) {
        attempts++
        if (attempts === 1) {
          await r.fulfill({ status: 500, json: { error: '加载失败' } })
          return
        }
        await r.fulfill({
          json: {
            items: [{ ...collection, id: 'last', text: '最后一条收藏' }],
          },
        })
      } else {
        await r.fulfill({
          json: {
            items: Array.from({ length: 20 }, (_, i) => ({
              ...collection,
              id: String(i),
              text: `收藏编号 ${i + 1}`,
            })),
            next_cursor: 'page-two',
          },
        })
      }
    } else {
      await r.fulfill({
        json: {},
      })
    }
  })
  await page.goto('/')
  await expect(page.getByText('收藏编号 1', { exact: true })).toBeVisible()
  expect(cursors).toEqual([null])
  await page.getByText('收藏编号 20', { exact: true }).scrollIntoViewIfNeeded()
  await expect(page.getByRole('button', { name: '重试加载' })).toBeVisible()
  expect(cursors).toEqual([null, 'page-two'])
  await expect(page.getByText('收藏编号 1', { exact: true })).toBeAttached()
  await page.getByRole('button', { name: '重试加载' }).click()
  await expect(page.getByText('最后一条收藏')).toBeVisible()
  await expect(page.getByRole('button', { name: '重试加载' })).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  expect(cursors).toEqual([null, 'page-two', 'page-two'])
  await expect(page.getByText('收藏编号 1', { exact: true })).toBeAttached()
})

test('sort selection resets pagination and carries into subsequent pages', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', async (r) => {
    const url = new URL(r.request().url())
    if (url.pathname !== '/v1/collections') {
      await r.fulfill({ json: {} })
      return
    }
    requests.push(url.search)
    const published = url.searchParams.get('sort') === 'published'
    const tail = url.searchParams.has('cursor')
    await r.fulfill({
      json: {
        items: Array.from({ length: tail ? 1 : 20 }, (_, i) => ({
          ...collection,
          id: `${published}-${tail}-${i}`,
          text: `${published ? '发帖' : '采集'}排序 ${tail ? '末页' : i + 1}`,
        })),
        next_cursor: tail ? undefined : 'next-page',
      },
    })
  })
  // Posts list by publication time until asked otherwise.
  await page.goto('/')
  await expect(page.getByText('发帖排序 1', { exact: true })).toBeVisible()
  await page
    .getByRole('combobox', { name: '排序', exact: true })
    .selectOption('updated')
  await expect(page.getByText('采集排序 1', { exact: true })).toBeVisible()
  await expect(page.getByText('发帖排序 1', { exact: true })).toHaveCount(0)
  expect(new URLSearchParams(requests.at(-1)).has('cursor')).toBe(false)
  await page.getByText('采集排序 20', { exact: true }).scrollIntoViewIfNeeded()
  await expect(page.getByText('采集排序 末页')).toBeVisible()
  await page
    .getByRole('combobox', { name: '排序方向', exact: true })
    .selectOption('asc')
  await expect(page.getByText('采集排序 1', { exact: true })).toBeVisible()
  const reset = new URLSearchParams(requests.at(-1))
  expect(reset.get('order')).toBe('asc')
  expect(reset.has('cursor')).toBe(false)
  await page.getByText('采集排序 20', { exact: true }).scrollIntoViewIfNeeded()
  await expect(page.getByText('采集排序 末页')).toBeVisible()
  const last = new URLSearchParams(requests.at(-1))
  expect(last.get('order')).toBe('asc')
  expect(last.get('sort')).toBe('updated')
  expect(last.get('cursor')).toBe('next-page')
})

test('a failed update says why every time it is tried', async ({ page }) => {
  let attempts = 0
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/updates/preview')
      return r.fulfill({ json: { posts: 1, profiles: 0, listable: 0 } })
    if (path === '/v1/updates') {
      attempts++
      return r.fulfill({
        status: 503,
        json: { error: '采集服务暂时不可用' },
      })
    }
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
    if (path === `/v1/collections/${id}`) return r.fulfill({ json: collection })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    if (path === '/v1/tags') return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })
  await page.goto(`/collection/${id}`)
  await expect(page.getByText(collection.text)).toBeVisible()
  await page.getByRole('button', { name: '更新', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '更新1条帖子' })
  for (let i = 1; i <= 2; i++) {
    await sheet.getByRole('button', { name: '开始更新' }).click()
    await expect.poll(() => attempts).toBe(i)
    await expect(sheet.getByRole('alert')).toHaveText('采集服务暂时不可用')
  }
  await sheet.getByRole('button', { name: '关闭' }).click()
  // The collection stays on screen instead of giving way to an error banner.
  await expect(page.getByText(collection.text)).toBeVisible()
  await expect(page.locator('.banner')).toHaveCount(0)
})

test('a private collection shows a lock beside the name, not a detail line', async ({
  page,
}) => {
  // The lock comes from the author's protected profile.
  const hidden = {
    ...collection,
    author_name: '一个名字很长很长很长很长很长很长很长很长的私密账号',
    graph: {
      root: 'post',
      entities: [
        { key: 'post', type: 'x.post', external_id: '1', data: {} },
        {
          key: 'author',
          type: 'x.profile',
          external_id: '2',
          data: { metadata: { protected: true } },
        },
      ],
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    },
  }
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({
        json: { items: [hidden, { ...collection, id: 'b' }] },
      })
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
    if (path === `/v1/collections/${id}`) return r.fulfill({ json: hidden })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    if (path === '/v1/tags') return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })
  await page.goto('/')
  const rows = page.locator('.row')
  await expect(rows).toHaveCount(2)
  // The lock stays visible even when the name has to be truncated.
  await expect(rows.nth(0).getByRole('img', { name: '私密' })).toBeVisible()
  await expect(rows.nth(1).getByRole('img', { name: '私密' })).toHaveCount(0)
  await expect(rows.nth(0).locator('.meta')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/private-lock-list.png' })
  await rows.nth(0).locator('.head').click()
  await expect(
    page.locator('.post .name').getByRole('img', { name: '私密' }),
  ).toBeVisible()
  await expect(page.getByText('可见性')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/private-lock-detail.png' })
})

test('a post reads its author as last seen and notes when it was deleted', async ({
  page,
}) => {
  const post = {
    ...collection,
    author_name: '旧名字',
    source_state: 'deleted',
    source_state_at: '2026-10-02T08:00:00Z',
    graph: {
      root: 'post',
      entities: [
        { key: 'post', type: 'x.post', data: { text: collection.text } },
        {
          key: 'author',
          type: 'x.profile',
          data: {
            name: '旧名字',
            username: 'old',
            metadata: { protected: false },
          },
          current: {
            id: 'v2',
            data: {
              name: '新名字',
              username: 'renamed',
              metadata: { protected: true },
            },
          },
        },
      ],
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    },
  }
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({ json: { items: [post] } })
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
    if (path === `/v1/collections/${id}`) return r.fulfill({ json: post })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    if (path === '/v1/tags') return r.fulfill({ json: [] })
    return r.fulfill({ json: {} })
  })
  await page.goto('/')
  const row = page.locator('.row')
  await expect(row.locator('.name')).toHaveText('新名字')
  await expect(row.getByRole('img', { name: '私密' })).toBeVisible()
  await expect(row.locator('.meta')).toContainText('原帖已删除')
  await page.screenshot({ path: 'test-results/current-profile-list.png' })
  await row.locator('.head').click()
  const header = page.locator('.post .author')
  await expect(header.locator('.name')).toHaveText('新名字')
  await expect(page.locator('.post .notice')).toContainText('原帖已删除')
  await page.screenshot({ path: 'test-results/current-profile-detail.png' })
  await header.getByRole('button', { name: '抓取时资料' }).click()
  await expect(header.locator('.name')).toHaveText('旧名字')
  await expect(header.getByRole('img', { name: '私密' })).toHaveCount(0)
  await page.screenshot({ path: 'test-results/captured-profile-detail.png' })
  await header.getByRole('button', { name: '最新资料' }).click()
  await expect(header.locator('.name')).toHaveText('新名字')
})

test('list media loads only near the viewport and leaves the API ahead', async ({
  page,
}) => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...collection,
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    assets: [
      {
        id: `video-${i}`,
        url: `/v1/assets/video-${i}?inline=1`,
        thumbnail: true,
        thumbnail_url: `/v1/assets/poster-${i}?inline=1`,
        state: 'ready',
        mime: 'video/mp4',
        sensitive: false,
      },
      {
        id: `image-${i}`,
        url: `/v1/assets/image-${i}?inline=1`,
        state: 'ready',
        mime: 'image/png',
        sensitive: false,
      },
    ],
  }))
  const requested = new Set<string>()
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      requested.add(path.split('/').pop()!)
      return r.fulfill({ status: 404, body: '' })
    }
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections') return r.fulfill({ json: { items: rows } })
    return r.fulfill({ json: {} })
  })
  await page.goto('/')
  await expect(page.locator('.row')).toHaveCount(20)
  await expect.poll(() => requested.has('poster-0')).toBe(true)
  // Far below the fold, neither images nor posters have started.
  expect(requested.has('poster-19')).toBe(false)
  expect(requested.has('image-19')).toBe(false)
  await page.locator('.row').last().scrollIntoViewIfNeeded()
  await expect.poll(() => requested.has('poster-19')).toBe(true)
  await expect.poll(() => requested.has('image-19')).toBe(true)
  // A video's file is for the viewer: no list asks for one.
  expect([...requested].filter((name) => name.startsWith('video-'))).toEqual([])
})

test('lists show thumbnails; the open post loads the originals', async ({
  page,
}) => {
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=',
    'base64',
  )
  const post = {
    ...collection,
    assets: [
      {
        id: 'photo',
        url: '/v1/assets/photo?inline=1',
        thumbnail_url: '/v1/assets/photo/thumbnail?inline=1',
        state: 'ready',
        mime: 'image/png',
        sensitive: false,
        thumbnail: true,
      },
      {
        id: 'clip',
        url: '/v1/assets/clip?inline=1',
        thumbnail_url: '/v1/assets/clip/thumbnail?inline=1',
        state: 'ready',
        mime: 'video/mp4',
        sensitive: false,
        thumbnail: true,
      },
      // Not rendered yet, so the list falls back to the original.
      {
        id: 'fresh',
        url: '/v1/assets/fresh?inline=1',
        state: 'ready',
        mime: 'image/png',
        sensitive: false,
      },
    ],
  }
  const requested: string[] = []
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path.startsWith('/v1/assets/')) {
      requested.push(path.slice('/v1/assets/'.length))
      return r.fulfill({ contentType: 'image/png', body: pixel })
    }
    if (path === '/v1/session') return r.fulfill({ json: {} })
    if (path === '/v1/collections')
      return r.fulfill({ json: { items: [post] } })
    if (path === `/v1/collections/${id}`) return r.fulfill({ json: post })
    if (path.endsWith('/availability'))
      return r.fulfill({ json: { available: true } })
    if (path.endsWith('/history')) return r.fulfill({ json: { items: [] } })
    if (path.endsWith('/annotation'))
      return r.fulfill({ json: { note: '', tags: [] } })
    return r.fulfill({ json: [] })
  })
  await page.goto('/')
  const thumbs = page.locator('.row .thumbs')
  await expect(thumbs.locator('img')).toHaveCount(3)
  // The video tile is a still image with its play mark, not a video element.
  await expect(thumbs.locator('video')).toHaveCount(0)
  await expect(thumbs.locator('.play')).toHaveCount(1)
  await expect
    .poll(() => requested.toSorted())
    .toEqual(['clip/thumbnail', 'fresh', 'photo/thumbnail'])
  await page.locator('.row .head').click()
  await expect(page.locator('.post')).toBeVisible()
  await expect.poll(() => requested.includes('photo')).toBe(true)
  // The post shows the clip by its poster too; its file waits for the viewer.
  expect(requested.includes('clip')).toBe(false)
})
