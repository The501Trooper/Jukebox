import { create } from 'zustand'
import type { Artist, Album, Media } from '../api/types'
import { getArtists, getArtistAlbums, getAlbumMedia, getArtistVideos, getUnattributedVideos } from '../api/client'

interface LibraryState {
  artists: Artist[]
  albumsByArtist: Record<number, Album[]>
  mediaByAlbum: Record<number, Media[]>
  // key: artistId (number) or "unattributed"
  videosByArtist: Record<string, Media[]>
  unattributedVideosChecked: boolean
  expanded: Set<string>
  loadArtists: () => Promise<void>
  loadAlbums: (artistId: number) => Promise<void>
  loadMedia: (albumId: number) => Promise<void>
  loadArtistVideos: (artistId: number) => Promise<void>
  loadUnattributedVideos: () => Promise<void>
  toggleExpand: (key: string) => void
  /** Open a node without toggling it shut if it's already open */
  expand: (key: string) => void
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  artists: [],
  albumsByArtist: {},
  mediaByAlbum: {},
  videosByArtist: {},
  unattributedVideosChecked: false,
  expanded: new Set(),

  loadArtists: async () => {
    let first
    try {
      first = await getArtists(1, 200)
    } catch {
      return
    }
    const perPage = 200
    const items = [...first.items]
    set({ artists: items })
    const totalPages = Math.ceil(first.total / perPage)
    for (let page = 2; page <= totalPages; page++) {
      try {
        const data = await getArtists(page, perPage)
        items.push(...data.items)
        set({ artists: [...items] })
      } catch {
        break
      }
    }
  },

  loadAlbums: async (artistId) => {
    if (get().albumsByArtist[artistId]) return
    try {
      const albums = await getArtistAlbums(artistId)
      set((s) => ({ albumsByArtist: { ...s.albumsByArtist, [artistId]: albums } }))
    } catch {
      // silently ignore
    }
  },

  loadMedia: async (albumId) => {
    if (get().mediaByAlbum[albumId]) return
    try {
      const media = await getAlbumMedia(albumId)
      set((s) => ({ mediaByAlbum: { ...s.mediaByAlbum, [albumId]: media } }))
    } catch {
      // silently ignore
    }
  },

  loadArtistVideos: async (artistId) => {
    const key = String(artistId)
    if (get().videosByArtist[key] !== undefined) return
    try {
      const videos = await getArtistVideos(artistId)
      set((s) => ({ videosByArtist: { ...s.videosByArtist, [key]: videos } }))
    } catch {
      set((s) => ({ videosByArtist: { ...s.videosByArtist, [key]: [] } }))
    }
  },

  loadUnattributedVideos: async () => {
    if (get().unattributedVideosChecked) return
    try {
      const videos = await getUnattributedVideos()
      set((s) => ({
        unattributedVideosChecked: true,
        videosByArtist: { ...s.videosByArtist, unattributed: videos },
      }))
    } catch {
      set({ unattributedVideosChecked: true })
    }
  },

  toggleExpand: (key) =>
    set((s) => {
      const next = new Set(s.expanded)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return { expanded: next }
    }),

  expand: (key) =>
    set((s) => (s.expanded.has(key) ? s : { expanded: new Set(s.expanded).add(key) })),
}))
