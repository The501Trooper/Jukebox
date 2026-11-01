import { test, expect } from '@playwright/test'
import { loginAsAdmin } from './helpers'

async function clearPendingQueue(page: import('@playwright/test').Page) {
  const queue = page.locator('[data-testid="queue-panel"]')
  const clearBtn = queue.getByRole('button', { name: 'Clear queue' })
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click()
    await queue.getByRole('button', { name: 'Confirm clear queue' }).click()
  }
}

async function addTrackToQueue(page: import('@playwright/test').Page, title: string) {
  const tree = page.locator('[data-testid="library-tree"]')
  await tree.getByLabel(`Add ${title} to queue`).click()
}

test.describe('Queue management', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
    await clearPendingQueue(page)

    // Pause playback so newly-enqueued pending items don't get consumed
    // mid-test by the (very short) fixture tracks actually playing through.
    const bar = page.locator('[data-testid="now-playing-bar"]')
    const pauseBtn = bar.getByRole('button', { name: 'Pause' })
    if (await pauseBtn.isVisible().catch(() => false)) {
      await pauseBtn.click().catch(() => {})
    }

    const tree = page.locator('[data-testid="library-tree"]')
    await tree.getByText('E2E Test Artist').click()
    await tree.getByText('E2E Test Album').click()
  })

  test('enqueue a track from the library and see it in the queue panel', async ({ page }) => {
    const queue = page.locator('[data-testid="queue-panel"]')
    const before = await queue.locator('[data-testid="queue-item"]').count()

    await addTrackToQueue(page, 'E2E Track One')

    const items = queue.locator('[data-testid="queue-item"]')
    await expect(items).toHaveCount(before + 1)
    await expect(items.last().getByTestId('queue-item-title')).toHaveText('E2E Track One')
  })

  test('drag-reorder two queue items', async ({ page }) => {
    const queue = page.locator('[data-testid="queue-panel"]')
    const items = queue.locator('[data-testid="queue-item"]')
    const startCount = await items.count()

    await addTrackToQueue(page, 'E2E Track One')
    await expect(items).toHaveCount(startCount + 1)

    await addTrackToQueue(page, 'E2E Track Two')
    await expect(items).toHaveCount(startCount + 2)

    const titles = items.locator('[data-testid="queue-item-title"]')

    const before = await titles.allTextContents()
    const oneIdx = before.lastIndexOf('E2E Track One')
    const twoIdx = before.lastIndexOf('E2E Track Two')
    expect(twoIdx).toBeGreaterThan(oneIdx)

    const twoItem = items.nth(twoIdx)
    const grip = twoItem.getByRole('button', { name: 'Drag to reorder' })
    const box = await grip.boundingBox()
    if (!box) throw new Error('Could not locate drag handle')

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 10 })
    await page.mouse.up()

    // Track Two should now sit before Track One among our two added items
    await expect(async () => {
      const after = await titles.allTextContents()
      const newOneIdx = after.lastIndexOf('E2E Track One')
      const newTwoIdx = after.lastIndexOf('E2E Track Two')
      expect(newTwoIdx).toBeLessThan(newOneIdx)
    }).toPass({ timeout: 5000 })
  })

  test('remove an item from the queue', async ({ page }) => {
    const queue = page.locator('[data-testid="queue-panel"]')
    const before = await queue.locator('[data-testid="queue-item"]').count()

    await addTrackToQueue(page, 'E2E Track One')

    const items = queue.locator('[data-testid="queue-item"]')
    await expect(items).toHaveCount(before + 1)

    const added = items.last()
    await added.hover()
    await added.getByRole('button', { name: 'Remove from queue' }).click()

    await expect(items).toHaveCount(before)
  })

  test('clear the queue removes pending items', async ({ page }) => {
    const queue = page.locator('[data-testid="queue-panel"]')
    const before = await queue.locator('[data-testid="queue-item"]').count()

    await addTrackToQueue(page, 'E2E Track One')
    await addTrackToQueue(page, 'E2E Track Two')
    await expect(queue.locator('[data-testid="queue-item"]')).toHaveCount(before + 2)

    await clearPendingQueue(page)

    await expect(queue.locator('[data-testid="queue-item"][data-status="pending"]')).toHaveCount(0)
  })
})

test.describe('Duplicate songs', () => {
  test('adding a song that is already queued says so instead of "Added"', async ({ page }) => {
    await page.route('**/api/queue', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 409, json: { detail: 'Song is already in the queue' } })
        : route.continue())
    await page.goto('/')
    const tree = page.locator('[data-testid="library-tree"]')
    await tree.getByText('E2E Test Artist').click()
    await tree.getByText('E2E Test Album').click()
    await addTrackToQueue(page, 'E2E Track One')

    await expect(page.getByText('"E2E Track One" is already in the queue')).toBeVisible()
    await expect(page.getByText('Added "E2E Track One" to queue')).toHaveCount(0)
  })
})
