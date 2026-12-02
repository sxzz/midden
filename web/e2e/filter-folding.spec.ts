import { expect, test } from './test'

const TAGS = Array.from({ length: 24 }, (_, i) => ({
  id: `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
  name: `标签${i}`,
}))
const ACCOUNTS = Array.from({ length: 30 }, (_, i) => ({
  id: `x/x.profile/${100 + i}`,
  name: `账号${i}`,
  username: `user${i}`,
  following: {},
  followers: {},
}))

test('tags and accounts show two rows, then all of them, as the entry left them', async ({
  page,
}) => {
  await page.route('https://telegram.org/**', (r) => r.fulfill({ body: '' }))
  await page.route('**/v1/**', (r) => {
    const url = new URL(r.request().url())
    if (url.pathname === '/v1/tags') return r.fulfill({ json: TAGS })
    if (url.pathname === '/v1/collections/perspectives') {
      const keys = url.searchParams.getAll('rel_of')
      return r.fulfill({
        json: {
          items: keys.length
            ? ACCOUNTS.filter((a) => keys.includes(a.id))
            : ACCOUNTS,
        },
      })
    }
    return r.fulfill({ json: { items: [] } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: /^筛选/ }).click()
  const tags = page.getByRole('group', { name: '标签筛选' })
  // No scroll box of its own: clipped to two rows, the rest a tap away.
  await expect(tags).not.toHaveCSS('overflow-y', 'auto')
  const toggle = page.locator('.fold-toggle').first()
  await expect(toggle).toHaveText('全部24个')
  const rows = async () =>
    new Set(
      await tags
        .getByRole('button')
        .evaluateAll((chips) =>
          chips
            .filter(
              (chip) =>
                chip.getBoundingClientRect().top <
                chip.parentElement!.getBoundingClientRect().bottom,
            )
            .map((chip) => chip.getBoundingClientRect().top),
        ),
    ).size
  expect(await rows()).toBe(2)
  await toggle.click()
  await expect(toggle).toHaveText('收起')
  await expect(tags.getByRole('button', { name: '标签23：不限' })).toBeVisible()
  expect(await rows()).toBeGreaterThan(2)

  // The accounts of the relations filter fold the same way.
  await page.locator('summary[aria-label="关系"]').click()
  const accounts = page.getByRole('listbox', { name: '关系' })
  await expect(accounts.getByRole('option')).toHaveCount(30)
  const accountToggle = page.locator('.relation .fold-toggle')
  await expect(accountToggle).toHaveText('全部30个')
  // Reached by the keyboard, a hidden one unfolds the list.
  await accounts.getByRole('option').last().focus()
  await expect(accountToggle).toHaveText('收起')
  await accountToggle.click()
  await expect(accountToggle).toHaveText('全部30个')

  // A reload shows the entry as it was left.
  await page.reload()
  await expect(page.locator('.fold-toggle').first()).toHaveText('收起')
})
