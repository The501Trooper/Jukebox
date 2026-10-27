import { test, expect, type Page } from '@playwright/test'
import { loginAsAdmin } from './helpers'

/*
 * Queue-column UI against an in-test fake of /api/queue. The real backend's
 * playback loop plays the 2 s fixture tracks straight through (pause can't
 * suspend FFmpeg on native Windows), so pending items vanish mid-test there.
 * Auth still goes to the real backend; the WebSocket is stubbed so no live
 * queue_updated events interfere.
 */

interface FakeItem {
  id: number
  media_id: number
  sort_order: number
  status: 'pending' | 'playing'
  title: string
  artist_name: string
  cover_url: null
  duration_seconds: number
  type: 'audio'
  added_by: string
  is_missing: boolean
}

function item(id: number, title: string, sortOrder: number): FakeItem {
  return {
    id, media_id: id, sort_order: sortOrder, status: 'pending', title, artist_name: 'E2E Test Artist',
    cover_url: null, duration_seconds: 200, type: 'audio', added_by: 'Sam', is_missing: false,
  }
}

async function fakeQueue(page: Page, initial: FakeItem[]) {
  let items = [...initial]
  const calls: { method: string; url: string; body: unknown }[] = []

  await page.routeWebSocket('**/ws/state', () => { /* swallow: no live events */ })
  await page.route('**/api/now-playing', (r) => r.fulfill({ json: null }))
  await page.route(/\/api\/queue(\/\d+)?$/, async (route) => {
    const req = route.request()
    const method = req.method()
    const idMatch = req.url().match(/\/api\/queue\/(\d+)$/)
    const body = req.postDataJSON?.() ?? null
    calls.push({ method, url: req.url(), body })

    if (method === 'GET') {
      items.sort((a, b) => a.sort_order - b.sort_order)
      return route.fulfill({ json: items })
    }
    if (method === 'POST') {
      const created = item(900 + items.length, 'E2E Track One', Math.max(0, ...items.map((i) => i.sort_order)) + 1)
      items.push(created)
      return route.fulfill({ status: 201, json: created })
    }
    if (method === 'PATCH' && idMatch) {
      const target = items.find((i) => i.id === Number(idMatch[1]))
      if (target) target.sort_order = (body as { sort_order: number }).sort_order
      return route.fulfill({ json: target })
    }
    if (method === 'DELETE') {
      items = idMatch ? items.filter((i) => i.id !== Number(idMatch[1])) : []
      return route.fulfill({ status: 204 })
    }
    return route.fallback()
  })

  return { calls }
}

const titles = (page: Page) =>
  page.locator('[data-testid="queue-panel"] [data-testid="queue-item-title"]').allTextContents()

test.describe('Queue column UI', () => {
  test('rows show number, title, artist · added by, and duration', async ({ page }) => {
    await fakeQueue(page, [item(1, 'Alpha', 1), item(2, 'Bravo', 2)])
    await loginAsAdmin(page)

    const queue = page.locator('[data-testid="queue-panel"]')
    await expect(queue.getByText('Up next · 2 · 7 min')).toBeVisible()
    const first = queue.locator('[data-testid="queue-item"]').first()
    await expect(first).toContainText('01')
    await expect(first).toContainText('Alpha')
    await expect(first).toContainText('E2E Test Artist · Added by Sam')
    await expect(first).toContainText('3:20')
  })

  test('ArrowUp on the grip moves an item up (midpoint sort order)', async ({ page }) => {
    const { calls } = await fakeQueue(page, [item(1, 'Alpha', 1), item(2, 'Bravo', 2), item(3, 'Charlie', 3)])
    await loginAsAdmin(page)
    await expect.poll(() => titles(page)).toEqual(['Alpha', 'Bravo', 'Charlie'])

    await page.getByRole('button', { name: /^Reorder Charlie/ }).focus()
    await page.keyboard.press('ArrowUp')

    await expect.poll(() => titles(page)).toEqual(['Alpha', 'Charlie', 'Bravo'])
    const patch = calls.find((c) => c.method === 'PATCH')
    expect(patch?.url).toMatch(/\/api\/queue\/3$/)
    expect(patch?.body).toEqual({ sort_order: 1.5 })
  })

  test('add toast reports position and wait; Undo removes the item', async ({ page }) => {
    const { calls } = await fakeQueue(page, [item(1, 'Alpha', 1)])
    await loginAsAdmin(page)

    const tree = page.locator('[data-testid="library-tree"]')
    await tree.getByText('E2E Test Artist').click()
    await tree.getByText('E2E Test Album').click()
    await tree.getByLabel('Add E2E Track One to queue').click()

    // Nothing playing; Alpha (3:20) is ahead → #2, ~3 min
    const toast = page.getByRole('status').filter({ hasText: '"E2E Track One" added' })
    await expect(toast).toContainText('"E2E Track One" added: #2, in about 3 min')
    await expect.poll(() => titles(page)).toEqual(['Alpha', 'E2E Track One'])

    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => titles(page)).toEqual(['Alpha'])
    expect(calls.some((c) => c.method === 'DELETE' && /\/api\/queue\/\d+$/.test(c.url))).toBe(true)
  })

  test('Clear takes two taps', async ({ page }) => {
    const { calls } = await fakeQueue(page, [item(1, 'Alpha', 1), item(2, 'Bravo', 2)])
    await loginAsAdmin(page)

    const queue = page.locator('[data-testid="queue-panel"]')
    await queue.getByRole('button', { name: 'Clear queue' }).click()
    const confirm = queue.getByRole('button', { name: 'Confirm clear queue' })
    await expect(confirm).toHaveText('Clear all?')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)

    await confirm.click()
    await expect.poll(() => titles(page)).toEqual([])
    await expect(queue.getByText('The queue is empty')).toBeVisible()
  })

  test('empty queue shows a dismissable "this device stays silent" tip', async ({ page }) => {
    await fakeQueue(page, [])
    await page.goto('/')
    await page.evaluate(() => localStorage.removeItem('jukebox_remote_tip_dismissed'))
    await page.reload()

    const queue = page.locator('[data-testid="queue-panel"]')
    await expect(queue).toContainText('This device stays silent.')
    await queue.getByRole('button', { name: 'Dismiss tip' }).click()
    await expect(queue).not.toContainText('This device stays silent.')

    await page.reload()
    await expect(queue.getByText('The queue is empty')).toBeVisible()
    await expect(queue).not.toContainText('This device stays silent.')
  })
})
