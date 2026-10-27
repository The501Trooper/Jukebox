import { UserIcon, MusicIcon, MaximizeIcon, MinimizeIcon, VolumeXIcon, TvIcon } from 'lucide-react'
import { useState, useEffect } from 'react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { useConfigStore, usePlayerName } from '../store/configStore'
import { useIsNarrow } from '../hooks/useMediaQuery'
import { Button, IconButton } from './ui/Button'
import UserMenu from './UserMenu'

export default function AppHeader() {
  const { userMenuOpen, setUserMenuOpen, setExplainOpen } = useUiStore()
  const { user } = useAuthStore()
  const jukeboxName = useConfigStore((s) => s.jukeboxName)
  const playerName = usePlayerName()
  const narrow = useIsNarrow()
  const isKiosk = user?.username === 'kiosk'
  const [isFullscreen, setIsFullscreen] = useState(!!document.fullscreenElement)

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen()
    } else {
      document.documentElement.requestFullscreen()
    }
  }

  return (
    <header style={styles.header}>
      <span style={styles.brand}>{jukeboxName}</span>
      <span style={{ flex: 1 }} />

      {/* "This device is a remote" cue → explainer dialog */}
      {narrow ? (
        <Button aria-label="Where the sound plays" onClick={() => setExplainOpen(true)} style={styles.cueNarrow}>
          <TvIcon size={15} aria-hidden="true" />
          <span style={styles.cueName}>{playerName}</span>
        </Button>
      ) : (
        <Button variant="ghost" onClick={() => setExplainOpen(true)} style={styles.cueWide}>
          <VolumeXIcon size={15} aria-hidden="true" />
          <span>
            This screen is silent. Sound plays on the{' '}
            <b style={{ fontWeight: 600, color: 'var(--color-accent-800)' }}>{playerName}</b>
          </span>
        </Button>
      )}

      {isKiosk && (
        <IconButton
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          onClick={toggleFullscreen}
          style={styles.iconBtn}
        >
          {isFullscreen
            ? <MinimizeIcon size={18} aria-hidden="true" />
            : <MaximizeIcon size={18} aria-hidden="true" />}
        </IconButton>
      )}
      <IconButton aria-label="Open player view" onClick={() => navigate('/player')} style={styles.iconBtn}>
        <MusicIcon size={18} aria-hidden="true" />
      </IconButton>
      <div style={{ position: 'relative' }}>
        <IconButton
          aria-label="User menu"
          aria-expanded={userMenuOpen}
          onClick={() => setUserMenuOpen(!userMenuOpen)}
          style={styles.iconBtn}
        >
          <UserIcon size={18} aria-hidden="true" />
        </IconButton>
        {userMenuOpen && <UserMenu />}
      </div>
    </header>
  )
}

const styles: Record<string, React.CSSProperties> = {
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '10px 16px',
    borderBottom: '1px solid var(--color-divider)',
    position: 'relative',
    flexShrink: 0,
    background: 'var(--color-bg)',
  },
  brand: {
    font: '600 20px var(--font-heading)',
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  },
  cueWide: {
    fontFamily: 'var(--font-body)',
    fontWeight: 400,
    fontSize: 12.5,
    letterSpacing: 0,
    color: 'var(--color-neutral-700)',
  },
  cueNarrow: {
    gap: 5,
    padding: '0 9px',
    fontFamily: 'var(--font-body)',
    fontWeight: 500,
    fontSize: 12,
    letterSpacing: 0,
    maxWidth: 150,
  },
  cueName: { overflow: 'hidden', textOverflow: 'ellipsis' },
  iconBtn: { width: 40, height: 40 },
}
