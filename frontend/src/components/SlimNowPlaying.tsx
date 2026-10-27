import { ChevronUpIcon } from 'lucide-react'
import { usePlayerStore } from '../store/playerStore'
import { useUiStore } from '../store/uiStore'
import { usePlayerName } from '../store/configStore'
import CoverArt from './CoverArt'

/**
 * Mobile only: a one-line Now Playing strip shown while the Library tab is
 * open (the full card lives at the top of the Queue tab). Tap → Queue tab.
 */
export default function SlimNowPlaying() {
  const { nowPlaying, position, duration } = usePlayerStore()
  const setActiveTab = useUiStore((s) => s.setActiveTab)
  const playerName = usePlayerName()

  if (!nowPlaying) return null

  const total = duration || nowPlaying.duration_seconds || 0
  const progress = total > 0 ? Math.min(100, (position / total) * 100) : 0
  const sub = [nowPlaying.artist_name, `on the ${playerName}`].filter(Boolean).join(' · ')

  return (
    <button
      style={st.bar}
      aria-label="Now playing. Open queue"
      onClick={() => setActiveTab('queue')}
      data-testid="slim-now-playing"
    >
      <CoverArt url={nowPlaying.cover_url} type={nowPlaying.type} size={38} radius="var(--radius-sm)" style={st.cover} />
      <span style={st.text}>
        <span style={st.title}>{nowPlaying.title}</span>
        <span style={st.sub}>{sub}</span>
      </span>
      <ChevronUpIcon size={18} aria-hidden="true" />
      <span style={{ ...st.progress, width: `${progress}%` }} />
    </button>
  )
}

const st: Record<string, React.CSSProperties> = {
  bar: {
    flexShrink: 0,
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 12px calc(8px + env(safe-area-inset-bottom, 0px))',
    border: 'none',
    borderTop: '1px solid var(--color-text)',
    background: 'var(--color-surface)',
    color: 'var(--color-text)',
    textAlign: 'left',
    cursor: 'pointer',
    font: 'inherit',
  },
  cover: { border: '1px solid var(--color-divider)', background: 'var(--color-accent-100)', color: 'var(--color-accent)' },
  text: { flex: 1, minWidth: 0 },
  title: {
    display: 'block',
    font: '600 15px/1.05 var(--font-heading)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sub: {
    display: 'block',
    fontSize: 11.5,
    color: 'var(--color-neutral-700)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  progress: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    height: 2,
    background: 'var(--color-accent)',
    transition: 'width 1s linear',
  },
}
