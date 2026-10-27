import { create } from 'zustand'
import type { QueueItem } from '../api/types'
import { getQueue, getGuestAllowance } from '../api/client'

interface QueueState {
  items: QueueItem[]
  loading: boolean
  /** Songs a Guest can still add this hour; null when signed in or unknown */
  guestRemaining: number | null
  refetch: () => Promise<void>
  setItems: (items: QueueItem[]) => void
  refreshGuestAllowance: () => Promise<void>
}

export const useQueueStore = create<QueueState>((set) => ({
  items: [],
  loading: false,
  guestRemaining: null,
  refetch: async () => {
    set({ loading: true })
    try {
      const items = await getQueue()
      set({ items })
    } catch {
      // silently ignore — queue just won't update
    } finally {
      set({ loading: false })
    }
  },
  setItems: (items) => set({ items }),
  refreshGuestAllowance: async () => {
    try {
      const { remaining } = await getGuestAllowance()
      set({ guestRemaining: remaining })
    } catch {
      set({ guestRemaining: null })
    }
  },
}))
