import { test, expect } from '@playwright/test'
import { loginAsAdmin, openUserMenu } from './helpers'

test.describe('Admin page', () => {
  test('the user menu opens /admin on the Users tab', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Admin', exact: true }).click()

    await expect(page).toHaveURL(/\/admin\?tab=users$/)
    const admin = page.getByTestId('admin-view')
    await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Users')
    await expect(admin.getByRole('button', { name: 'Users' })).toHaveAttribute('aria-current', 'page')
    await expect(admin.getByText('e2eadmin', { exact: true })).toBeVisible()
    await expect(admin.getByText('Changes apply to the whole house')).toBeVisible()
  })

  test('side nav switches tabs and keeps ?tab= in the URL', async ({ page }) => {
    await loginAsAdmin(page)
    await page.goto('/admin?tab=app')
    const admin = page.getByTestId('admin-view')
    await expect(admin.getByRole('heading', { level: 1 })).toHaveText('App')
    await expect(admin.getByText('Shown when a track has no cover art, and on the Player when nothing is queued.')).toBeVisible()

    await admin.getByRole('button', { name: 'Library', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\?tab=library$/)
    await expect(admin.getByRole('button', { name: 'Scan all' })).toBeVisible()
    await expect(admin.getByText(/fixtures/i).first()).toBeVisible()

    await admin.getByRole('button', { name: /^Issues/ }).click()
    await expect(admin).toContainText('Files someone reported from the Now Playing bar.')
  })

  test('Jukebox link goes back to the remote', async ({ page }) => {
    await loginAsAdmin(page)
    await page.goto('/admin')
    await page.getByTestId('admin-view').getByRole('link', { name: 'Jukebox' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByTestId('library-panel')).toBeVisible()
  })

  test('saving a field shows "Saved"', async ({ page }) => {
    await loginAsAdmin(page)
    await page.goto('/admin?tab=app')
    const admin = page.getByTestId('admin-view')
    const field = admin.getByLabel('Up Next card')
    await expect(field).toHaveValue(/\d+/)
    const current = await field.inputValue()
    await field.locator('..').getByRole('button', { name: 'Save' }).click()
    await expect(admin.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await expect(field).toHaveValue(current)
  })

  test('non-admins are sent back to /', async ({ page }) => {
    await page.goto('/admin')
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByTestId('admin-view')).toHaveCount(0)
  })

  test('switching to kiosk in another tab drops this tab out of /admin on focus', async ({ page, context }) => {
    await loginAsAdmin(page)
    await page.goto('/admin')
    await expect(page.getByTestId('admin-view')).toBeVisible()

    // Same browser = same login cookie
    const other = await context.newPage()
    await other.goto('/')
    await openUserMenu(other)
    await other.getByRole('menuitem', { name: 'Switch to kiosk mode' }).click()
    await expect(other.getByRole('button', { name: 'Device menu' })).toBeVisible()

    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByTestId('admin-view')).toHaveCount(0)
  })

  test('phones get a tab strip instead of the side nav', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 })
    await loginAsAdmin(page)
    await page.goto('/admin?tab=downloader')
    const nav = page.getByRole('navigation', { name: 'Admin sections' })
    const box = (await nav.boundingBox())!
    expect(box.width).toBeGreaterThan(300)
    expect(box.height).toBeLessThan(60)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Downloader')
  })
})

test.describe('Display settings', () => {
  test('theme and the fine text-size slider', async ({ page }) => {
    await page.goto('/')
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Display settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Display settings' })

    const theme = dialog.getByRole('group', { name: 'Theme' })
    await theme.getByRole('button', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await theme.getByRole('button', { name: 'Light' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await theme.getByRole('button', { name: 'Auto' }).click()
    await expect(page.locator('html')).not.toHaveAttribute('data-theme')

    // 100% is index 3; one step right is 110% (a value the menu's 4 presets skip)
    const slider = dialog.getByLabel('Text size')
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(dialog).toContainText('110%')
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('1.1')
    await page.keyboard.press('ArrowLeft')
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('')
  })
})
