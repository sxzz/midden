import { mockDesktop } from './desktop-mock'
import { expect, test, type Page } from './test'

// A toast shows over whatever sheet or dialog is open: they sit in the top
// layer, so the toast goes there too, above them.

const ADMIN = {
  user: { id: 'a1', name: '管理员', role: 'admin' },
  can: {
    capture: true,
    organize: true,
    share: true,
    delete: true,
    admin: true,
  },
}

/** Whether the toast saying `text` is what the window shows where it is. */
const onTop = (page: Page, text: string) =>
  page.evaluate((said) => {
    const toast = [...document.querySelectorAll('.toast')].find(
      (el) => el.textContent?.trim() === said,
    )
    if (!toast) return false
    // Clicks go through a toast; for the hit test, it takes them.
    const region = toast.parentElement as HTMLElement
    region.style.pointerEvents = 'auto'
    const box = toast.getBoundingClientRect()
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    )
    region.style.pointerEvents = ''
    return !!hit && toast.contains(hit)
  }, text)

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
])
  test(`a toast shows over the open sheet, and over one opened after it (${viewport.width}px)`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.setViewportSize(viewport)
    await mockDesktop(page)
    await page.route('**/v1/**', (r) => {
      const path = new URL(r.request().url()).pathname.replace(/^\/v1/, '')
      if (path === '/session') return r.fulfill({ json: ADMIN })
      if (path === '/users') return r.fulfill({ json: [] })
      if (path === '/invites')
        return r.fulfill({
          json: [
            {
              id: 'i1',
              label: '小红',
              created_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 86_400_000).toISOString(),
              url: 'https://midden.test/invite#token',
              mini_app_url: null,
            },
          ],
        })
      return r.fallback()
    })
    await page.goto('/settings/admin/users')
    await page.getByRole('button', { name: /^小红/ }).click()
    const sheet = page.getByRole('dialog', { name: '邀请小红' })
    await sheet.getByRole('button', { name: '复制链接' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: '已复制链接' }),
    ).toBeVisible()
    await expect.poll(() => onTop(page, '已复制链接')).toBe(true)
    // Another sheet opens while the toast still shows: it stays on top.
    await sheet.getByRole('button', { name: '重新生成' }).click()
    await expect(
      page.getByRole('dialog', { name: '重新生成链接？' }),
    ).toBeVisible()
    await expect.poll(() => onTop(page, '已复制链接')).toBe(true)
  })
