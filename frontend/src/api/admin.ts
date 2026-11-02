export interface AppConfig {
  guest_queue_limit_per_hour: number
  jukebox_name: string
  has_default_cover_art: boolean
  bumpers_enabled: boolean
  bumper_interval_songs: number
  ytdlp_preferred_format: string
  ytdlp_path_template: string
  ytdlp_audio_format: string
  ytdlp_cookies_browser: string
  wifi_network_name: string
  guest_address: string
  player_up_next_seconds: number
  player_name: string
  kiosk_video_preview: boolean
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    credentials: 'include',
    ...options,
  })
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T
  }
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try {
      const d = JSON.parse(text).detail ?? text
      // 422 validation errors are a list of {msg}
      detail = Array.isArray(d) ? d.map((e) => String(e?.msg ?? e).replace(/^Value error, /, '')).join('; ') : d
    } catch { /* raw text */ }
    throw new Error(detail)
  }
  return res.json()
}

export const apiGetConfig = () =>
  request<AppConfig>('/api/admin/config')

export const apiUpdateConfig = (updates: Partial<AppConfig>) =>
  request<void>('/api/admin/config', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

export interface PublicConfig {
  jukebox_name: string
  player_up_next_seconds: number
  player_name: string
  kiosk_video_preview: boolean
}

export const apiGetPublicConfig = () =>
  request<PublicConfig>('/api/config')

export interface ConnectInfo {
  jukebox_name: string
  wifi_network_name: string
  guest_address: string
}

// Admin or kiosk only
export const apiGetConnectInfo = () =>
  request<ConnectInfo>('/api/connect-info')

// Media roots
export interface MediaRoot {
  id: number
  path: string
  label: string
  enabled: boolean
  last_scanned_at: string | null
  is_bumper_root: boolean
}

export interface ScanStatus {
  root_id: number
  path: string
  label: string
  enabled: boolean
  last_scanned_at: string | null
  audio_count: number
  video_count: number
}

export const apiListMediaRoots = () =>
  request<MediaRoot[]>('/api/admin/media-roots')

export const apiAddMediaRoot = (path: string, label: string, enabled = true) =>
  request<MediaRoot>('/api/admin/media-roots', {
    method: 'POST',
    body: JSON.stringify({ path, label, enabled }),
  })

export const apiDeleteMediaRoot = (id: number) =>
  request<void>(`/api/admin/media-roots/${id}`, { method: 'DELETE' })

export const apiUpdateMediaRoot = (id: number, updates: { is_bumper_root?: boolean }) =>
  request<MediaRoot>(`/api/admin/media-roots/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

export const apiBumpersStatus = () =>
  request<{ eligible_count: number }>('/api/admin/bumpers/status')

export interface BrowseEntry {
  name: string
  path: string
}

export interface BrowseResult {
  path: string
  parent: string | null
  directories: BrowseEntry[]
}

export const apiBrowseDirectories = (path?: string) =>
  request<BrowseResult>(`/api/admin/browse-directories${path ? `?path=${encodeURIComponent(path)}` : ''}`)

export const apiTriggerScan = (rootId?: number, force?: boolean) => {
  const params = [
    rootId != null ? `root_id=${rootId}` : '',
    force ? 'force=true' : '',
  ].filter(Boolean).join('&')
  return request<{ status: string }>(`/api/admin/scan${params ? `?${params}` : ''}`, { method: 'POST' })
}

export const apiScanStatus = () =>
  request<ScanStatus[]>('/api/admin/scan/status')

export const apiMissingCount = () =>
  request<{ count: number }>('/api/admin/missing-count')

export const apiPurgeMissing = () =>
  request<{ removed: number }>('/api/admin/missing/purge', { method: 'POST' })

// Problem files
export interface ProblemFile {
  media_file_id: number
  media_id: number
  file_path: string
  title: string
  artist_name: string | null
  album_title: string | null
  type: 'audio' | 'video' | null
  reported_at: string | null
}

export const apiListProblemFiles = () =>
  request<ProblemFile[]>('/api/admin/problem-files')

export const apiClearProblemFile = (mediaFileId: number) =>
  request<void>(`/api/admin/problem-files/${mediaFileId}`, { method: 'DELETE' })

// Enrichment
export interface EnrichStatus {
  last_run: string | null
  found: number
  skipped: number
  failed: number
  total_checked: number
}

export const apiTriggerEnrich = () =>
  request<{ status: string }>('/api/admin/enrich', { method: 'POST' })

export const apiEnrichStatus = () =>
  request<EnrichStatus>('/api/admin/enrich/status')

// Metadata enrichment (genre/year)
export interface EnrichMetadataStatus {
  last_run: string | null
  updated: number
  skipped: number
  failed: number
  total_checked: number
}

export const apiTriggerEnrichMetadata = () =>
  request<{ status: string }>('/api/admin/enrich-metadata', { method: 'POST' })

export const apiEnrichMetadataStatus = () =>
  request<EnrichMetadataStatus>('/api/admin/enrich-metadata/status')

export const apiTriggerUpdateMetadata = () =>
  request<{ status: string }>('/api/admin/update-metadata', { method: 'POST' })

// Convert downloads to preferred format
export interface ConvertPreview {
  audio: number
  video: number
  total: number
  running: boolean
}

export const apiGetConvertPreview = () =>
  request<ConvertPreview>('/api/admin/ytdlp/convert/preview')

export const apiStartConvert = () =>
  request<{ status: string }>('/api/admin/ytdlp/convert', { method: 'POST' })

// Backup / restore
export interface BackupEntry {
  filename: string
  size_bytes: number
  created_at: string
}

export const apiCreateBackup = () =>
  request<BackupEntry>('/api/admin/backup', { method: 'POST' })

export const apiListBackups = () =>
  request<BackupEntry[]>('/api/admin/backups')

export const apiRestoreBackup = (filename: string) =>
  request<{ status: string }>('/api/admin/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ filename }),
  })

export const apiUploadDefaultCover = async (file: File): Promise<void> => {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/admin/config/default-cover', {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try { detail = JSON.parse(text).detail ?? text } catch { /* raw */ }
    throw new Error(detail)
  }
}

export const apiDeleteDefaultCover = () =>
  request<void>('/api/admin/config/default-cover', { method: 'DELETE' })

export const apiUploadBackup = async (file: File): Promise<BackupEntry> => {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/admin/backup/upload', {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try { detail = JSON.parse(text).detail ?? text } catch { /* raw */ }
    throw new Error(detail)
  }
  return res.json()
}
