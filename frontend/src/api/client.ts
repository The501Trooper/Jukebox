async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  })
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  }
  return res.json()
}

// Queue
export const getQueue = () => request<import('./types').QueueItem[]>('/api/queue')

export const enqueue = async (media_id: number) => {
  const result = await request<import('./types').QueueItem>('/api/queue', {
    method: 'POST',
    body: JSON.stringify({ media_id }),
  })
  // Refetch queue after enqueue to ensure consistency. Awaited so callers can
  // read the new item's queue position straight from the store.
  const { useQueueStore } = await import('../store/queueStore')
  await useQueueStore.getState().refetch()
  return result
}

/** {limit, remaining} songs a Guest can add this hour; both null when signed in */
export const getGuestAllowance = () =>
  request<{ limit: number | null; remaining: number | null }>('/api/queue/guest-allowance')

export const reorderQueueItem = async (id: number, sort_order: number) => {
  const result = await request<import('./types').QueueItem>(`/api/queue/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ sort_order }),
  })
  // Refetch queue after reorder
  const { useQueueStore } = await import('../store/queueStore')
  useQueueStore.getState().refetch()
  return result
}

export const removeQueueItem = async (id: number) => {
  await request<void>(`/api/queue/${id}`, { method: 'DELETE' })
  // Refetch queue after remove
  const { useQueueStore } = await import('../store/queueStore')
  useQueueStore.getState().refetch()
}

export const clearQueue = async () => {
  await request<void>('/api/queue', { method: 'DELETE' })
  // Refetch queue after clear
  const { useQueueStore } = await import('../store/queueStore')
  useQueueStore.getState().refetch()
}

// Playback
export const reportIssue = async (mediaId: number) => {
  await request<void>(`/api/media/${mediaId}/report-issue`, { method: 'POST' })
}

export const skip = async () => {
  await request<void>('/api/playback/skip', { method: 'POST' })
  // Verify sync after skip to ensure frontend matches backend
  const { verifySyncAfterAction } = await import('./websocket')
  verifySyncAfterAction()
}

export const pause = async () => {
  await request<void>('/api/playback/pause', { method: 'POST' })
  // Verify sync after pause
  const { verifySyncAfterAction } = await import('./websocket')
  verifySyncAfterAction()
}

export const resume = async () => {
  await request<void>('/api/playback/resume', { method: 'POST' })
  // Verify sync after resume and clear audio lock
  const { verifySyncAfterAction } = await import('./websocket')
  verifySyncAfterAction()
}

export const setVolume = (level: number) =>
  request<void>('/api/playback/volume', {
    method: 'POST',
    body: JSON.stringify({ level }),
  })

export const getNowPlaying = () =>
  request<import('./types').NowPlaying | null>('/api/now-playing')

// Library
export const getArtists = (page = 1, per_page = 50) =>
  request<{ items: import('./types').Artist[]; total: number; page: number; per_page: number }>(
    `/api/library/artists?page=${page}&per_page=${per_page}`,
  )
export const getArtistAlbums = (artist_id: number) =>
  request<import('./types').Album[]>(`/api/library/artists/${artist_id}/albums`)
export const getAlbumMedia = (album_id: number) =>
  request<import('./types').Media[]>(`/api/library/albums/${album_id}/media`)
export const getVideos = (page = 1, per_page = 50) =>
  request<{ items: import('./types').Media[]; total: number; page: number; per_page: number }>(
    `/api/library/videos?page=${page}&per_page=${per_page}`,
  )
export const getArtistVideos = (artist_id: number) =>
  request<import('./types').Media[]>(`/api/library/artists/${artist_id}/videos`)
export const getUnattributedVideos = () =>
  request<import('./types').Media[]>('/api/library/videos/unattributed')
export interface SearchOptions {
  genre?: string
  decade?: number
  field?: 'all' | 'title' | 'artist' | 'album'
}

export const searchLibrary = (q: string, type = 'all', opts: SearchOptions = {}) => {
  const params = new URLSearchParams({ q, type })
  if (opts.genre) params.set('genre', opts.genre)
  if (opts.decade != null) params.set('decade', String(opts.decade))
  if (opts.field) params.set('field', opts.field)
  return request<import('./types').SearchResult>(`/api/library/search?${params.toString()}`)
}

export const getLibraryFilters = () =>
  request<import('./types').LibraryFilters>('/api/library/filters')

// yt-dlp downloader (video + audio)
export interface DownloadRequest {
  url: string
  mode: 'video' | 'audio'
  artist?: string
  title?: string
}

export const startDownload = (req: DownloadRequest) =>
  request<{ status: string }>('/api/admin/ytdlp', {
    method: 'POST',
    body: JSON.stringify(req),
  })
