import { enqueue, removeQueueItem } from './client'
import { useQueueStore } from '../store/queueStore'
import { usePlayerStore } from '../store/playerStore'
import { useAuthStore } from '../store/authStore'
import { useUiStore } from '../store/uiStore'

/** Roles the backend lets reorder/remove/clear queue items */
export function canEditQueue(role: string | undefined): boolean {
  return role === 'admin' || role === 'advanced'
}

/**
 * Add a track and toast where it landed: `"Title" added: #3, in about 7 min`.
 * Users who may remove queue items get an Undo; Guests get their remaining
 * hourly allowance refreshed (and a clear message when they hit the limit).
 */
export async function enqueueWithFeedback(media: { id: number; title: string }): Promise<void> {
  const { showToast } = useUiStore.getState()
  const user = useAuthStore.getState().user

  let itemId: number
  try {
    itemId = (await enqueue(media.id)).id
  } catch (err) {
    const status = err instanceof Error ? err.message.match(/^HTTP (\d+)/)?.[1] : undefined
    // 409: already pending or playing (one copy of a song at a time)
    const message = status === '409' ? `"${media.title}" is already in the queue`
      : status === '429' ? 'Guest limit reached for this hour. Sign in for more'
      : 'Failed to add to queue'
    showToast(message, 'error')
    if (!user) useQueueStore.getState().refreshGuestAllowance()
    return
  }

  if (!user) useQueueStore.getState().refreshGuestAllowance()

  const action = canEditQueue(user?.role)
    ? { label: 'Undo', onClick: () => { removeQueueItem(itemId).catch(() => {}) } }
    : undefined
  showToast(`"${media.title}" added: ${whenItPlays(itemId)}`, 'success', action)
}

function whenItPlays(itemId: number): string {
  const pending = useQueueStore.getState().items.filter((i) => i.status === 'pending')
  const idx = pending.findIndex((i) => i.id === itemId)
  if (idx === -1) return 'in the queue'

  const { nowPlaying, position, duration } = usePlayerStore.getState()
  if (!nowPlaying && idx === 0) return 'starting now'

  const currentLeft = nowPlaying ? Math.max(0, (duration || nowPlaying.duration_seconds || 0) - position) : 0
  const ahead = pending.slice(0, idx).reduce((sum, i) => sum + (i.duration_seconds ?? 0), 0)
  const minutes = Math.round((currentLeft + ahead) / 60)
  return minutes < 1 ? `#${idx + 1}, up next` : `#${idx + 1}, in about ${minutes} min`
}
