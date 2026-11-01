import { test, expect } from '@playwright/test'
import { loginAsAdmin } from './helpers'

const item = (id: number, title: string) => ({
  item_id: id, media_id: 100 + id, title, artist_name: 'AC/DC', cover_url: `/api/library/media/${100 + id}/cover`,
  duration_seconds: 200, type: 'audio', sort_order: id,
})

test.describe('Playlist builder', () => {
  // A tablet: touch, no mouse, so nothing can be revealed by hovering
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })

  test('remove buttons are always shown and remove the item', async ({ page }) => {
    await page.route('**/api/playlists/7', (r) => r.fulfill({
      json: { id: 7, name: 'Road trip', items: [item(1, 'Hells Bells'), item(2, 'Thunderstruck')] },
    }))
    let deleted = ''
    await page.route('**/api/playlists/7/items/*', (r) => {
      if (r.request().method() !== 'DELETE') return r.continue()
      deleted = new URL(r.request().url()).pathname
      return r.fulfill({ status: 204 })
    })

    await loginAsAdmin(page)
    await page.goto('/playlists?id=7')

    const removeHells = page.getByRole('button', { name: 'Remove Hells Bells from playlist' })
    await expect(removeHells).toBeVisible()
    await expect(page.getByRole('button', { name: 'Remove Thunderstruck from playlist' })).toBeVisible()

    await removeHells.tap()
    await expect(removeHells).toHaveCount(0)
    expect(deleted).toBe('/api/playlists/7/items/1')
    await expect(page.getByText('Thunderstruck')).toBeVisible()
  })
})
