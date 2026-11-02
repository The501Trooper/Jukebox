import { useCallback, useEffect, useRef } from 'react'
import './index.css'
import './App.css'
import StreamPlayer from './components/StreamPlayer'
import AppHeader from './components/AppHeader'
import TabBar from './components/TabBar'
import LibraryTree from './components/LibraryTree'
import type { LibraryTreeHandle } from './components/LibraryTree'
import QueuePanel from './components/QueuePanel'
import SlimNowPlaying from './components/SlimNowPlaying'
import RemoteExplainerDialog from './components/RemoteExplainerDialog'
import PlayerView from './components/PlayerView'
import PlaylistBuilderView from './components/PlaylistBuilderView'
import DisplaySettingsDialog from './components/DisplaySettingsDialog'
import AdminView from './components/admin/AdminView'
import { navigate } from './router'
import ProfileModal from './components/ProfileModal'
import ConnectModal from './components/ConnectModal'
import LoginModal from './components/LoginModal'
import PlaylistsModal from './components/PlaylistsModal'
import DownloadVideoModal from './components/DownloadVideoModal'
import Toast from './components/Toast'
import { useUiStore, KIOSK_TOUCH_SCALE } from './store/uiStore'
import KioskIdle from './components/KioskIdle'
import { usePlayerStore } from './store/playerStore'
import { useAuthStore } from './store/authStore'
import { apiGetPublicConfig } from './api/admin'
import { useConfigStore } from './store/configStore'
import { startWebSocket } from './api/websocket'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { usePathname } from './router'
import { RefreshCwIcon } from 'lucide-react'
import { useIsNarrow } from './hooks/useMediaQuery'

export default function App() {
  const { activeTab, wsConnected, theme, uiScale, idleResetCount, displaySettingsOpen, profileOpen, connectOpen, loginOpen, playlistsOpen, downloadVideoOpen, explainOpen, loadUiScale, palette, loadPalette, loadVideoPreview } = useUiStore()
  const { checkAuth, user, checked: authChecked } = useAuthStore()
  const isKiosk = user?.username === 'kiosk'
  const pathname = usePathname()
  const isPlayerPage = pathname === '/player'
  const isPlaylistsPage = pathname === '/playlists'
  const isAdminPage = pathname === '/admin'
  const isAdmin = user?.role === 'admin'

  // The login cookie is shared by every tab in this browser, so signing in,
  // out, or switching to kiosk mode in one tab changes who the others act as.
  // Re-check when a tab comes back into view so it never shows (say) admin
  // pages while the server now sees the kiosk account.
  useEffect(() => {
    const recheck = () => { if (document.visibilityState === 'visible') checkAuth() }
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [checkAuth])

  // /admin is admin-only: once auth is known, send everyone else home
  useEffect(() => {
    if (isAdminPage && authChecked && !isAdmin) navigate('/')
  }, [isAdminPage, authChecked, isAdmin])
  // The kiosk touchscreen gets an extra touch scale on top of its text size (not on /player)
  const zoom = uiScale * (isKiosk && !isPlayerPage ? KIOSK_TOUCH_SCALE : 1)
  const { jukeboxName, setJukeboxName, setPlayerUpNextSeconds, setPlayerName, setKioskVideoPreview } = useConfigStore()

  // Apply manual theme override to <html>; "auto" defers to OS via @media
  useEffect(() => {
    const el = document.documentElement
    if (theme === 'auto') delete el.dataset.theme
    else el.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    const el = document.documentElement
    if (palette === 'blue') delete el.dataset.palette
    else el.dataset.palette = palette
  }, [palette])

  // Apply per-user UI scale via CSS zoom — works with px-based inline styles
  useEffect(() => {
    document.documentElement.style.zoom = zoom === 1.0 ? '' : String(zoom)
  }, [zoom])

  // Load per-user scale from localStorage when auth state is known
  useEffect(() => {
    loadUiScale(user ? String(user.id) : null)
    loadPalette(user ? String(user.id) : null)
    loadVideoPreview(user ? String(user.id) : null)
  }, [user?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch public config once on mount
  useEffect(() => {
    apiGetPublicConfig()
      .then(cfg => {
        setJukeboxName(cfg.jukebox_name)
        setPlayerUpNextSeconds(cfg.player_up_next_seconds)
        setPlayerName(cfg.player_name)
        setKioskVideoPreview(cfg.kiosk_video_preview)
      })
      .catch(() => {/* keep store default "Jukebox" */})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep browser tab title in sync with jukebox name
  useEffect(() => {
    document.title = jukeboxName
  }, [jukeboxName])
  // displayedTrack is the HLS-latency-adjusted track — use it for the video
  // player so the <video> element goes full-screen at the same moment the
  // /player view shows the video info (not 20 s before the audio arrives).
  const displayedTrack = usePlayerStore((s) => s.displayedTrack)
  const libraryRef = useRef<LibraryTreeHandle>(null)

  const narrow = useIsNarrow()
  const showVideoFull = isPlayerPage && displayedTrack?.type === 'video'

  useEffect(() => {
    checkAuth()
    // startWebSocket fires syncState() on the first onopen, which fetches
    // now-playing and queue — no separate calls needed here.
    startWebSocket()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const setActiveTab = useUiStore((s) => s.setActiveTab)
  // On phones the search box lives on the Search tab (LibraryTree focuses it on switch)
  const focusSearch = useCallback(() => {
    if (narrow) setActiveTab('search')
    libraryRef.current?.focusSearch()
  }, [narrow, setActiveTab])
  // Only register keyboard shortcuts on the control page
  useKeyboardShortcuts(isPlayerPage ? null : focusSearch)

  // StreamPlayer is rendered unconditionally so it never unmounts.
  // audioEnabled=true only on /player — the Jukebox control UI stays silent.
  // coverFull=true only on /player when a video track is playing.
  const streamPlayer = <StreamPlayer coverFull={showVideoFull} audioEnabled={isPlayerPage} />

  // -------------------------------------------------------------------------
  // /player — passive media viewer
  // -------------------------------------------------------------------------
  const modals = (
    <>
      {displaySettingsOpen && <DisplaySettingsDialog />}
      {profileOpen && <ProfileModal />}
      {connectOpen && <ConnectModal />}
      {loginOpen && <LoginModal />}
      {playlistsOpen && <PlaylistsModal />}
      {downloadVideoOpen && <DownloadVideoModal />}
      {explainOpen && <RemoteExplainerDialog />}
      <Toast />
    </>
  )

  if (isPlayerPage) {
    return (
      <>
        {streamPlayer}
        <PlayerView />
        {modals}
      </>
    )
  }

  if (isAdminPage) {
    return (
      <>
        {streamPlayer}
        {isAdmin && <AdminView zoom={zoom} />}
        {modals}
      </>
    )
  }

  if (isPlaylistsPage) {
    const idParam = new URLSearchParams(window.location.search).get('id')
    const playlistId = idParam ? Number(idParam) : null
    return (
      <>
        {streamPlayer}
        <PlaylistBuilderView playlistId={playlistId} />
        {displaySettingsOpen && <DisplaySettingsDialog />}
        {profileOpen && <ProfileModal />}
        {connectOpen && <ConnectModal />}
        {loginOpen && <LoginModal />}
        <Toast />
      </>
    )
  }

  // -------------------------------------------------------------------------
  // / — control UI: library + queue (Now Playing card heads the queue column).
  // Phones get a bottom tab bar (Queue / Search / Library) and, off the Queue
  // tab, a slim Now Playing bar above it.
  // -------------------------------------------------------------------------
  return (
    <>
      {streamPlayer}
      {modals}
      {isKiosk && <KioskIdle zoom={zoom} />}
      {/* Zoom scales 100dvh too, so divide it back out to fit the viewport */}
      <div style={{ ...styles.app, height: zoom === 1 ? '100dvh' : `calc(100dvh / ${zoom})` }}>
        <AppHeader />

        {!wsConnected && (
          <div style={styles.wsBanner} role="alert" aria-live="polite">
            <RefreshCwIcon size={14} aria-hidden="true" />
            Reconnecting to server…
          </div>
        )}

        <main style={styles.main} className="app-main">
          <section
            style={styles.panel}
            className={activeTab === 'queue' ? 'panel-library-mobile-hidden' : ''}
            data-testid="library-panel"
          >
            <LibraryTree key={idleResetCount} ref={libraryRef} mode={narrow ? (activeTab === 'search' ? 'search' : 'browse') : 'full'} />
          </section>
          <section
            style={{ ...styles.panel, borderLeft: '1px solid var(--color-divider)' }}
            className={activeTab !== 'queue' ? 'panel-queue-mobile-hidden' : ''}
            data-testid="queue-panel-section"
          >
            <QueuePanel />
          </section>
        </main>

        {narrow && activeTab !== 'queue' && <SlimNowPlaying />}
        <TabBar />
      </div>
    </>
  )
}

const styles: Record<string, React.CSSProperties> = {
  app: {
    display: 'flex',
    flexDirection: 'column',
    height: '100dvh',
    background: 'var(--color-bg)',
  },
  wsBanner: {
    flexShrink: 0,
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    padding: '7px 16px',
    background: 'var(--color-accent-100)',
    color: 'var(--color-accent-800)',
    fontSize: 12.5,
    fontWeight: 600,
    borderBottom: '1px solid var(--color-divider)',
  },
  main: {
    flex: 1,
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 5fr) minmax(0, 7fr)',
    minHeight: 0,
    overflow: 'hidden',
  },
  panel: {
    overflow: 'hidden',
  },
}
