import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'

/*
 * While idle or paused, stream.m3u8 still lists the last track's segments.
 * Loading it replays them with sound, so a page opened in those states must
 * not fetch the stream until the server says something is playing.
 */

const TRACK = {
  media_id: 101, title: 'Northern Lights', artist_name: 'Aurora Band', album_title: 'Polar',
  type: 'audio', duration_seconds: 200, cover_url: '/api/library/media/101/cover', is_bumper: false,
  position: 0,
}
const WS_TRACK = {
  id: 101, title: TRACK.title, artist_name: TRACK.artist_name, album_title: TRACK.album_title,
  type: TRACK.type, duration_seconds: TRACK.duration_seconds, cover_url: TRACK.cover_url, is_bumper: false,
}

async function openPlayer(page: Page, nowPlaying: object | null) {
  let manifestRequests = 0
  await page.route('**/stream.m3u8', (r) => {
    manifestRequests += 1
    return r.fulfill({ status: 404 })
  })
  await page.route('**/api/now-playing', (r) => r.fulfill({ json: nowPlaying }))
  await page.route('**/api/queue', (r) => r.fulfill({ json: [] }))

  let socket: WebSocketRoute | undefined
  await page.routeWebSocket('**/ws/state', (ws) => { socket = ws })

  const synced = page.waitForResponse('**/api/now-playing')
  await page.goto('/player')
  await synced
  return {
    manifestRequests: () => manifestRequests,
    send: (msg: object) => socket!.send(JSON.stringify(msg)),
  }
}

test.describe('Stream loading follows the server state', () => {
  test('opened while idle: no stream request until a track starts', async ({ page }) => {
    const { manifestRequests, send } = await openPlayer(page, null)

    await page.waitForTimeout(6000)
    expect(manifestRequests()).toBe(0)

    send({ event: 'now_playing_changed', media: WS_TRACK })
    await expect.poll(manifestRequests, { timeout: 8000 }).toBeGreaterThan(0)
  })

  test('opened while paused: no stream request until resume', async ({ page }) => {
    const { manifestRequests, send } = await openPlayer(page, { ...TRACK, paused: true })

    await page.waitForTimeout(6000)
    expect(manifestRequests()).toBe(0)

    send({ event: 'playback_resumed' })
    await expect.poll(manifestRequests, { timeout: 8000 }).toBeGreaterThan(0)
  })

  test('opened while playing: the stream loads', async ({ page }) => {
    const { manifestRequests } = await openPlayer(page, { ...TRACK, paused: false })

    await expect.poll(manifestRequests, { timeout: 8000 }).toBeGreaterThan(0)
  })
})

/*
 * A track that ends on its own leaves the rest of the song and 4 s of silence
 * in each player's buffer. Pausing on the track change clipped the end of the
 * song for any player more than ~3.5 s behind, so only a skip pauses at once.
 */
test.describe('Track change', () => {
  const NEXT = { ...WS_TRACK, id: 102, title: 'Second Wind' }

  async function pausesOnChange(page: Page, lastTick: number): Promise<number> {
    await page.addInitScript(() => {
      const w = window as unknown as { pauseCalls: number }
      w.pauseCalls = 0
      const pause = HTMLMediaElement.prototype.pause
      HTMLMediaElement.prototype.pause = function () { w.pauseCalls += 1; return pause.call(this) }
    })
    const { send } = await openPlayer(page, { ...TRACK, paused: false })
    await expect(page.getByTestId('player-empty')).toHaveCount(0)  // the app ignores ticks before the sync
    send({ event: 'playback_tick', media_id: 101, position: lastTick, duration: 200 })
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(Math.round(lastTick / 2)))
    const before = await page.evaluate(() => (window as unknown as { pauseCalls: number }).pauseCalls)

    send({ event: 'now_playing_changed', media: NEXT })
    await page.waitForTimeout(500)
    return await page.evaluate(() => (window as unknown as { pauseCalls: number }).pauseCalls) - before
  }

  test('a natural end lets the buffer play out', async ({ page }) => {
    expect(await pausesOnChange(page, 200)).toBe(0)
  })

  test('a skip pauses at once', async ({ page }) => {
    expect(await pausesOnChange(page, 50)).toBeGreaterThan(0)
  })
})
