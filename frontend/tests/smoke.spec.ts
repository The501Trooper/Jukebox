import { test, expect } from '@playwright/test'

test.describe('Smoke tests', () => {
  test.beforeEach(async ({ page }) => {
    // Suppress expected API errors (backend may not be running)
    page.on('console', () => {})
    await page.goto('/')
  })

  test('page loads without crash', async ({ page }) => {
    await expect(page).toHaveTitle(/Jukebox/)
  })

  test('stream player video element is in the DOM', async ({ page }) => {
    const video = page.locator('[data-testid="stream-player"]')
    await expect(video).toBeAttached()
  })

  test('library panel is visible', async ({ page }) => {
    const panel = page.locator('[data-testid="library-panel"]')
    await expect(panel).toBeVisible()
  })

  test('queue panel section is present', async ({ page }) => {
    const panel = page.locator('[data-testid="queue-panel-section"]')
    await expect(panel).toBeAttached()
  })

  test('now-playing bar is at bottom of viewport', async ({ page }) => {
    const bar = page.locator('[data-testid="now-playing-bar"]')
    await expect(bar).toBeVisible()
    const box = await bar.boundingBox()
    const viewportSize = page.viewportSize()!
    // Bar should be in the lower portion of the screen
    expect(box!.y + box!.height).toBeGreaterThan(viewportSize.height * 0.7)
  })

  test('library tree is rendered', async ({ page }) => {
    const tree = page.locator('[data-testid="library-tree"]')
    await expect(tree).toBeVisible()
  })

  test('queue panel container is rendered', async ({ page }) => {
    const queue = page.locator('[data-testid="queue-panel"]')
    await expect(queue).toBeVisible()
  })
})
