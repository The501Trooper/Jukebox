import { expect, type Page } from '@playwright/test'

export const E2E_ADMIN_USERNAME = 'e2eadmin'
export const E2E_ADMIN_PIN = '123456'

export async function openUserMenu(page: Page) {
  await page.getByRole('button', { name: /^(User|Device) menu$/ }).click()
}

export async function loginAsAdmin(page: Page) {
  await page.goto('/')
  await openUserMenu(page)
  await page.getByRole('menuitem', { name: 'Sign in' }).click()
  await page.locator('#login-username').fill(E2E_ADMIN_USERNAME)
  await page.locator('#login-pin').fill(E2E_ADMIN_PIN)
  await page.getByRole('dialog', { name: 'Sign in' }).getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
}

/** Admin settings save from one header button; waits for the "Saved" confirmation */
export async function saveAdminSettings(page: Page) {
  const admin = page.getByTestId('admin-view')
  const save = admin.locator('header').getByRole('button', { name: 'Save', exact: true })
  await save.click()
  // Exact match: "Unsaved changes" also contains "saved"
  await expect(admin.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
  await expect(save).toBeDisabled()
}
