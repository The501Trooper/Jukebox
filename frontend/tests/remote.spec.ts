import { test, expect } from '@playwright/test'

test.describe('Remote cue', () => {
  test('header explains that this device is silent', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: /This screen is silent/ }).click()

    const dialog = page.getByRole('dialog', { name: 'Why is this device silent?' })
    await expect(dialog).toContainText('This device is a remote')
    await expect(dialog.getByRole('button', { name: 'Use this device as the Player' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Got it' }).click()
    await expect(dialog).toHaveCount(0)
  })

  test('the cue uses the admin-set Player name', async ({ page }) => {
    await page.route('**/api/config', (r) =>
      r.fulfill({ json: { jukebox_name: 'Jukebox', player_up_next_seconds: 10, player_name: 'Living Room TV' } }))
    await page.goto('/')
    await expect(page.getByRole('button', { name: /Sound plays on the Living Room TV/ })).toBeVisible()
  })

  test('a phone held upright has no cue (no room)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Where the sound plays' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /This screen is silent/ })).toHaveCount(0)
  })

  test('a phone on its side gets the compact Player-name cue', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 360 })
    await page.goto('/')
    await page.getByRole('button', { name: 'Where the sound plays' }).click()
    await expect(page.getByRole('dialog', { name: 'Why is this device silent?' })).toBeVisible()
  })

  test('a tablet held upright keeps the full cue', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await page.goto('/')
    await expect(page.getByRole('button', { name: /This screen is silent/ })).toBeVisible()
  })
})

test.describe('Guest allowance', () => {
  test('guests see how many songs they can still add', async ({ page }) => {
    await page.route('**/api/queue/guest-allowance', (r) => r.fulfill({ json: { limit: 3, remaining: 2 } }))
    await page.goto('/')
    await expect(page.getByTestId('guest-allowance')).toHaveText('You can add 2 more songs this hour as a guest')
  })

  test('at the limit every add button is disabled', async ({ page }) => {
    await page.route('**/api/queue/guest-allowance', (r) => r.fulfill({ json: { limit: 3, remaining: 0 } }))
    await page.goto('/')
    await expect(page.getByTestId('guest-allowance')).toHaveText('Guest limit reached for this hour. Sign in for more')

    const tree = page.locator('[data-testid="library-tree"]')
    await tree.getByText('E2E Test Artist').click()
    await tree.getByText('E2E Test Album').click()
    await expect(tree.getByLabel('Add E2E Track One to queue')).toBeDisabled()
  })

  test('guests get no transport controls, just the Advanced note', async ({ page }) => {
    await page.goto('/')
    const card = page.locator('[data-testid="now-playing-bar"]')
    await expect(card).toContainText('Pause and skip need an Advanced account.')
    await expect(card.getByRole('button', { name: 'Skip forward' })).toHaveCount(0)
  })
})
