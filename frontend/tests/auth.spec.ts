import { test, expect } from '@playwright/test'

const E2E_ADMIN_USERNAME = 'e2eadmin'
const E2E_ADMIN_PIN = '123456'

async function openUserMenu(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /^(User|Device) menu$/ }).click()
}

test.describe('Authentication', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('register a new user and see it reflected in the user menu', async ({ page }) => {
    const username = `e2euser${Date.now()}`

    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Sign in' }).click()

    await page.getByRole('dialog', { name: 'Sign in' }).getByText("Create one").click()

    await page.locator('#login-username').fill(username)
    await page.locator('#login-firstname').fill('E2E')
    await page.locator('#login-pin').fill('1234')
    await page.locator('#login-confirm-pin').fill('1234')
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(page.getByRole('dialog')).not.toBeVisible()

    await openUserMenu(page)
    await expect(page.getByText('E2E', { exact: true })).toBeVisible()
    await expect(page.getByTestId('menu-role')).toHaveText('Basic')
  })

  test('log in as an existing user and log out', async ({ page }) => {
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Sign in' }).click()

    await page.locator('#login-username').fill(E2E_ADMIN_USERNAME)
    await page.locator('#login-pin').fill(E2E_ADMIN_PIN)
    await page.getByRole('dialog', { name: 'Sign in' }).getByRole('button', { name: 'Sign in', exact: true }).click()

    await expect(page.getByRole('dialog')).not.toBeVisible()

    await openUserMenu(page)
    await expect(page.getByTestId('menu-role')).toHaveText('Admin')

    await page.getByRole('menuitem', { name: 'Sign out' }).click()

    await openUserMenu(page)
    await expect(page.getByText('Not signed in')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Sign in' })).toBeVisible()
  })

  test('guest mode hides playback controls', async ({ page }) => {
    await openUserMenu(page)
    await expect(page.getByRole('menu').getByText('Guest', { exact: true })).toBeVisible()
    await expect(page.getByText('Not signed in')).toBeVisible()
    await page.keyboard.press('Escape')

    const bar = page.locator('[data-testid="now-playing-bar"]')
    await expect(bar.getByRole('button', { name: 'Skip forward' })).not.toBeVisible()
  })

  test('switch to kiosk mode from the user menu', async ({ page }) => {
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Switch to kiosk mode' }).click()

    await expect(page.getByRole('button', { name: 'Device menu' })).toBeVisible()
    await openUserMenu(page)
    await expect(page.getByTestId('menu-role')).toHaveText('Shared device · Advanced')
    await expect(page.getByRole('menuitem', { name: 'Switch to kiosk mode' })).not.toBeVisible()
  })
})
