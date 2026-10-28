import { test, expect, type Page } from '@playwright/test'
import { loginAsAdmin, openUserMenu } from './helpers'

const MENU_ITEM = 'Join from your phone'

async function setConnectConfig(page: Page, wifi: string, address: string) {
  const res = await page.request.patch('/api/admin/config', {
    data: { wifi_network_name: wifi, guest_address: address },
  })
  expect(res.ok()).toBeTruthy()
}

async function openConnect(page: Page) {
  await openUserMenu(page)
  await page.getByRole('menuitem', { name: MENU_ITEM }).click()
  const dialog = page.getByRole('dialog', { name: MENU_ITEM })
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('Join from your phone', () => {
  test.afterEach(async ({ page }) => {
    // Leave shared dev config the way we found it (blank)
    await page.context().clearCookies()
    await loginAsAdmin(page)
    await setConnectConfig(page, '', '')
  })

  test('guests do not see the menu item', async ({ page }) => {
    await page.goto('/')
    await openUserMenu(page)
    await expect(page.getByRole('menuitem', { name: 'Sign in' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: MENU_ITEM })).toHaveCount(0)
  })

  test('kiosk sees Wi-Fi, QR code, and http:// guest address', async ({ page }) => {
    await loginAsAdmin(page)
    await setConnectConfig(page, 'HomeNet-5G', 'http://192.168.1.50/')

    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Switch to kiosk mode' }).click()

    // The kiosk has it as a primary header button rather than a menu item
    await page.getByRole('banner').getByRole('button', { name: MENU_ITEM }).click()
    const dialog = page.getByRole('dialog', { name: MENU_ITEM })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Guests can add songs right away. No account needed.')
    await expect(dialog.getByTestId('connect-wifi')).toHaveText('HomeNet-5G')
    await expect(dialog.getByTestId('connect-url')).toHaveText('http://192.168.1.50')
    await expect(dialog.getByTestId('connect-qr').locator('svg')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('admin sees setup prompt when no address is configured', async ({ page }) => {
    // The dev server runs on localhost, so there is no usable fallback address
    await loginAsAdmin(page)
    await setConnectConfig(page, '', '')

    const dialog = await openConnect(page)
    await expect(dialog.getByTestId('connect-qr')).toHaveCount(0)
    await expect(dialog.getByTestId('connect-wifi')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Set it in Admin → App' }).click()

    await expect(page).toHaveURL(/\/admin\?tab=app$/)
    await expect(page.getByTestId('admin-view').getByLabel('Guest address')).toBeVisible()
  })

  test('admin can save onboarding settings from Admin → App', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Admin', exact: true }).click()
    const settings = page.getByTestId('admin-view')
    await settings.getByRole('button', { name: 'App', exact: true }).click()

    await settings.getByLabel('Wi-Fi network name').fill('Guests')
    await settings.getByLabel('Guest address').fill('https://10.0.0.5/player')
    await settings.getByLabel('Guest address').locator('..').getByRole('button', { name: 'Save' }).click()
    // Backend strips the pasted scheme + path; the field shows what was stored
    await expect(settings.getByLabel('Guest address')).toHaveValue('10.0.0.5')
    await settings.getByRole('link', { name: 'Jukebox' }).click()

    const dialog = await openConnect(page)
    await expect(dialog.getByTestId('connect-wifi')).toHaveText('Guests')
    await expect(dialog.getByTestId('connect-url')).toHaveText('http://10.0.0.5')
  })
})
