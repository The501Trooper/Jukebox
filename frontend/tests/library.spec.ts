import { test, expect, type Page } from '@playwright/test'

const tree = (page: Page) => page.locator('[data-testid="library-tree"]')
// Tablet/desktop: the search bar opens from a Search button
const openSearch = (page: Page) => tree(page).getByRole('button', { name: 'Search', exact: true }).click()

test.describe('Library browsing', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('expand Artist -> Album -> Track', async ({ page }) => {
    await expect(tree(page)).toBeVisible()
    await expect(tree(page).getByText(/^Artists · \d+$/)).toBeVisible()

    await tree(page).getByText('E2E Test Artist').click()
    await expect(tree(page).getByText('E2E Test Album')).toBeVisible()

    await tree(page).getByText('E2E Test Album').click()
    await expect(tree(page).getByText('E2E Track One')).toBeVisible()
    await expect(tree(page).getByText('E2E Track Two')).toBeVisible()
    await expect(tree(page).getByRole('button', { name: 'E2E Test Album' })).toHaveAttribute('aria-expanded', 'true')
  })

  test("an artist's Music videos folder comes before their albums", async ({ page }) => {
    const videos = await (await page.request.get('/api/library/videos/unattributed')).json()
    expect(videos.length).toBeGreaterThan(0)
    await page.route('**/api/library/artists/*/videos', (route) => route.fulfill({ json: videos }))

    await tree(page).getByText('E2E Test Artist').click()
    await expect(tree(page).getByRole('button', { name: /^Music videos/ })).toBeVisible()
    const nodes = await tree(page).locator('.lib-node').allInnerTexts()
    const mv = nodes.findIndex((t) => t.startsWith('Music videos'))
    const album = nodes.findIndex((t) => t.startsWith('E2E Test Album'))
    expect(mv).toBeGreaterThan(-1)
    expect(album).toBeGreaterThan(mv)
  })

  test('Search button opens the search bar; close and Escape put it away', async ({ page }) => {
    await expect(page.getByLabel('Search library')).toHaveCount(0)
    await expect(tree(page).getByText(/^Artists · \d+$/)).toBeVisible()

    await openSearch(page)
    const box = page.getByLabel('Search library')
    await expect(box).toBeFocused()
    await expect(tree(page).getByRole('button', { name: 'Title', exact: true })).toBeVisible()
    await expect(tree(page).getByRole('button', { name: /^Filters/ })).toBeVisible()

    await box.fill('E2E Track One')
    await expect(page.getByTestId('search-results')).toBeVisible()
    await tree(page).getByRole('button', { name: 'Close search' }).click()
    await expect(box).toHaveCount(0)
    await expect(page.getByTestId('search-results')).toHaveCount(0)
    await expect(tree(page).getByText(/^Artists · \d+$/)).toBeVisible()

    // Reopens empty; Escape closes it too
    await openSearch(page)
    await expect(box).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
  })

  test('search finds a track by title, grouped with counts', async ({ page }) => {
    await openSearch(page)
    await page.getByLabel('Search library').fill('E2E Track One')

    const results = page.getByTestId('search-results')
    const tracks = results.getByRole('region', { name: 'Tracks' })
    await expect(tracks.getByText(/^Tracks · \d+$/)).toBeVisible()
    await expect(tracks.getByText('E2E Track One', { exact: true })).toBeVisible()
    await expect(tracks.getByText(/^E2E Test Artist · E2E Test Album · \d+:\d\d$/).first()).toBeVisible()

    await page.getByLabel('Close search').click()
    await expect(page.getByLabel('Search library')).toHaveCount(0)
    await expect(results).toHaveCount(0)
  })

  test('no results shows the reset hint', async ({ page }) => {
    await openSearch(page)
    await page.getByLabel('Search library').fill('zzzz-nothing-matches')
    await expect(tree(page)).toContainText('No results. Try another scope or reset the filters.')
  })

  test('scope chips are a single choice', async ({ page }) => {
    await openSearch(page)
    const scope = page.getByRole('group', { name: 'Search in' })
    await expect(scope.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await scope.getByRole('button', { name: 'Artist' }).click()
    await expect(scope.getByRole('button', { name: 'Artist' })).toHaveAttribute('aria-pressed', 'true')
    await expect(scope.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false')
  })

  test('artist result chevron jumps to the artist in the tree', async ({ page }) => {
    await openSearch(page)
    await page.getByLabel('Search library').fill('E2E Test Artist')
    const artists = page.getByTestId('search-results').getByRole('region', { name: 'Artists' })
    await artists.getByRole('button', { name: /E2E Test Artist/ }).click()

    await expect(page.getByLabel('Search library')).toHaveValue('')
    await expect(tree(page).getByRole('button', { name: 'E2E Test Artist' })).toHaveAttribute('aria-expanded', 'true')
    await expect(tree(page).getByText('E2E Test Album')).toBeVisible()
  })

  test('filters: media type, count, sort and reset', async ({ page }) => {
    await openSearch(page)
    const filtersBtn = page.getByRole('button', { name: /^Filters/ })
    await filtersBtn.click()
    await expect(page.getByLabel('Filter by genre')).toBeVisible()
    await expect(page.getByLabel('Filter by decade')).toBeVisible()

    const media = page.getByRole('group', { name: 'Media type' })
    await media.getByRole('button', { name: 'Video' }).click()
    await expect(media.getByRole('button', { name: 'Video' })).toHaveAttribute('aria-pressed', 'true')
    await expect(filtersBtn).toHaveText('Filters · 1')

    await page.getByRole('button', { name: 'Sort: A to Z' }).click()
    await expect(page.getByRole('button', { name: 'Sort: Z to A' })).toBeVisible()
    await expect(filtersBtn).toHaveText('Filters · 2')

    await page.getByRole('button', { name: 'Reset filters' }).click()
    await expect(filtersBtn).toHaveText('Filters')
    await expect(media.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('the A–Z rail dims letters with no artists', async ({ page }) => {
    const rail = page.getByTestId('alpha-rail')
    await expect(rail).toBeVisible()
    // Fixture artists start with E; nothing starts with Q
    await expect(rail.getByRole('option', { name: 'Jump to artists starting with E' })).not.toHaveAttribute('aria-disabled', 'true')
    await expect(rail.getByRole('option', { name: 'Jump to artists starting with Q' })).toHaveAttribute('aria-disabled', 'true')
    await rail.getByRole('option', { name: 'Jump to artists starting with E' }).click()
    await expect(rail.getByRole('option', { name: 'Jump to artists starting with E' })).toHaveAttribute('aria-selected', 'true')
  })
})

test.describe('Library on a phone', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 })
  })

  test('bottom tabs: Queue first, Search focuses the box, Library hides it', async ({ page }) => {
    await page.goto('/')
    const tabs = page.getByTestId('tab-bar')
    await expect(tabs.getByRole('button', { name: /^Queue/ })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('queue-panel')).toBeVisible()
    await expect(page.getByTestId('library-panel')).toBeHidden()

    await tabs.getByRole('button', { name: 'Search' }).click()
    await expect(page.getByLabel('Search library')).toBeFocused()
    await expect(tree(page)).toContainText('Find something to play')
    await expect(page.getByTestId('queue-panel')).toBeHidden()

    await tabs.getByRole('button', { name: 'Library' }).click()
    await expect(page.getByLabel('Search library')).toHaveCount(0)
    await expect(tree(page).getByText('E2E Test Artist')).toBeVisible()
  })

  test('a search result chevron switches to the Library tab', async ({ page }) => {
    await page.goto('/')
    const tabs = page.getByTestId('tab-bar')
    await tabs.getByRole('button', { name: 'Search' }).click()
    await page.getByLabel('Search library').fill('E2E Test Artist')
    await page.getByTestId('search-results').getByRole('region', { name: 'Artists' })
      .getByRole('button', { name: /E2E Test Artist/ }).click()

    await expect(tabs.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
    await expect(tree(page).getByText('E2E Test Album')).toBeVisible()
  })

  test('slim Now Playing bar shows off the Queue tab and leads back to it', async ({ page }) => {
    // Stub the socket so the live playback loop can't replace the stubbed track
    await page.routeWebSocket('**/ws/state', () => { /* no live events */ })
    await page.route('**/api/now-playing', (r) => r.fulfill({
      json: {
        media_id: 1, title: 'Slim Bar Song', artist_name: 'E2E Test Artist', album_title: 'E2E Test Album',
        type: 'audio', duration_seconds: 200, cover_url: '/api/config/default-cover', position: 20,
      },
    }))
    await page.goto('/')
    const tabs = page.getByTestId('tab-bar')
    await expect(page.getByTestId('slim-now-playing')).toHaveCount(0)

    await tabs.getByRole('button', { name: 'Library' }).click()
    const slim = page.getByTestId('slim-now-playing')
    await expect(slim).toContainText('Slim Bar Song')
    await slim.click()
    await expect(tabs.getByRole('button', { name: /^Queue/ })).toHaveAttribute('aria-current', 'page')
  })
})
