import { useEffect, useRef, useState } from 'react'
import {
  UserIcon,
  SettingsIcon,
  SunMoonIcon,
  LogOutIcon,
  LogInIcon,
  TvIcon,
  MonitorCogIcon,
  QrCodeIcon,
  ListMusicIcon,
  ShieldIcon,
  TriangleAlertIcon,
  MaximizeIcon,
  MinimizeIcon,
  UserRoundPlusIcon,
} from 'lucide-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { apiListProblemFiles } from '../api/admin'
import { navigate } from '../router'
import { useFullscreen } from '../hooks/useFullscreen'
import { adminHref } from './admin/adminHref'
import TextSizeButtons from './TextSizeButtons'

const THEME_CYCLE = { auto: 'light', light: 'dark', dark: 'auto' } as const
const THEME_LABEL = { auto: 'Auto', light: 'Light', dark: 'Dark' } as const

type Item = {
  label: string
  Icon: typeof UserIcon
  onClick: () => void
  /** Keep the menu open (light/dark cycles in place) */
  stay?: boolean
  danger?: boolean
  badge?: string
}

/**
 * User menu, grouped by role (handoff role table):
 * You · This device · House (admin) · Exit kiosk (kiosk).
 */
export default function UserMenu() {
  const {
    setUserMenuOpen, theme, setTheme,
    setDisplaySettingsOpen, setProfileOpen, setConnectOpen, setLoginOpen,
  } = useUiStore()
  const { user, logout, kioskLogin } = useAuthStore()
  const isKiosk = user?.username === 'kiosk'
  const isAdmin = user?.role === 'admin'
  const { isFullscreen, toggleFullscreen } = useFullscreen()
  const [issueCount, setIssueCount] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false)
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setUserMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [setUserMenuOpen])

  // "Issues (n)" for admins
  useEffect(() => {
    if (!isAdmin) return
    let cancelled = false
    apiListProblemFiles().then((f) => { if (!cancelled) setIssueCount(f.length) }).catch(() => {})
    return () => { cancelled = true }
  }, [isAdmin])

  async function signInAsSomeone() {
    await logout()
    setLoginOpen(true)
  }

  const userId = user ? String(user.id) : null
  const you: Item[] = user
    ? [
        { label: 'Profile & history', Icon: UserIcon, onClick: () => setProfileOpen(true) },
        ...(!isKiosk ? [{ label: 'Sign out', Icon: LogOutIcon, onClick: logout, danger: true }] : []),
      ]
    : [{ label: 'Sign in or register', Icon: LogInIcon, onClick: () => setLoginOpen(true) }]

  const device: Item[] = [
    { label: `Light or dark: ${THEME_LABEL[theme]}`, Icon: SunMoonIcon, onClick: () => setTheme(THEME_CYCLE[theme]), stay: true },
    { label: 'Display settings', Icon: SettingsIcon, onClick: () => setDisplaySettingsOpen(true) },
    ...(isKiosk
      ? [{ label: isFullscreen ? 'Exit fullscreen' : 'Fullscreen', Icon: isFullscreen ? MinimizeIcon : MaximizeIcon, onClick: toggleFullscreen }]
      : [
          { label: 'Use as the Player', Icon: TvIcon, onClick: () => navigate('/player') },
          { label: 'Switch to kiosk mode', Icon: MonitorCogIcon, onClick: kioskLogin },
        ]),
  ]

  const house: Item[] = isAdmin
    ? [
        { label: 'Join from your phone', Icon: QrCodeIcon, onClick: () => setConnectOpen(true) },
        { label: 'Playlist builder', Icon: ListMusicIcon, onClick: () => navigate('/playlists') },
        { label: 'Admin', Icon: ShieldIcon, onClick: () => navigate(adminHref('users')) },
        {
          label: 'Issues',
          Icon: TriangleAlertIcon,
          onClick: () => navigate(adminHref('issues')),
          badge: issueCount ? String(issueCount) : undefined,
        },
      ]
    : []

  const exitKiosk: Item[] = isKiosk
    ? [
        { label: 'Sign in as someone', Icon: UserRoundPlusIcon, onClick: signInAsSomeone },
        { label: 'Sign out', Icon: LogOutIcon, onClick: logout, danger: true },
      ]
    : []

  const groups: { label: string; items: Item[] }[] = [
    { label: 'You', items: you },
    { label: 'This device', items: device },
    { label: 'House', items: house },
    { label: 'Exit kiosk', items: exitKiosk },
  ].filter((g) => g.items.length > 0)

  const displayName = isKiosk ? 'Kiosk' : user ? (user.first_name ?? user.username) : 'Guest'
  const displaySub = isKiosk
    ? 'Shared device · Advanced'
    : user ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : 'Not signed in'

  return (
    <div ref={menuRef} style={st.menu} role="menu" aria-label={isKiosk ? 'Device menu' : 'User menu'}>
      <div style={st.head}>
        <div style={st.name}>{displayName}</div>
        <div style={st.sub} data-testid="menu-role">{displaySub}</div>
      </div>
      {groups.map((g) => (
        <div key={g.label} style={st.group} role="group" aria-label={g.label}>
          <div style={st.groupLabel} aria-hidden="true">{g.label}</div>
          {g.label === 'This device' && (
            <div style={st.textSize}>
              <span style={st.textSizeLabel}>Text size</span>
              <TextSizeButtons userId={userId} fill />
            </div>
          )}
          {g.items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className="menu-item"
              style={item.danger ? { color: 'var(--color-danger)' } : undefined}
              onClick={async () => {
                if (!item.stay) setUserMenuOpen(false)
                await item.onClick()
              }}
            >
              <item.Icon size={16} aria-hidden="true" style={{ color: item.danger ? 'inherit' : 'var(--color-neutral-700)', flexShrink: 0 }} />
              <span style={{ flex: 1 }}>{item.label}</span>
              {item.badge && <span style={st.badge} aria-label={`${item.badge} open`}>{item.badge}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  menu: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    right: 0,
    width: 268,
    maxWidth: 'calc(100vw - 24px)',
    maxHeight: 'calc(100dvh - 80px)',
    overflowY: 'auto',
    background: 'var(--color-bg)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
    zIndex: 20,
    boxShadow: 'var(--shadow-lg)',
  },
  head: { padding: '12px 14px', borderBottom: '1px solid var(--color-divider)' },
  name: { font: '600 17px var(--font-heading)' },
  sub: { fontSize: 12, color: 'var(--color-neutral-700)' },
  group: { padding: '6px 4px', borderBottom: '1px solid var(--color-divider)' },
  groupLabel: {
    padding: '4px 10px 2px',
    font: '600 10.5px var(--font-heading)',
    letterSpacing: '0.16em',
    textTransform: 'uppercase',
    color: 'var(--color-neutral-600)',
  },
  textSize: { padding: '6px 10px 8px', display: 'flex', flexDirection: 'column', gap: 6 },
  textSizeLabel: { fontSize: 14 },
  badge: {
    minWidth: 20,
    padding: '1px 6px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-danger)',
    color: '#fff',
    fontSize: 11.5,
    fontWeight: 700,
    textAlign: 'center',
  },
}
