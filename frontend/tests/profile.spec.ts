import { test, expect } from '@playwright/test'
import { loginAsAdmin, openUserMenu } from './helpers'

const entry = (id: number, title: string, artist: string, plays: number) => ({
  media_id: id, title, artist_name: artist, cover_url: `/api/library/media/${id}/cover`, play_count: plays, last_played_at: '2026-11-01T12:00:00Z',
})

test.describe('Profile & history', () => {
  test('shows who you are, and Recent / Top lists that add to the queue', async ({ page }) => {
    await page.route('**/api/history/recent*', (r) => r.fulfill({ json: [entry(1, 'Hells Bells', 'AC/DC', 1)] }))
    await page.route('**/api/history/top*', (r) => r.fulfill({ json: [entry(2, 'Dancing Queen', 'ABBA', 12), entry(1, 'Hells Bells', 'AC/DC', 3)] }))
    let posted: unknown = null
    await page.route('**/api/queue', (r) => {
      if (r.request().method() !== 'POST') return r.continue()
      posted = r.request().postDataJSON()
      return r.fulfill({ status: 409, json: { detail: 'Song is already in the queue' } })
    })

    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Profile & history' }).click()
    const dialog = page.getByRole('dialog', { name: 'Profile' })
    await expect(dialog.getByRole('heading', { name: 'Profile & history' })).toBeVisible()
    await expect(dialog).toContainText('e2eadmin')
    await expect(dialog).toContainText('Admin')

    const sections = dialog.getByRole('group', { name: 'Profile sections' })
    await sections.getByRole('button', { name: 'Top' }).click()
    const rows = dialog.getByRole('listitem')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('Dancing Queen')
    await expect(rows.first()).toContainText('12 plays')

    await sections.getByRole('button', { name: 'Recent' }).click()
    await expect(rows).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Add Hells Bells to queue' }).click()
    await expect.poll(() => posted).toEqual({ media_id: 1 })
    // Same feedback as the library, including the duplicate message
    await expect(page.getByText('"Hells Bells" is already in the queue')).toBeVisible()
  })

  test('first name can be edited; Escape cancels the edit without closing', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Profile & history' }).click()
    const dialog = page.getByRole('dialog', { name: 'Profile' })
    await dialog.getByRole('button', { name: 'Edit first name' }).click()
    await expect(dialog.getByLabel('First name')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit first name' })).toBeVisible()
  })
})
