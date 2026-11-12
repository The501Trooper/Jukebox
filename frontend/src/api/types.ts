export interface Media {
  id: number
  title: string
  type: 'audio' | 'video'
  duration_seconds: number | null
  track_number?: number | null
  cover_url?: string
  artist_name?: string
  album_title?: string
}

export interface Artist {
  id: number
  name: string
  album_count: number
}

export interface Album {
  id: number
  artist_id: number
  title: string
  release_year: number | null
  cover_art_path: string | null
  cover_url: string | null  // computed by backend — null when no cover art
}

export interface QueueItem {
  id: number
  media_id: number
  sort_order: number
  status: 'pending' | 'playing' | 'played'
  // Enriched fields — present in GET /api/queue list response
  title: string
  artist_name: string | null
  cover_url: string | null
  duration_seconds: number | null
  type: 'audio' | 'video'
  added_by: string | null
  is_missing: boolean
}

export interface SearchMedia {
  id: number
  album_id: number | null
  artist_id: number | null
  artist_name: string | null
  album_title?: string | null
  title: string
  type: 'audio' | 'video'
  duration_seconds: number | null
  track_number: number | null
  genre: string | null
  genre_category: string | null
  year: number | null
}

export interface SearchResult {
  artists: Artist[]
  albums: Album[]
  media: SearchMedia[]
}

export interface LibraryFilters {
  genres: string[]
  decades: number[]
}

export interface NowPlaying {
  media_id: number
  title: string
  artist_name: string | null
  album_title: string | null
  type: 'audio' | 'video'
  duration_seconds: number | null
  cover_url: string
  /** Interstitial clip — /player hides its title card and Up Next while it plays */
  is_bumper?: boolean
  /** From GET /api/now-playing only (not the now_playing_changed event) */
  paused?: boolean
  position?: number
}
