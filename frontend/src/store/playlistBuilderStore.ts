import { create } from 'zustand'
import {
  apiGetPlaylist, apiCreatePlaylist, apiRenamePlaylist, apiDeletePlaylist,
  apiAddPlaylistItem, apiRemovePlaylistItem, apiReorderPlaylistItem,
  type PlaylistItemDetail,
} from '../api/playlists'

interface PlaylistBuilderState {
  playlistId: number | null
  name: string
  items: PlaylistItemDetail[]
  loading: boolean
  saving: boolean
  loadPlaylist: (id: number) => Promise<void>
  reset: () => void
  setName: (name: string) => void
  addItem: (mediaId: number) => Promise<'added' | 'duplicate' | 'error'>
  removeItem: (itemId: number) => Promise<void>
  reorderItem: (itemId: number, newSortOrder: number) => Promise<void>
  save: () => Promise<number | null>
  deletePlaylist: () => Promise<void>
}

export const usePlaylistBuilderStore = create<PlaylistBuilderState>((set, get) => ({
  playlistId: null,
  name: '',
  items: [],
  loading: false,
  saving: false,

  reset: () => set({ playlistId: null, name: '', items: [], loading: false, saving: false }),

  loadPlaylist: async (id) => {
    set({ loading: true })
    try {
      const detail = await apiGetPlaylist(id)
      set({ playlistId: detail.id, name: detail.name, items: detail.items })
    } finally {
      set({ loading: false })
    }
  },

  setName: (name) => set({ name }),

  addItem: async (mediaId) => {
    const { playlistId, items } = get()
    if (items.some((i) => i.media_id === mediaId)) return 'duplicate'

    let id = playlistId
    if (id == null) {
      const { name } = get()
      const created = await apiCreatePlaylist(name.trim() || 'New Playlist')
      id = created.id
      set({ playlistId: id, name: name.trim() || 'New Playlist' })
    }

    try {
      const item = await apiAddPlaylistItem(id, mediaId)
      set({ items: [...get().items, item] })
      return 'added'
    } catch (e) {
      if (e instanceof Error && e.message.toLowerCase().includes('already')) return 'duplicate'
      return 'error'
    }
  },

  removeItem: async (itemId) => {
    const { playlistId } = get()
    if (playlistId == null) return
    await apiRemovePlaylistItem(playlistId, itemId)
    set({ items: get().items.filter((i) => i.item_id !== itemId) })
  },

  reorderItem: async (itemId, newSortOrder) => {
    const { playlistId } = get()
    if (playlistId == null) return
    await apiReorderPlaylistItem(playlistId, itemId, newSortOrder)
    set({
      items: get().items
        .map((i) => (i.item_id === itemId ? { ...i, sort_order: newSortOrder } : i))
        .sort((a, b) => a.sort_order - b.sort_order),
    })
  },

  save: async () => {
    const { playlistId, name } = get()
    set({ saving: true })
    try {
      if (playlistId == null) {
        const created = await apiCreatePlaylist(name.trim() || 'New Playlist')
        set({ playlistId: created.id })
        return created.id
      }
      await apiRenamePlaylist(playlistId, name.trim() || 'New Playlist')
      return playlistId
    } finally {
      set({ saving: false })
    }
  },

  deletePlaylist: async () => {
    const { playlistId } = get()
    if (playlistId == null) return
    await apiDeletePlaylist(playlistId)
    set({ playlistId: null, name: '', items: [] })
  },
}))
