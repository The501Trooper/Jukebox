import { UserIcon, MusicIcon, MaximizeIcon, MinimizeIcon, VolumeXIcon, TvIcon, QrCodeIcon, MonitorCogIcon } from 'lucide-react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { useConfigStore, usePlayerName } from '../store/configStore'
import { useIsNarrow, useMediaQuery } from '../hooks/useMediaQuery'
import { useFullscreen } from '../hooks/useFullscreen'
import { Button, IconButton } from './ui/Button'
import UserMenu from './UserMenu'

export default function AppHeader() {
  const { userMenuOpen, setUserMenuOpen, setExplainOpen, setConnectOpen } = useUiStore()
  const { user } = useAuthStore()
  const jukeboxName = useConfigStore((s) => s.jukeboxName)
  const playerName = usePlayerName()
  const narrow = useIsNarrow()
  // Phones held upright have no room for the cue; landscape phones and tablets keep it
  const phonePortrait = useMediaQuery('(max-width: 767px) and (orientation: portrait)')
  const isKiosk = user?.username === 'kiosk'
  const { isFullscreen, toggleFullscreen } = useFullscreen()
  // The kiosk is a touchscreen: bigger header targets
  const btnSize = isKiosk ? 44 : 40

  return (
    <header style={styles.header}>
      <span style={styles.brand}>{jukeboxName}</span>
      {isKiosk && <span style={styles.kioskTag}>Kiosk</span>}
      <span style={{ flex: 1 }} />

      {/* "This device is a remote" cue → explainer dialog */}
      {phonePortrait ? null : narrow ? (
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

      {isKiosk && (narrow ? (
        <IconButton aria-label="Join from your phone" onClick={() => setConnectOpen(true)} style={{ width: 44, height: 44 }}>
          <QrCodeIcon size={20} aria-hidden="true" />
        </IconButton>
      ) : (
        <Button variant="primary" size="lg" onClick={() => setConnectOpen(true)}>
          <QrCodeIcon size={18} aria-hidden="true" />Join from your phone
        </Button>
      ))}
      {isKiosk && (
        <IconButton
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          onClick={toggleFullscreen}
          style={{ width: 44, height: 44 }}
        >
          {isFullscreen
            ? <MinimizeIcon size={18} aria-hidden="true" />
            : <MaximizeIcon size={18} aria-hidden="true" />}
        </IconButton>
      )}
      <IconButton aria-label="Open player view" onClick={() => navigate('/player')} style={{ width: btnSize, height: btnSize }}>
        <MusicIcon size={18} aria-hidden="true" />
      </IconButton>
      <div style={{ position: 'relative' }}>
        <IconButton
          aria-label={isKiosk ? 'Device menu' : 'User menu'}
          aria-expanded={userMenuOpen}
          data-user-menu-toggle
          onClick={() => setUserMenuOpen(!userMenuOpen)}
          style={{ width: btnSize, height: btnSize }}
        >
          {isKiosk ? <MonitorCogIcon size={18} aria-hidden="true" /> : <UserIcon size={18} aria-hidden="true" />}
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
    padding: '8px 12px',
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
    fontSize: 14,
    letterSpacing: 0,
    color: 'var(--color-neutral-700)',
  },
  cueNarrow: {
    gap: 5,
    padding: '0 9px',
    fontFamily: 'var(--font-body)',
    fontWeight: 500,
    fontSize: 14,
    letterSpacing: 0,
    maxWidth: 150,
  },
  cueName: { overflow: 'hidden', textOverflow: 'ellipsis' },
  kioskTag: {
    flexShrink: 0,
    padding: '2px 7px',
    font: '600 13px var(--font-heading)',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: 'var(--color-accent-700)',
    border: '1px solid var(--color-accent-400)',
    borderRadius: 'var(--radius-sm)',
  },
}
