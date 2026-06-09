export interface AppConfig {
  guest_queue_limit_per_hour: number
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
    try { detail = JSON.parse(text).detail ?? text } catch { /* raw text */ }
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

// Media roots
export interface MediaRoot {
  id: number
  path: string
  label: string
  enabled: boolean
  last_scanned_at: string | null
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

export const apiTriggerScan = (rootId?: number) =>
  request<{ status: string }>(`/api/admin/scan${rootId != null ? `?root_id=${rootId}` : ''}`, { method: 'POST' })

export const apiScanStatus = () =>
  request<ScanStatus[]>('/api/admin/scan/status')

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

// Missing media
export const apiMissingMediaCount = () =>
  request<{ missing_count: number }>('/api/admin/media/missing-count')

export const apiPurgeMissingMedia = () =>
  request<{ deleted: number }>('/api/admin/media/missing', { method: 'DELETE' })

// Metadata enrichment (genre + year)
export interface MetaEnrichStatus {
  last_run: string | null
  updated: number
  skipped: number
  failed: number
  total_checked: number
}

export const apiTriggerEnrichMetadata = () =>
  request<{ status: string }>('/api/admin/enrich-metadata', { method: 'POST' })

export const apiEnrichMetadataStatus = () =>
  request<MetaEnrichStatus>('/api/admin/enrich-metadata/status')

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
