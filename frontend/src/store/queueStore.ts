import { create } from 'zustand'
import type { QueueItem } from '../api/types'
import { getQueue } from '../api/client'

interface QueueState {
  items: QueueItem[]
  loading: boolean
  refetch: () => Promise<void>
  setItems: (items: QueueItem[]) => void
}

export const useQueueStore = create<QueueState>((set) => ({
  items: [],
  loading: false,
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
}))
