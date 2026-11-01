import { test, expect } from '@playwright/test'
import { loginAsAdmin, openUserMenu } from './helpers'

test.describe('YouTube downloader modal', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
    await page.getByRole('button', { name: 'Download from YouTube' }).click()
  })

  test('audio mode blocks regular playlists', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await dialog.getByRole('button', { name: 'Audio', exact: true }).click()
    await dialog.getByLabel('YouTube URL').fill('https://www.youtube.com/playlist?list=PLabc123')
    await expect(dialog.getByText(/Playlists aren't supported/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Download', exact: true })).toBeDisabled()
  })

  test('audio mode blocks mobile playlists and non-YouTube links', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await dialog.getByRole('button', { name: 'Audio', exact: true }).click()
    const input = dialog.getByLabel('YouTube URL')
    await input.fill('https://m.youtube.com/playlist?list=PLabc123')
    await expect(dialog.getByText(/Playlists aren't supported/)).toBeVisible()
    await input.fill('youtube.com/playlist?list=PLabc123')
    await expect(dialog.getByText(/Playlists aren't supported/)).toBeVisible()
    await input.fill('https://example.com/song.mp3')
    await expect(dialog.getByText(/Only YouTube/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Download', exact: true })).toBeDisabled()
  })

  test('audio mode accepts an album link and posts mode=audio', async ({ page }) => {
    let body: unknown = null
    await page.route('**/api/admin/ytdlp', async (route) => {
      body = route.request().postDataJSON()
      await route.fulfill({ status: 202, json: { status: 'started' } })
    })
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await dialog.getByRole('button', { name: 'Audio', exact: true }).click()
    await dialog.getByLabel('YouTube URL').fill('https://music.youtube.com/playlist?list=OLAK5uy_abcDEF123&si=x')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await expect(dialog.getByText('Downloading…')).toBeVisible()
    expect(body).toEqual({ url: 'https://music.youtube.com/playlist?list=OLAK5uy_abcDEF123', mode: 'audio' })
  })

  test('video mode still asks for artist and title', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await expect(dialog.getByRole('button', { name: 'Video', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByLabel('YouTube URL').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    await dialog.getByRole('button', { name: 'Next →' }).click()
    await expect(dialog.getByLabel('Artist')).toBeVisible()
    await expect(dialog.getByLabel('Title')).toBeVisible()
  })
})

test.describe('Convert downloads to preferred format', () => {
  test('shows the count and starts a conversion after confirming', async ({ page }) => {
    await page.route('**/api/admin/ytdlp/convert/preview', (route) =>
      route.fulfill({ json: { audio: 5, video: 9, total: 14, running: false } }))
    let started = false
    await page.route('**/api/admin/ytdlp/convert', async (route) => {
      started = route.request().method() === 'POST'
      await route.fulfill({ status: 202, json: { status: 'started' } })
    })

    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Downloader', exact: true }).click()

    await expect(settings.getByText("14 downloaded files aren't in your preferred formats (9 video, 5 audio).")).toBeVisible()
    await settings.getByRole('button', { name: 'Convert…' }).click()
    const confirm = settings.getByRole('alertdialog', { name: 'Confirm conversion' })
    await expect(confirm.getByText(/Originals are replaced/)).toBeVisible()
    await confirm.getByRole('button', { name: 'Convert 14 files' }).click()
    await expect.poll(() => started).toBe(true)
    await expect(confirm).not.toBeVisible()
  })
})

test.describe('Cookies from browser', () => {
  test('admin picks a browser and it saves', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Downloader', exact: true }).click()

    const select = settings.getByLabel('Cookies from browser')
    await expect(select).toBeEnabled()
    await expect(select.locator('option[value="chrome"]')).toBeDisabled()
    await expect(select.locator('option[value="edge"]')).toBeDisabled()
    await select.selectOption('firefox')
    await expect(settings.getByText('Saved')).toBeVisible()

    await page.reload()
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await settings.getByRole('button', { name: 'Downloader', exact: true }).click()
    await expect(settings.getByLabel('Cookies from browser')).toHaveValue('firefox')
    await settings.getByLabel('Cookies from browser').selectOption('')
    await expect(settings.getByText('Saved')).toBeVisible()
  })
})
