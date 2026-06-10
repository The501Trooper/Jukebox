export interface SmartPlaylist {
  id: string
  name: string
  description: string
}

export interface SmartPlaylistEntry {
  media_id: number
  title: string
  artist_name: string | null
  cover_url: string
  play_count: number
  last_played_at: string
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

export const apiGetSmartPlaylists = () =>
  request<SmartPlaylist[]>('/api/smart-playlists')

export type SmartPlaylistMediaType = 'all' | 'audio' | 'video'

export const apiPreviewSmartPlaylist = (id: string, count: number, mediaType: SmartPlaylistMediaType) =>
  request<SmartPlaylistEntry[]>(`/api/smart-playlists/${id}/preview?count=${count}&type=${mediaType}`)

export const apiEnqueueSmartPlaylist = (id: string, count: number, shuffle: boolean, mediaType: SmartPlaylistMediaType) =>
  request<{ enqueued: number }>(`/api/smart-playlists/${id}/enqueue?type=${mediaType}`, {
    method: 'POST',
    body: JSON.stringify({ count, shuffle }),
  })
