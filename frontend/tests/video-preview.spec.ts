import { test, expect, type Page } from '@playwright/test'
import { loginAsAdmin, saveAdminSettings } from './helpers'

/*
 * The dev server has no HLS stream, so these check the setting logic: whether
 * the card renders the video canvas or the cover. Real frame mirroring was
 * verified against a Docker build (docs/research/now-playing-video-preview.md).
 */
const VIDEO = {
  media_id: 501, title: 'Moving Picture', artist_name: 'Preview Test', album_title: null,
  type: 'video', duration_seconds: 90, cover_url: null, is_bumper: false, paused: false, position: 5,
}

async function nowPlayingVideo(page: Page, kioskVideoPreview = true) {
  await page.route('**/api/now-playing', (r) => r.fulfill({ json: VIDEO }))
  await page.route('**/api/config', (r) =>
    r.fulfill({ json: { jukebox_name: 'Jukebox', player_up_next_seconds: 10, player_name: '', kiosk_video_preview: kioskVideoPreview } }))
}

const card = (page: Page) => page.getByTestId('now-playing-bar')

test.describe('Video in the Now Playing card', () => {
  test('is on by default, and each person can turn it off in Display settings', async ({ page }) => {
    await nowPlayingVideo(page)
    await page.goto('/')
    await expect(card(page).getByTestId('now-playing-video')).toBeVisible()

    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByRole('menuitem', { name: 'Display settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Display settings' })
    const toggle = dialog.getByRole('switch', { name: 'Video in Now Playing card' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(card(page).getByTestId('now-playing-video')).toHaveCount(0)

    // Remembered on this device
    await page.reload()
    await expect(card(page).getByText('Moving Picture')).toBeVisible()
    await expect(card(page).getByTestId('now-playing-video')).toHaveCount(0)
  })

  test('audio tracks always show the cover', async ({ page }) => {
    await page.route('**/api/now-playing', (r) => r.fulfill({ json: { ...VIDEO, type: 'audio' } }))
    await page.goto('/')
    await expect(card(page).getByText('Moving Picture')).toBeVisible()
    await expect(card(page).getByTestId('now-playing-video')).toHaveCount(0)
  })

  test('the kiosk follows the admin setting and cannot change it', async ({ page }) => {
    await nowPlayingVideo(page, false)
    await page.goto('/')
    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByRole('menuitem', { name: 'Switch to kiosk mode' }).click()
    await expect(page.getByRole('button', { name: 'Device menu' })).toBeVisible()
    await expect(card(page).getByText('Moving Picture')).toBeVisible()
    await expect(card(page).getByTestId('now-playing-video')).toHaveCount(0)

    await page.getByRole('button', { name: 'Device menu' }).click()
    await page.getByRole('menuitem', { name: 'Display settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Display settings' })
    const toggle = dialog.getByRole('switch', { name: 'Video in Now Playing card' })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(toggle).toBeDisabled()
    await expect(dialog).toContainText('Set by an admin for the kiosk')
  })

  test('admin turns it off for the kiosk in Admin settings → App', async ({ page }) => {
    await loginAsAdmin(page)
    await page.goto('/admin?tab=app')
    const admin = page.getByTestId('admin-view')
    const toggle = admin.getByRole('switch', { name: 'Video in Now Playing card' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await saveAdminSettings(page)
    expect((await (await page.request.get('/api/config')).json()).kiosk_video_preview).toBe(false)
    await page.request.patch('/api/admin/config', { data: { kiosk_video_preview: true } })
  })
})
