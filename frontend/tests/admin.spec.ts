import { test, expect } from '@playwright/test'
import { loginAsAdmin, openUserMenu, saveAdminSettings } from './helpers'

test.describe('Admin page', () => {
  test('the user menu opens /admin on the Users tab', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Admin settings' }).click()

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

  test.describe('one Save for all settings', () => {
    test.afterEach(async ({ page }) => {
      await page.request.patch('/api/admin/config', { data: { bumper_interval_songs: 5, guest_queue_limit_per_hour: 3, ytdlp_audio_format: 'm4a' } })
    })

    // Bumper interval: no other spec touches it (specs run in parallel against one backend)
    const interval = async (page: import('@playwright/test').Page) =>
      (await (await page.request.get('/api/admin/config')).json()).bumper_interval_songs

    test('Save is greyed out until something changes, then saves every tab at once', async ({ page }) => {
      await loginAsAdmin(page)
      await page.goto('/admin?tab=app')
      const admin = page.getByTestId('admin-view')
      const save = admin.locator('header').getByRole('button', { name: 'Save', exact: true })
      const field = admin.getByLabel('Songs between bumpers')
      await expect(field).toHaveValue('5')
      await expect(save).toBeDisabled()
      // No per-field Save buttons
      await expect(admin.locator('main').getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)

      await field.fill('7')
      await expect(save).toBeEnabled()
      await expect(admin.getByText('Unsaved changes')).toBeVisible()

      // Edits survive switching tabs; one Save covers both
      await admin.getByRole('button', { name: 'Downloader', exact: true }).click()
      await admin.getByLabel('Preferred audio format').selectOption('mp3')
      await saveAdminSettings(page)
      await expect(save).toBeDisabled()

      expect(await interval(page)).toBe(7)
      const cfg = await (await page.request.get('/api/admin/config')).json()
      expect(cfg.ytdlp_audio_format).toBe('mp3')
    })

    test('Discard puts the saved values back', async ({ page }) => {
      await loginAsAdmin(page)
      await page.goto('/admin?tab=app')
      const admin = page.getByTestId('admin-view')
      await admin.getByLabel('Songs between bumpers').fill('3')
      await admin.locator('header').getByRole('button', { name: 'Discard' }).click()
      await expect(admin.getByLabel('Songs between bumpers')).toHaveValue('5')
      await expect(admin.locator('header').getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    })

    test('an invalid value is flagged and nothing is saved', async ({ page }) => {
      await loginAsAdmin(page)
      await page.goto('/admin?tab=app')
      const admin = page.getByTestId('admin-view')
      await admin.getByLabel('Queue limit per hour').fill('99')
      await admin.locator('header').getByRole('button', { name: 'Save', exact: true }).click()
      await expect(admin.getByRole('alert').filter({ hasText: 'Use 1–20' })).toBeVisible()
      const cfg = await (await page.request.get('/api/admin/config')).json()
      expect(cfg.guest_queue_limit_per_hour).toBe(3)
    })

    test('leaving with unsaved changes asks to save or discard', async ({ page }) => {
      await loginAsAdmin(page)
      // Arrive in-app (as users do) so Back is an in-app navigation
      await openUserMenu(page)
      await page.getByRole('menuitem', { name: 'Admin settings' }).click()
      const admin = page.getByTestId('admin-view')
      await admin.getByRole('button', { name: 'App', exact: true }).click()
      await admin.getByLabel('Songs between bumpers').fill('4')

      await admin.getByRole('link', { name: 'Jukebox' }).click()
      const dialog = page.getByRole('dialog', { name: 'Unsaved changes' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Keep editing' }).click()
      await expect(page).toHaveURL(/\/admin/)
      await expect(admin.getByLabel('Songs between bumpers')).toHaveValue('4')

      // Browser Back is caught too
      await page.goBack()
      await expect(dialog).toBeVisible()
      await expect(page).toHaveURL(/\/admin/)
      await dialog.getByRole('button', { name: 'Discard' }).click()
      await expect(page).toHaveURL(/\/$/)
      expect(await interval(page)).toBe(5)
    })

    test('"Save" in the leave dialog saves, then leaves', async ({ page }) => {
      await loginAsAdmin(page)
      await page.goto('/admin?tab=app')
      const admin = page.getByTestId('admin-view')
      await admin.getByLabel('Songs between bumpers').fill('6')
      await admin.getByRole('link', { name: 'Jukebox' }).click()
      await page.getByRole('dialog', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click()
      await expect(page).toHaveURL(/\/$/)
      expect(await interval(page)).toBe(6)
    })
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
  test('colour theme, light or dark, and text size buttons', async ({ page }) => {
    await page.goto('/')
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Display settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Display settings' })

    // Black is the default
    const palette = dialog.getByRole('group', { name: 'Colour theme' })
    await expect(palette.getByRole('button', { name: 'Black' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'black')
    const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim())
    expect(await accent()).toBe('#2b2b2d')

    const mode = dialog.getByRole('group', { name: 'Light or dark' })
    await mode.getByRole('button', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim())).toBe('#000000')

    // Choosing Blue is remembered on this device
    await mode.getByRole('button', { name: 'Auto' }).click()
    await palette.getByRole('button', { name: 'Blue' }).click()
    await expect(page.locator('html')).not.toHaveAttribute('data-palette')
    expect(await accent()).toBe('#5980a6')
    await page.reload()
    await expect(page.locator('html')).not.toHaveAttribute('data-palette')
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Display settings' }).click()

    const sizes = dialog.getByRole('group', { name: 'Text size' })
    await sizes.getByRole('button', { name: '130%' }).click()
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('1.3')
    await sizes.getByRole('button', { name: '100%' }).click()
    expect(await page.evaluate(() => document.documentElement.style.zoom)).toBe('')
  })
})
