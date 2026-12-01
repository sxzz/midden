import { expect, type Page } from '@playwright/test'

/**
 * Show Sensitive Media turned on or off in Settings, then back to the page Explore was on,
 * as the owner does it.
 */
export async function showSensitive(page: Page, on: boolean) {
  const nav = page.getByRole('navigation', { name: '主导航' })
  await nav.getByRole('link', { name: '设置' }).click()
  const toggle = page.getByRole('switch', { name: '显示敏感内容' })
  await (on ? toggle.check() : toggle.uncheck())
  await expect(toggle).toBeChecked({ checked: on })
  await nav.getByRole('link', { name: '探索' }).click()
}
