import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'
import { loginAsAdmin, openUserMenu, saveAdminSettings } from './helpers'

/*
 * /player is driven entirely by mocked state: the fixture tracks are 2 s
 * long, far too short to watch a title card or Up Next window against the
 * real playback loop. now-playing / queue / config are stubbed, and the
 * /ws/state socket is intercepted so tests can push events on demand.
 */

const TRACK_A = {
  media_id: 101, title: 'Northern Lights', artist_name: 'Aurora Band', album_title: 'Polar',
  type: 'audio', duration_seconds: 200, cover_url: '/api/library/media/101/cover', is_bumper: false,
  paused: false, position: 0,
}
const TRACK_B = {
  id: 102, title: 'Second Wind', artist_name: 'The Gales', album_title: 'Weather',
  type: 'audio', duration_seconds: 180, cover_url: '/api/library/media/102/cover', is_bumper: false,
}

function queueItem(id: number, mediaId: number, status: string, title: string, artist: string, addedBy: string) {
  return {
    id, media_id: mediaId, sort_order: id, status, title, artist_name: artist,
    cover_url: null, duration_seconds: 200, type: 'audio', added_by: addedBy, is_missing: false,
  }
}

interface Setup {
  nowPlaying?: object | null
  queue?: object[]
  upNextSeconds?: number
}

async function openPlayer(page: Page, { nowPlaying = TRACK_A, queue, upNextSeconds = 10 }: Setup = {}) {
  const items = queue ?? [
    queueItem(1, 101, 'playing', 'Northern Lights', 'Aurora Band', 'Sam'),
    queueItem(2, 102, 'pending', 'Second Wind', 'The Gales', 'Alex'),
  ]
  await page.route('**/api/now-playing', (r) => r.fulfill({ json: nowPlaying }))
  await page.route('**/api/queue', (r) => r.fulfill({ json: items }))
  await page.route('**/api/config', (r) =>
    r.fulfill({ json: { jukebox_name: 'Jukebox', player_up_next_seconds: upNextSeconds } }))
  // No backend here: unstubbed, the image fails and CoverArt shows its icon instead.
  await page.route('**/api/config/default-cover', (r) =>
    r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' }))

  let socket: WebSocketRoute | undefined
  await page.routeWebSocket('**/ws/state', (ws) => { socket = ws })

  await page.goto('/player')
  await expect.poll(() => socket !== undefined).toBe(true)
  // The app ignores a playback_tick for a track it hasn't loaded yet, so wait
  // for the now-playing sync before a test sends any.
  if (nowPlaying) await expect(page.getByTestId('player-empty')).toHaveCount(0)
  return {
    send: (msg: object) => socket!.send(JSON.stringify(msg)),
  }
}

test.describe('Player (/player)', () => {
  test('audio track shows the lower-third title card with who added it', async ({ page }) => {
    await openPlayer(page)

    const card = page.getByTestId('player-title-card')
    await expect(card).toHaveAttribute('data-visible', 'true')
    await expect(card).toContainText('Queued by Sam')
    await expect(card).toContainText('Northern Lights')
    await expect(card).toContainText('Aurora Band · Polar')
    await expect(page.getByTestId('player-cover')).toBeVisible()
  })

  test('audio: the cover dominates, and "Queued by" sits under the artist', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    const { send } = await openPlayer(page)
    send({ event: 'playback_tick', media_id: 101, position: 192, duration: 200 })
    await expect(page.getByTestId('player-up-next')).toHaveAttribute('data-visible', 'true')

    const cover = (await page.getByTestId('player-cover').boundingBox())!
    expect(cover.height).toBeGreaterThanOrEqual(1080 * 0.78)

    const card = page.getByTestId('player-title-card')
    const box = (await card.boundingBox())!
    const next = (await page.getByTestId('player-up-next').boundingBox())!
    // Title and Up Next stay left of the cover, Up Next under the title
    expect(box.x + box.width).toBeLessThanOrEqual(cover.x)
    expect(next.x + next.width).toBeLessThanOrEqual(cover.x)
    expect(next.y).toBeGreaterThanOrEqual(box.y + box.height)

    const artist = (await card.getByText('Aurora Band · Polar').boundingBox())!
    const added = (await card.getByText('Queued by Sam').boundingBox())!
    expect(added.y).toBeGreaterThan(artist.y)
  })

  test('Up Next appears only in the last N seconds of the track', async ({ page }) => {
    const { send } = await openPlayer(page)
    const upNext = page.getByTestId('player-up-next')

    send({ event: 'playback_tick', media_id: 101, position: 20, duration: 200 })
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10')
    await expect(upNext).toHaveAttribute('data-visible', 'false')

    send({ event: 'playback_tick', media_id: 101, position: 192, duration: 200 })
    await expect(upNext).toHaveAttribute('data-visible', 'true')
    await expect(upNext).toContainText('Up next')
    await expect(upNext).toContainText('Queued by Alex')
    await expect(upNext).toContainText('Second Wind')
    await expect(upNext).toContainText('The Gales')
  })

  test('Up Next never shows when the admin setting is 0', async ({ page }) => {
    const { send } = await openPlayer(page, { upNextSeconds: 0 })

    send({ event: 'playback_tick', media_id: 101, position: 199, duration: 200 })
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
    await expect(page.getByTestId('player-up-next')).toHaveAttribute('data-visible', 'false')
  })

  test('track change fades the card out and swaps in the new track', async ({ page }) => {
    const { send } = await openPlayer(page)
    const card = page.getByTestId('player-title-card')
    await expect(card).toContainText('Northern Lights')

    send({ event: 'now_playing_changed', media: TRACK_B })
    // Display is held back ~1.5 s to match the speakers, then a 700 ms fade
    await expect(card).toContainText('Second Wind', { timeout: 5000 })
    await expect(card).toContainText('The Gales · Weather')
    await expect(card).toHaveAttribute('data-visible', 'true')
  })

  test('video shows a "Video" lower-third that fades after 5 s', async ({ page }) => {
    await openPlayer(page, {
      nowPlaying: { ...TRACK_A, type: 'video' },
      queue: [queueItem(1, 101, 'playing', 'Northern Lights', 'Aurora Band', 'Sam')],
    })

    const card = page.getByTestId('player-title-card')
    await expect(card).toHaveAttribute('data-visible', 'true')
    await expect(card).toContainText('Video')
    await expect(card).toContainText('Queued by Sam')
    await expect(page.getByTestId('player-cover')).toHaveCount(0)
    await expect(card).toHaveAttribute('data-visible', 'false', { timeout: 8000 })
  })

  test('bumpers hide the title card and Up Next', async ({ page }) => {
    const { send } = await openPlayer(page, {
      nowPlaying: { ...TRACK_A, type: 'video', is_bumper: true },
      queue: [queueItem(2, 102, 'pending', 'Second Wind', 'The Gales', 'Alex')],
    })

    send({ event: 'playback_tick', media_id: 101, position: 195, duration: 200 })
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '98')
    await expect(page.getByTestId('player-title-card')).toHaveAttribute('data-visible', 'false')
    await expect(page.getByTestId('player-up-next')).toHaveAttribute('data-visible', 'false')
  })

  test('empty queue shows the fallback image and "Nothing queued"', async ({ page }) => {
    await openPlayer(page, { nowPlaying: null, queue: [] })

    const empty = page.getByTestId('player-empty')
    await expect(empty).toContainText('Nothing queued')
    await expect(empty).toContainText('Add tracks from the library to begin')
    await expect(empty.locator('img')).toHaveAttribute('src', '/api/config/default-cover')
  })
})

test.describe('Player settings', () => {
  test.afterEach(async ({ page }) => {
    await page.request.patch('/api/admin/config', { data: { player_up_next_seconds: 10 } })
  })

  test('admin sets the Up Next duration in Admin → App and /player reads it', async ({ page }) => {
    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Admin settings' }).click()
    const settings = page.getByTestId('admin-view')
    await settings.getByRole('button', { name: 'App', exact: true }).click()

    const field = settings.getByLabel('Up Next card')
    await expect(field).toHaveValue('10')
    await field.fill('0')
    await expect(settings.getByText('Turned off. The Player never shows the Up Next card.')).toBeVisible()
    await saveAdminSettings(page)

    const res = await page.request.get('/api/config')
    expect((await res.json()).player_up_next_seconds).toBe(0)
  })
})
