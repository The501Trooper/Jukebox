import { test, expect } from '@playwright/test'

test.describe('Library browsing', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('expand Artist -> Album -> Track', async ({ page }) => {
    const tree = page.locator('[data-testid="library-tree"]')
    await expect(tree).toBeVisible()

    await tree.getByText('E2E Test Artist').click()
    await expect(tree.getByText('E2E Test Album')).toBeVisible()

    await tree.getByText('E2E Test Album').click()
    await expect(tree.getByText('E2E Track One')).toBeVisible()
    await expect(tree.getByText('E2E Track Two')).toBeVisible()
  })

  test('search finds a track by title', async ({ page }) => {
    const tree = page.locator('[data-testid="library-tree"]')
    await page.getByLabel('Search library').fill('E2E Track One')

    await expect(tree.getByText('E2E Track One')).toBeVisible()
    await expect(tree.getByText('E2E Test Artist')).toBeVisible()

    await page.getByLabel('Clear search').click()
    await expect(page.getByLabel('Search library')).toHaveValue('')
  })

  test('media type filter pills toggle', async ({ page }) => {
    const audioPill = page.getByRole('button', { name: 'Audio', exact: true })
    const videoPill = page.getByRole('button', { name: 'Video', exact: true })

    await videoPill.click()
    await expect(videoPill).toHaveAttribute('aria-pressed', 'true')

    await audioPill.click()
    await expect(audioPill).toHaveAttribute('aria-pressed', 'true')
    await expect(videoPill).toHaveAttribute('aria-pressed', 'false')
  })

  test('more filters panel opens and resets', async ({ page }) => {
    await page.getByRole('button', { name: 'More filters' }).click()
    await expect(page.getByLabel('Filter by genre')).toBeVisible()
    await expect(page.getByLabel('Filter by decade')).toBeVisible()

    await page.getByRole('button', { name: 'Reset filters' }).click()
    await expect(page.getByLabel('Filter by genre')).not.toBeVisible()
  })
})
