import { test, expect, type Page } from '@playwright/test'

/*
 * User menu grouping per role and the kiosk extras. /api/auth/me is stubbed
 * so each role renders without creating accounts on the shared dev backend.
 */

type Role = 'guest' | 'basic' | 'advanced' | 'admin' | 'kiosk'

async function as(page: Page, role: Role) {
  await page.route('**/api/auth/me', (r) => {
    if (role === 'guest') return r.fulfill({ status: 401, json: { detail: 'Not authenticated' } })
    const username = role === 'kiosk' ? 'kiosk' : `e2e${role}`
    return r.fulfill({ json: { id: 900, username, first_name: role === 'kiosk' ? 'Jukebox' : 'Sam', role: role === 'kiosk' ? 'advanced' : role } })
  })
  await page.route('**/api/admin/problem-files*', (r) => r.fulfill({ json: [{ id: 1 }, { id: 2 }] }))
  await page.goto('/')
}

async function menuGroups(page: Page) {
  await page.getByRole('button', { name: /^(User|Device) menu$/ }).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // Top-level sections only (the text-size buttons are a nested group)
  const groups = await menu.locator(':scope > [role="group"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
  const items = await menu.getByRole('menuitem').allTextContents()
  return { groups, items }
}

test.describe('User menu by role', () => {
  test('guest: sign in, then device settings', async ({ page }) => {
    await as(page, 'guest')
    const { groups, items } = await menuGroups(page)
    expect(groups).toEqual(['You', 'This device'])
    expect(items).toEqual([
      'Sign in or register',
      'Light or dark: Auto', 'Display settings', 'Use as the Player', 'Switch to kiosk mode',
    ])
  })

  test('basic: profile and sign out, no House', async ({ page }) => {
    await as(page, 'basic')
    const { groups, items } = await menuGroups(page)
    expect(groups).toEqual(['You', 'This device'])
    expect(items.slice(0, 2)).toEqual(['Profile & history', 'Sign out'])
  })

  test('admin: House group with the issue count', async ({ page }) => {
    await as(page, 'admin')
    const { groups } = await menuGroups(page)
    expect(groups).toEqual(['You', 'This device', 'House'])
    const house = page.getByRole('group', { name: 'House' })
    await expect(house.getByRole('menuitem')).toHaveText(['Join from your phone', 'Playlist builder', 'Admin', /^Issues\s*2$/])
  })

  test('admin: Issues opens /admin on the Issues tab', async ({ page }) => {
    await as(page, 'admin')
    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByRole('menuitem', { name: /^Issues/ }).click()
    await expect(page).toHaveURL(/\/admin\?tab=issues$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Issues')
  })

  test('kiosk: device menu with fullscreen and Exit kiosk', async ({ page }) => {
    await as(page, 'kiosk')
    const header = page.getByRole('banner')
    await expect(header.getByText('Kiosk', { exact: true })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Join from your phone' })).toBeVisible()

    const { groups, items } = await menuGroups(page)
    expect(groups).toEqual(['You', 'This device', 'Exit kiosk'])
    expect(items).toContain('Fullscreen')
    expect(items).toContain('Sign in as someone')
    expect(items).not.toContain('Switch to kiosk mode')
    expect(items).not.toContain('Use as the Player')
  })
})

test.describe('Text size', () => {
  test('menu has a button per size; picking one zooms the page', async ({ page }) => {
    await as(page, 'guest')
    await page.getByRole('button', { name: 'User menu' }).click()
    const sizes = page.getByRole('group', { name: 'Text size' })
    await expect(sizes.getByRole('button')).toHaveText(['85%', '100%', '115%', '130%', '150%'])
    await expect(sizes.getByRole('button', { name: '100%' })).toHaveAttribute('aria-pressed', 'true')
    for (const [label, zoom] of [['150%', '1.5'], ['85%', '0.85'], ['115%', '1.15'], ['100%', '']] as const) {
      await sizes.getByRole('button', { name: label }).click()
      // Menu stays open, so sizes can be compared
      await expect(sizes.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
      expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe(zoom)
    }
  })

  test('the kiosk adds a 1.25 touch scale on top', async ({ page }) => {
    await as(page, 'kiosk')
    await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('1.25')
  })
})

test.describe('Kiosk idle screen', () => {
  test('resets the UI, shows the artwork, and a tap wakes it without clicking through', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('jukebox_kiosk_idle_seconds', '1'))
    await as(page, 'kiosk')

    // Open the device menu; idling should close it
    await page.getByRole('button', { name: 'Device menu' }).click()
    await expect(page.getByRole('menu')).toBeVisible()

    const idle = page.getByTestId('kiosk-idle')
    await expect(idle).toBeVisible({ timeout: 5000 })
    await expect(idle.locator('img')).toHaveAttribute('src', '/api/config/default-cover')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // Tap where the Device menu button sits: wakes the screen, doesn't open the menu
    const box = (await page.getByRole('button', { name: 'Device menu' }).boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(idle).toHaveCount(0)
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('activity keeps the idle screen away', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('jukebox_kiosk_idle_seconds', '2'))
    await as(page, 'kiosk')
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(800)
      await page.mouse.wheel(0, 10)
    }
    await expect(page.getByTestId('kiosk-idle')).toHaveCount(0)
  })

  test('non-kiosk accounts never idle', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('jukebox_kiosk_idle_seconds', '1'))
    await as(page, 'admin')
    await page.waitForTimeout(2000)
    await expect(page.getByTestId('kiosk-idle')).toHaveCount(0)
  })
})
