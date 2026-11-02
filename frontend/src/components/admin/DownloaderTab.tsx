import { useEffect, useState } from 'react'
import { useUiStore } from '../../store/uiStore'
import {
  apiGetConvertPreview, apiStartConvert, type ConvertPreview,
} from '../../api/admin'
import { s } from './adminStyles'
import { useSettingsDraft } from './settingsDraft'
import FieldError from './FieldError'

// ---------------------------------------------------------------------------
// Downloader tab
// ---------------------------------------------------------------------------

function ConvertMaintenance({ formats }: { formats: string }) {
  const { convertProgress, convertResult, setConvertResult } = useUiStore()
  const [preview, setPreview] = useState<ConvertPreview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [startError, setStartError] = useState('')

  useEffect(() => {
    apiGetConvertPreview().then(setPreview).catch(() => setPreview(null))
  }, [formats, convertResult])

  const running = !!convertProgress || !!preview?.running
  const total = preview?.total ?? 0

  let summary = 'Checking…'
  if (running) summary = 'Conversion in progress…'
  else if (preview && total === 0) summary = 'All downloaded files are already in your preferred formats.'
  else if (preview) {
    summary = `${total} downloaded file${total === 1 ? '' : 's'} aren't in your preferred formats `
      + `(${preview.video} video, ${preview.audio} audio).`
  }

  async function start() {
    setConfirming(false)
    setStartError('')
    setConvertResult(null)
    try {
      await apiStartConvert()
      setPreview((p) => (p ? { ...p, running: true } : p))
    } catch (err: unknown) {
      setStartError(err instanceof Error ? err.message : 'Failed to start conversion')
    }
  }

  return (
    <div style={s.section}>
      <div style={s.sectionLabel}>Maintenance</div>
      <div style={s.row}>
        <div>
          <div style={s.fieldLabel}>Convert downloads to preferred format</div>
          <div style={s.fieldHint}>{summary}</div>
        </div>
        <button
          style={{ ...s.smallBtn, opacity: running || total === 0 ? 0.5 : 1 }}
          disabled={running || total === 0}
          onClick={() => setConfirming(true)}
        >
          Convert…
        </button>
      </div>

      {confirming && (
        <div role="alertdialog" aria-label="Confirm conversion" style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={s.fieldHint}>
            Originals are replaced. Audio conversions are lossy. Videos that can't be remuxed are
            re-encoded at low priority and can take several minutes each.
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button style={s.smallBtn} onClick={() => setConfirming(false)}>Cancel</button>
            <button style={s.smallBtn} onClick={start}>Convert {total} files</button>
          </div>
        </div>
      )}

      {startError && <div style={s.errorText}>{startError}</div>}

      {convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <progress value={convertProgress.done} max={convertProgress.total} aria-label="Conversion progress" style={{ width: '100%' }} />
          <div style={s.fieldHint}>{convertProgress.done}/{convertProgress.total} — {convertProgress.current}</div>
        </div>
      )}

      {convertResult && !convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <div style={s.fieldHint}>
            Converted {convertResult.converted} ({convertResult.remuxed} remuxed, {convertResult.reencoded} re-encoded,{' '}
            {convertResult.audio} audio) · {convertResult.skipped} skipped · {convertResult.failed} failed
          </div>
          {convertResult.errors.length > 0 && (
            <div style={{ ...s.fieldHint, maxHeight: 90, overflowY: 'auto' }}>
              {convertResult.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function DownloaderTab() {
  const { saved, draft, saving, set } = useSettingsDraft()
  const disabled = !draft || saving

  return (
    <>
      <div style={s.section}>
        <div style={s.sectionLabel}>YouTube Downloader</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Preferred Video Format</div>
            <div style={s.fieldHint}>Container yt-dlp targets for downloads. Falls back to MKV if the streams can't be muxed into it.</div>
          </div>
          <select
            style={s.select}
            value={draft?.ytdlp_preferred_format ?? 'mkv'}
            onChange={e => set('ytdlp_preferred_format', e.target.value)}
            disabled={disabled}
            aria-label="Preferred video format"
          >
            <option value="mkv">MKV (default — most compatible)</option>
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
            <option value="mov">MOV</option>
          </select>
        </div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Preferred Audio Format</div>
            <div style={s.fieldHint}>Format for audio-only downloads. Saved as Artist/Album/NN - Title.</div>
          </div>
          <select
            style={s.select}
            value={draft?.ytdlp_audio_format ?? 'm4a'}
            onChange={e => set('ytdlp_audio_format', e.target.value)}
            disabled={disabled}
            aria-label="Preferred audio format"
          >
            <option value="m4a">M4A / AAC (default — no re-encode)</option>
            <option value="mp3">MP3 (re-encoded)</option>
          </select>
        </div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Cookies From Browser</div>
            <div style={s.fieldHint}>
              Uses Firefox's YouTube sign-in first, then falls back to cookies.txt. The Firefox
              profile folder must be mounted into the container (<code>JUKEBOX_YTDLP_BROWSER_PROFILE</code>).
            </div>
          </div>
          <select
            style={s.select}
            value={draft?.ytdlp_cookies_browser ?? ''}
            onChange={e => set('ytdlp_cookies_browser', e.target.value)}
            disabled={disabled}
            aria-label="Cookies from browser"
          >
            <option value="">Off (cookies.txt only)</option>
            <option value="firefox">Firefox</option>
            {/* Windows Chrome/Edge cookies can't be decrypted inside the container yet */}
            <option value="chrome" disabled>Chrome (not supported yet)</option>
            <option value="edge" disabled>Edge (not supported yet)</option>
          </select>
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-ytdlp-template">Download Path Template</label>
            <div style={s.fieldHint}>
              Video downloads only. Relative path within the download folder. Variables: <code>{'{artist}'}</code>, <code>{'{title}'}</code>.
              Default: <code>{'{artist}/{artist} - {title}'}</code>
            </div>
            <FieldError k="ytdlp_path_template" />
          </div>
          <input
            id="cfg-ytdlp-template"
            style={{ ...s.input, width: 220 }}
            type="text"
            value={draft?.ytdlp_path_template ?? ''}
            onChange={e => set('ytdlp_path_template', e.target.value)}
            disabled={disabled}
            placeholder="{artist}/{artist} - {title}"
          />
        </div>
      </div>
      {/* Conversion targets what's saved on the server, not unsaved edits */}
      {saved && <ConvertMaintenance formats={`${saved.ytdlp_preferred_format}/${saved.ytdlp_audio_format}`} />}
    </>
  )
}
