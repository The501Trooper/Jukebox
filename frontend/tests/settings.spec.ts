import { test, expect } from '@playwright/test'
import { loginAsAdmin, openUserMenu } from './helpers'

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Display settings' }).click()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  })

  test('theme switch updates the document element', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Settings' })

    await dialog.getByRole('button', { name: 'Dark', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await dialog.getByRole('button', { name: 'Light', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    await dialog.getByRole('button', { name: 'Auto', exact: true }).click()
    await expect(page.locator('html')).not.toHaveAttribute('data-theme')
  })

  test('admin Library tab lists the seeded media root', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Settings' })

    await dialog.getByRole('button', { name: 'Library', exact: true }).click()
    await expect(dialog.getByText(/fixtures/i)).toBeVisible()
  })
})
