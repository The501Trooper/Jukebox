import { useRef, useState, useCallback, useEffect, useMemo } from 'react'

const LETTERS = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K',
  'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z']

interface AlphaScrubberProps {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  /** The artists the tree currently shows, used to dim letters with none */
  artists: { id: number; name: string }[]
  sortDir: 'asc' | 'desc'
}

/** '#' for anything that doesn't start with A–Z, else the uppercase letter */
function initialOf(name: string): string {
  const c = name.trim().charAt(0).toUpperCase()
  return c >= 'A' && c <= 'Z' ? c : '#'
}

// '#' sorts before A
const rank = (letter: string) => (letter === '#' ? 0 : letter.charCodeAt(0) - 64)

/**
 * 26px A–Z rail beside the library tree. Tapping (or dragging over) a letter
 * smooth-scrolls to the first artist at or after it in the current sort
 * direction. Letters with no artists are dimmed.
 */
export default function AlphaScrubber({ scrollContainerRef, artists, sortDir }: AlphaScrubberProps) {
  const [activeLetter, setActiveLetter] = useState<string | null>(null)
  // bubbleTopPct: top position of bubble as percentage of strip height (0–100)
  const [bubbleTopPct, setBubbleTopPct] = useState(0)
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)

  const letters = useMemo(() => (sortDir === 'desc' ? [...LETTERS].reverse() : LETTERS), [sortDir])
  const present = useMemo(() => new Set(artists.map((a) => initialOf(a.name))), [artists])

  const scrollToLetter = useCallback((letter: string) => {
    const container = scrollContainerRef.current
    if (!container) return
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-artist-name]'))
    if (rows.length === 0) return

    // Rows are already in display order; take the first one at or past the
    // letter in that direction, or the last row if the letter is past them all.
    const want = rank(letter)
    const target = rows.find((el) => {
      const r = rank(initialOf(el.dataset.artistName ?? ''))
      return sortDir === 'desc' ? r <= want : r >= want
    }) ?? rows[rows.length - 1]

    target.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [scrollContainerRef, sortDir])

  const letterFromY = useCallback((clientY: number): { letter: string; topPct: number } | null => {
    const strip = stripRef.current
    if (!strip) return null
    const rect = strip.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    const index = Math.min(letters.length - 1, Math.floor(ratio * letters.length))
    // Center the bubble on the chosen letter slot
    const topPct = ((index + 0.5) / letters.length) * 100
    return { letter: letters[index], topPct }
  }, [letters])

  const startFadeTimer = useCallback(() => {
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current)
    fadeTimerRef.current = setTimeout(() => setActiveLetter(null), 800)
  }, [])

  useEffect(() => () => {
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current)
  }, [])

  function jump(letter: string, topPct: number) {
    setActiveLetter(letter)
    setBubbleTopPct(topPct)
    scrollToLetter(letter)
  }

  function handleClick(e: React.MouseEvent) {
    const result = letterFromY(e.clientY)
    if (!result) return
    jump(result.letter, result.topPct)
    startFadeTimer()
  }

  const handleTouchStart = useCallback((e: TouchEvent) => {
    e.preventDefault()
    const result = letterFromY(e.touches[0].clientY)
    if (!result) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    scrollToLetter(result.letter)
  }, [letterFromY, scrollToLetter])

  const handleTouchMove = useCallback((e: TouchEvent) => {
    e.preventDefault()
    const result = letterFromY(e.touches[0].clientY)
    if (!result || result.letter === activeLetter) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    scrollToLetter(result.letter)
  }, [activeLetter, letterFromY, scrollToLetter])

  // Attach touch listeners imperatively with { passive: false } to allow preventDefault()
  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    el.addEventListener('touchstart', handleTouchStart, { passive: false })
    el.addEventListener('touchmove', handleTouchMove, { passive: false })
    el.addEventListener('touchend', startFadeTimer)
    return () => {
      el.removeEventListener('touchstart', handleTouchStart)
      el.removeEventListener('touchmove', handleTouchMove)
      el.removeEventListener('touchend', startFadeTimer)
    }
  }, [handleTouchStart, handleTouchMove, startFadeTimer])

  return (
    <div
      ref={stripRef}
      role="listbox"
      aria-label="Jump to letter"
      data-testid="alpha-rail"
      style={st.strip}
      onClick={handleClick}
    >
      {/* Bubble label — to the left of the rail */}
      {activeLetter && (
        <div style={{ ...st.bubble, top: `${bubbleTopPct}%` }}>{activeLetter}</div>
      )}

      {letters.map((letter) => {
        const isActive = activeLetter === letter
        const has = present.has(letter)
        return (
          <span
            key={letter}
            role="option"
            aria-label={`Jump to artists starting with ${letter === '#' ? 'symbol' : letter}`}
            aria-selected={isActive}
            aria-disabled={!has || undefined}
            className="alpha-letter"
            style={{
              ...st.letter,
              color: isActive ? 'var(--color-accent-700)' : has ? 'var(--color-text)' : 'var(--color-neutral-500)',
              opacity: has || isActive ? 1 : 0.55,
              fontWeight: isActive ? 700 : 600,
            }}
          >
            {letter}
          </span>
        )
      })}
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  strip: {
    position: 'relative',
    flexShrink: 0,
    width: 26,
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    alignItems: 'stretch',
    padding: '6px 0',
    borderLeft: '1px solid var(--color-divider)',
    cursor: 'pointer',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    touchAction: 'none',
  },
  letter: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 0,
    font: '600 10.5px var(--font-heading)',
    lineHeight: 1,
  },
  bubble: {
    position: 'absolute',
    right: '100%',
    transform: 'translateY(-50%)',
    marginRight: 8,
    width: 36,
    height: 36,
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-text)',
    color: 'var(--color-bg)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    font: '600 18px var(--font-heading)',
    pointerEvents: 'none',
    boxShadow: 'var(--shadow-md)',
  },
}
