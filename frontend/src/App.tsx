import { useCallback, useEffect, useRef } from 'react'
import './index.css'
import './App.css'
import StreamPlayer from './components/StreamPlayer'
import AppHeader from './components/AppHeader'
import TabBar from './components/TabBar'
import LibraryTree from './components/LibraryTree'
import type { LibraryTreeHandle } from './components/LibraryTree'
import QueuePanel from './components/QueuePanel'
import NowPlayingBar from './components/NowPlayingBar'
import PlayerView from './components/PlayerView'
import PlaylistBuilderView from './components/PlaylistBuilderView'
import SettingsModal from './components/SettingsModal'
import ProfileModal from './components/ProfileModal'
import ConnectModal from './components/ConnectModal'
import LoginModal from './components/LoginModal'
import PlaylistsModal from './components/PlaylistsModal'
import DownloadVideoModal from './components/DownloadVideoModal'
import Toast from './components/Toast'
import { useUiStore } from './store/uiStore'
import { usePlayerStore } from './store/playerStore'
import { useAuthStore } from './store/authStore'
import { apiGetPublicConfig } from './api/admin'
import { useConfigStore } from './store/configStore'
import { startWebSocket } from './api/websocket'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { usePathname } from './router'

export default function App() {
  const { activeTab, wsConnected, theme, uiScale, settingsOpen, profileOpen, connectOpen, loginOpen, playlistsOpen, downloadVideoOpen, loadUiScale } = useUiStore()
  const { checkAuth, user } = useAuthStore()
  const { jukeboxName, setJukeboxName, setPlayerUpNextSeconds } = useConfigStore()

  // Apply manual theme override to <html>; "auto" defers to OS via @media
  useEffect(() => {
    const el = document.documentElement
    if (theme === 'auto') delete el.dataset.theme
    else el.dataset.theme = theme
  }, [theme])

  // Apply per-user UI scale via CSS zoom — works with px-based inline styles
  useEffect(() => {
    document.documentElement.style.zoom = uiScale === 1.0 ? '' : String(uiScale)
  }, [uiScale])

  // Load per-user scale from localStorage when auth state is known
  useEffect(() => {
    loadUiScale(user ? String(user.id) : null)
  }, [user?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch public config once on mount
  useEffect(() => {
    apiGetPublicConfig()
      .then(cfg => {
        setJukeboxName(cfg.jukebox_name)
        setPlayerUpNextSeconds(cfg.player_up_next_seconds)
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

  const pathname = usePathname()
  const isPlayerPage = pathname === '/player'
  const isPlaylistsPage = pathname === '/playlists'
  const showVideoFull = isPlayerPage && displayedTrack?.type === 'video'

  useEffect(() => {
    checkAuth()
    // startWebSocket fires syncState() on the first onopen, which fetches
    // now-playing and queue — no separate calls needed here.
    startWebSocket()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const focusSearch = useCallback(() => { libraryRef.current?.focusSearch() }, [])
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
      {settingsOpen && <SettingsModal />}
      {profileOpen && <ProfileModal />}
      {connectOpen && <ConnectModal />}
      {loginOpen && <LoginModal />}
      {playlistsOpen && <PlaylistsModal />}
      {downloadVideoOpen && <DownloadVideoModal />}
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

  if (isPlaylistsPage) {
    const idParam = new URLSearchParams(window.location.search).get('id')
    const playlistId = idParam ? Number(idParam) : null
    return (
      <>
        {streamPlayer}
        <PlaylistBuilderView playlistId={playlistId} />
        {settingsOpen && <SettingsModal />}
        {profileOpen && <ProfileModal />}
        {connectOpen && <ConnectModal />}
        {loginOpen && <LoginModal />}
        <Toast />
      </>
    )
  }

  // -------------------------------------------------------------------------
  // / — control UI (library + queue + now-playing bar)
  // -------------------------------------------------------------------------
  return (
    <>
      {streamPlayer}
      {modals}
      <div style={styles.app}>
        <AppHeader />
        <TabBar />

        {!wsConnected && (
          <div style={styles.wsBanner} role="alert" aria-live="polite">
            Reconnecting to server…
          </div>
        )}

        <main style={styles.main} className="app-main">
          <section
            style={styles.panel}
            className={activeTab === 'queue' ? 'panel-library-mobile-hidden' : ''}
            data-testid="library-panel"
          >
            <LibraryTree ref={libraryRef} />
          </section>
          <section
            style={{ ...styles.panel, borderLeft: '0.5px solid var(--border-tertiary)' }}
            className={activeTab === 'library' ? 'panel-queue-mobile-hidden' : ''}
            data-testid="queue-panel-section"
          >
            <QueuePanel />
          </section>
        </main>

        <NowPlayingBar />
      </div>
    </>
  )
}

const styles: Record<string, React.CSSProperties> = {
  app: {
    display: 'flex',
    flexDirection: 'column',
    height: '100dvh',
    background: 'var(--bg-primary)',
  },
  wsBanner: {
    background: 'var(--bg-warning)',
    color: 'var(--text-warning)',
    fontSize: 12,
    fontWeight: 500,
    textAlign: 'center',
    padding: '6px 16px',
    letterSpacing: '0.2px',
  },
  main: {
    flex: 1,
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    minHeight: 0,
    overflow: 'hidden',
  },
  panel: {
    overflow: 'hidden',
  },
}
