export interface HistoryEntry {
  media_id: number
  title: string
  artist_name: string | null
  cover_url: string
  play_count: number
  last_played_at: string
}

async function request<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'include' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export const apiRecentHistory = (limit = 20) =>
  request<HistoryEntry[]>(`/api/history/recent?limit=${limit}`)

export const apiTopHistory = (limit = 20) =>
  request<HistoryEntry[]>(`/api/history/top?limit=${limit}`)
