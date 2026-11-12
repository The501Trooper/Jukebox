import { usePlayerStore, videoElRef, hlsRef } from '../store/playerStore'
import { useQueueStore } from '../store/queueStore'
import { useUiStore } from '../store/uiStore'
import { getNowPlaying } from './client'
import { resumeWithCushion } from '../components/streamResume'

let ws: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let backoff = 1000

function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/ws/state`
}

/**
 * Re-fetch authoritative state from the REST API.
 *
 * Called on initial connect and on every reconnect so the UI is consistent
 * even when WebSocket events were missed during a disconnection (or before
 * the socket was first established).
 */
function syncState() {
  getNowPlaying()
    .then((np) => usePlayerStore.getState().setNowPlaying(np))
    .catch(() => {
      // StreamPlayer loads the stream only once it knows something is playing,
      // so a failed fetch can't just wait for the next track.
      setTimeout(() => {
        if (ws?.readyState === WebSocket.OPEN) syncState()
      }, 3000)
    })
  useQueueStore.getState().refetch()
}

/**
 * Verify and sync state after a playback action (skip, pause, resume, etc.)
 * This ensures the frontend is in sync with the backend after commands.
 */
export function verifySyncAfterAction() {
  syncState()
  // Clear audio lock so users can hear playback immediately
  useUiStore.getState().setAudioLocked(false)
}

function connect() {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  ws = new WebSocket(getWsUrl())

  ws.onopen = () => {
    backoff = 1000
    useUiStore.getState().setWsConnected(true)
    // Re-sync: events fired while we were disconnected are lost forever.
    syncState()
  }

  ws.onmessage = (ev) => {
    let msg: { event: string; [key: string]: unknown }
    try {
      msg = JSON.parse(ev.data)
    } catch {
      return
    }

    switch (msg.event) {
      case 'playback_tick':
        usePlayerStore.getState().setTick(
          msg.media_id as number,
          msg.position as number,
          msg.duration as number,
        )
        break
      case 'now_playing_changed': {
        const m = msg.media as {
          id: number
          title: string
          artist_name: string | null
          album_title: string | null
          type: 'audio' | 'video'
          duration_seconds: number | null
          cover_url: string
          is_bumper?: boolean
        } | null
        // Backend sends null media when playback stops (queue empty).
        if (!m) {
          usePlayerStore.getState().setNowPlaying(null)
          break
        }
        const prevNowPlaying = usePlayerStore.getState().nowPlaying
        usePlayerStore.getState().setNowPlaying({
          media_id: m.id,
          title: m.title,
          artist_name: m.artist_name ?? null,
          album_title: m.album_title ?? null,
          type: m.type,
          duration_seconds: m.duration_seconds,
          cover_url: m.cover_url,
          is_bumper: m.is_bumper ?? false,
        })
        // Immediately pause the video when the track changes so the old track's
        // audio stops synchronously — before Chrome's background-tab throttling
        // can delay the React useEffect watcher in StreamPlayer.
        //
        // We deliberately do NOT call hls.detachMedia() here. The WS handler
        // runs while hls.js may have pending SourceBuffer.appendBuffer() calls
        // queued as microtasks; calling detachMedia() would destroy the
        // SourceBuffer underneath them, triggering INVALID_STATE_ERR and crashing
        // the hls.js instance. video.pause() is always safe to call.
        //
        // The full detach/attach/reload pipeline runs in the StreamPlayer
        // nowPlayingId watcher effect, which fires after React's next render.
        //
        // Not after a natural end: the buffer then holds the rest of the
        // song and the track's trailing silence, so let it play out.
        if (prevNowPlaying && prevNowPlaying.media_id !== m.id
            && !usePlayerStore.getState().previousEndedNaturally) {
          videoElRef.current?.pause()
        }
        break
      }
      case 'queue_updated':
        useQueueStore.getState().refetch()
        break

      case 'playback_paused': {
        // StreamPlayer's status effect stops hls.js loading a little later,
        // once it has fetched everything FFmpeg published before the pause.
        usePlayerStore.getState().setStatus('paused')
        videoElRef.current?.pause()
        break
      }

      case 'playback_resumed': {
        usePlayerStore.getState().setStatus('playing')
        // Reconnect hls.js at the live edge and resume playback.
        // Simple startLoad(-1) is sufficient here: the MediaSource timeline is
        // continuous (no detach/attach happened during pause), so hls.js can
        // append new segments right after the paused position.
        const hlsResume = hlsRef.current as { startLoad(pos?: number): void } | null
        hlsResume?.startLoad(-1)
        resumeWithCushion()
        break
      }

      case 'volume_changed': {
        const level = msg.level as number
        usePlayerStore.getState().setVolume(level)
        // Apply locally to the video element for instant feedback.
        if (videoElRef.current) {
          videoElRef.current.volume = level / 100
        }
        break
      }

      case 'ytdlp_complete':
        useUiStore.getState().setYtdlpResult({
          status: msg.status as 'success' | 'error',
          mode: msg.mode as 'video' | 'audio' | undefined,
          message: msg.message as string | undefined,
          title: msg.title as string | undefined,
          artist: msg.artist as string | undefined,
          album: (msg.album as string | null | undefined) ?? undefined,
          added: msg.added as number | undefined,
          skipped: msg.skipped as number | undefined,
          errors: msg.errors as string[] | undefined,
        })
        break

      case 'ytdlp_convert_progress':
        useUiStore.getState().setConvertProgress({
          done: msg.done as number,
          total: msg.total as number,
          current: msg.current as string,
        })
        break

      case 'ytdlp_convert_complete':
        useUiStore.getState().setConvertProgress(null)
        useUiStore.getState().setConvertResult({
          converted: msg.converted as number,
          remuxed: msg.remuxed as number,
          reencoded: msg.reencoded as number,
          audio: msg.audio as number,
          skipped: msg.skipped as number,
          failed: msg.failed as number,
          errors: (msg.errors as string[]) ?? [],
        })
        break

      case 'library_scan_started':
        useUiStore.getState().setScanProgress(msg.root_id as number, {
          label: msg.label as string,
          foldersScanned: 0,
          filesUpserted: 0,
        })
        break

      case 'library_scan_progress':
        useUiStore.getState().setScanProgress(msg.root_id as number, {
          label: useUiStore.getState().scanProgress[msg.root_id as number]?.label ?? '',
          foldersScanned: msg.folders_scanned as number,
          filesUpserted: msg.files_upserted as number,
        })
        break

      case 'library_scan_complete':
        useUiStore.getState().setScanProgress(msg.root_id as number, null)
        useUiStore.getState().showToast(`Scan complete: ${msg.added as number} added`)
        break
    }
  }

  ws.onclose = () => {
    useUiStore.getState().setWsConnected(false)
    reconnectTimer = setTimeout(() => {
      backoff = Math.min(backoff * 2, 30000)
      connect()
    }, backoff)
  }

  ws.onerror = () => {
    ws?.close()
  }
}

export function startWebSocket() {
  connect()
}
