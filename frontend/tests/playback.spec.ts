import { test, expect } from '@playwright/test'
import { loginAsAdmin } from './helpers'

async function clearQueueIfNeeded(page: import('@playwright/test').Page) {
  const queue = page.locator('[data-testid="queue-panel"]')
  const clearBtn = queue.getByRole('button', { name: 'Clear queue' })
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click()
    await queue.getByRole('button', { name: 'Confirm clear queue' }).click()
  }
}

test.describe('Playback controls', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
    await clearQueueIfNeeded(page)

    const tree = page.locator('[data-testid="library-tree"]')
    await tree.getByText('E2E Test Artist').click()
    await tree.getByText('E2E Test Album').click()
    await tree.getByLabel('Add E2E Track One to queue').click()
    await tree.getByLabel('Add E2E Track Two to queue').click()

    // Give the backend's playback loop time to pick up the queue and start FFmpeg
    const bar = page.locator('[data-testid="now-playing-bar"]')
    await expect(bar.getByText(/E2E Track (One|Two)/)).toBeVisible({ timeout: 30000 })
  })

  test('pause and resume toggle the play/pause button', async ({ page }) => {
    const bar = page.locator('[data-testid="now-playing-bar"]')

    const pauseBtn = bar.getByRole('button', { name: 'Pause' })
    await expect(pauseBtn).toBeVisible({ timeout: 15000 })
    await pauseBtn.click()

    const playBtn = bar.getByRole('button', { name: 'Resume' })
    await expect(playBtn).toBeVisible({ timeout: 10000 })

    await playBtn.click()
    await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 10000 })
  })

  test('volume slider updates the displayed percentage', async ({ page }) => {
    const bar = page.locator('[data-testid="now-playing-bar"]')

    await bar.getByRole('button', { name: /^Speaker volume/ }).click()
    const slider = bar.getByLabel('Volume level')
    await expect(slider).toBeVisible()

    await slider.fill('30')
    await expect(bar.getByText('30%', { exact: true })).toBeVisible()
    await expect(bar.getByRole('button', { name: 'Speaker volume, 30 percent' })).toBeVisible()
  })

  test('skip advances to the next track', async ({ page }) => {
    const bar = page.locator('[data-testid="now-playing-bar"]')
    const titleBefore = await bar.getByTestId('now-playing-title').textContent()

    await bar.getByRole('button', { name: 'Skip forward' }).click()

    await expect(async () => {
      const titleAfter = await bar.getByTestId('now-playing-title').textContent()
      expect(titleAfter).not.toBe(titleBefore)
    }).toPass({ timeout: 20000 })
  })
})
