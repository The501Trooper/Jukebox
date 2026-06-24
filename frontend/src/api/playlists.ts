export interface PlaylistMeta {
  id: number
  name: string
  track_count: number
  updated_at: string
}

export interface PlaylistItemDetail {
  item_id: number
  media_id: number
  title: string
  artist_name: string | null
  cover_url: string
  duration_seconds: number | null
  type: 'audio' | 'video'
  sort_order: number
}

export interface PlaylistDetail {
  id: number
  name: string
  items: PlaylistItemDetail[]
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    credentials: 'include',
    ...options,
  })
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try { detail = JSON.parse(text).detail ?? text } catch { /* raw */ }
    throw new Error(detail)
  }
  return res.json()
}

export const apiGetPlaylists = () =>
  request<PlaylistMeta[]>('/api/playlists')

export const apiCreatePlaylist = (name: string) =>
  request<{ id: number }>('/api/playlists', { method: 'POST', body: JSON.stringify({ name }) })

export const apiGetPlaylist = (id: number) =>
  request<PlaylistDetail>(`/api/playlists/${id}`)

export const apiRenamePlaylist = (id: number, name: string) =>
  request<PlaylistMeta>(`/api/playlists/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) })

export const apiDeletePlaylist = (id: number) =>
  request<void>(`/api/playlists/${id}`, { method: 'DELETE' })

export const apiAddPlaylistItem = (playlistId: number, mediaId: number) =>
  request<PlaylistItemDetail>(`/api/playlists/${playlistId}/items`, {
    method: 'POST',
    body: JSON.stringify({ media_id: mediaId }),
  })

export const apiReorderPlaylistItem = (playlistId: number, itemId: number, sortOrder: number) =>
  request<PlaylistItemDetail>(`/api/playlists/${playlistId}/items/${itemId}`, {
    method: 'PATCH',
    body: JSON.stringify({ sort_order: sortOrder }),
  })

export const apiRemovePlaylistItem = (playlistId: number, itemId: number) =>
  request<void>(`/api/playlists/${playlistId}/items/${itemId}`, { method: 'DELETE' })

export const apiPreviewPlaylist = (id: number, count: number | null, shuffle: boolean) => {
  const params = new URLSearchParams({ shuffle: String(shuffle) })
  if (count != null) params.set('count', String(count))
  return request<PlaylistItemDetail[]>(`/api/playlists/${id}/preview?${params.toString()}`)
}

export const apiEnqueuePlaylist = (id: number, count: number | null, shuffle: boolean) =>
  request<{ enqueued: number }>(`/api/playlists/${id}/enqueue`, {
    method: 'POST',
    body: JSON.stringify({ count, shuffle }),
  })
