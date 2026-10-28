import { useEffect, useState } from 'react'
import { ArrowLeftIcon } from 'lucide-react'
import { navigate } from '../../router'
import { useAuthStore } from '../../store/authStore'
import { apiListProblemFiles } from '../../api/admin'
import { useIsNarrow } from '../../hooks/useMediaQuery'
import UsersTab from './UsersTab'
import AppTab from './AppTab'
import LibraryTab from './LibraryTab'
import DownloaderTab from './DownloaderTab'
import IssuesTab from './IssuesTab'
import { adminHref, type AdminTab } from './adminHref'

const TABS: { id: AdminTab; label: string }[] = [
  { id: 'users', label: 'Users' },
  { id: 'app', label: 'App' },
  { id: 'library', label: 'Library' },
  { id: 'downloader', label: 'Downloader' },
  { id: 'issues', label: 'Issues' },
]

function tabFromUrl(): AdminTab {
  const t = new URLSearchParams(window.location.search).get('tab')
  return TABS.some((x) => x.id === t) ? (t as AdminTab) : 'users'
}

/**
 * /admin — the admin-only settings (formerly the Settings modal's admin tabs)
 * on a full page: header, 220px side nav (a tab strip under 768px), 820px column.
 */
/** `zoom` is the page's CSS text-size zoom; the page height divides it back out */
export default function AdminView({ zoom = 1 }: { zoom?: number }) {
  const user = useAuthStore((s) => s.user)
  const narrow = useIsNarrow()
  const [tab, setTab] = useState<AdminTab>(tabFromUrl)
  const [issueCount, setIssueCount] = useState<number | null>(null)

  // Back/forward between ?tab= entries
  useEffect(() => {
    const handler = () => setTab(tabFromUrl())
    window.addEventListener('popstate', handler)
    return () => window.removeEventListener('popstate', handler)
  }, [])

  // Re-count whenever the Issues tab is left, since clearing a file there changes it
  useEffect(() => {
    let cancelled = false
    apiListProblemFiles().then((f) => { if (!cancelled) setIssueCount(f.length) }).catch(() => {})
    return () => { cancelled = true }
  }, [tab])

  function selectTab(id: AdminTab) {
    setTab(id)
    window.history.replaceState(null, '', adminHref(id))
  }

  const label = TABS.find((t) => t.id === tab)!.label

  return (
    <div style={{ ...st.page, height: zoom === 1 ? '100dvh' : `calc(100dvh / ${zoom})` }} data-testid="admin-view">
      <header style={st.header}>
        <a
          href="/"
          className="btn btn-ghost"
          style={{ textDecoration: 'none' }}
          onClick={(e) => { e.preventDefault(); navigate('/') }}
        >
          <ArrowLeftIcon size={16} aria-hidden="true" />Jukebox
        </a>
        <span style={st.vDivider} aria-hidden="true" />
        <span style={st.title}>Admin</span>
        <span style={{ flex: 1 }} />
        {!narrow && <span style={st.note}>Changes apply to the whole house</span>}
      </header>

      <div style={{ ...st.body, flexDirection: narrow ? 'column' : 'row' }}>
        <nav aria-label="Admin sections" style={narrow ? st.strip : st.side}>
          {TABS.map((t) => {
            const active = tab === t.id
            return (
              <button
                key={t.id}
                type="button"
                className="admin-nav-item"
                aria-current={active ? 'page' : undefined}
                onClick={() => selectTab(t.id)}
                style={narrow ? { flexShrink: 0 } : undefined}
              >
                {t.label}
                {t.id === 'issues' && !!issueCount && <span style={st.count}>{issueCount}</span>}
              </button>
            )
          })}
        </nav>

        <main style={st.main}>
          <div style={{ ...st.column, padding: narrow ? '20px 16px 64px' : st.column.padding }}>
            <h1 style={st.h1}>{label}</h1>
            {tab === 'users' && user && <UsersTab currentUserId={user.id} />}
            {tab === 'app' && <AppTab />}
            {tab === 'library' && <LibraryTab />}
            {tab === 'downloader' && <DownloaderTab />}
            {tab === 'issues' && <IssuesTab />}
          </div>
        </main>
      </div>
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  page: { display: 'flex', flexDirection: 'column', height: '100dvh', background: 'var(--color-bg)', color: 'var(--color-text)' },
  header: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '10px 16px',
    minHeight: 60,
    borderBottom: '1px solid var(--color-divider)',
  },
  vDivider: { width: 1, height: 24, background: 'var(--color-divider)' },
  title: { font: '600 20px var(--font-heading)', letterSpacing: '0.08em', textTransform: 'uppercase' },
  note: { fontSize: 12.5, color: 'var(--color-neutral-700)' },
  body: { flex: 1, minHeight: 0, display: 'flex' },
  side: {
    width: 220,
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: '16px 0',
    borderRight: '1px solid var(--color-divider)',
    overflowY: 'auto',
  },
  strip: {
    flexShrink: 0,
    display: 'flex',
    overflowX: 'auto',
    borderBottom: '1px solid var(--color-divider)',
  },
  count: {
    marginLeft: 'auto',
    minWidth: 20,
    padding: '1px 6px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-danger)',
    color: '#fff',
    fontSize: 11.5,
    fontWeight: 700,
    fontFamily: 'var(--font-body)',
    textAlign: 'center',
  },
  main: { flex: 1, minWidth: 0, overflowY: 'auto' },
  column: { maxWidth: 820, padding: '24px 24px 64px' },
  h1: { font: '600 34px var(--font-heading)', margin: '0 0 20px' },
}
