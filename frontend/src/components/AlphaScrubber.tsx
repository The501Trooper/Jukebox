import { useRef, useState, useCallback, useEffect } from 'react'

const LETTERS = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K',
  'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z']

interface AlphaScrubberProps {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  artists: { id: number; name: string }[]
  sortDir: 'asc' | 'desc'
}

export default function AlphaScrubber({ scrollContainerRef, artists: _artists, sortDir }: AlphaScrubberProps) {
  const [activeLetter, setActiveLetter] = useState<string | null>(null)
  // bubbleTopPct: top position of bubble as percentage of strip height (0–100)
  const [bubbleTopPct, setBubbleTopPct] = useState(0)
  const [hoveredLetter, setHoveredLetter] = useState<string | null>(null)
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)

  const letters = sortDir === 'desc' ? [...LETTERS].reverse() : LETTERS

  function scrollToLetter(letter: string) {
    const container = scrollContainerRef.current
    if (!container) return
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-artist-name]'))
    if (rows.length === 0) return

    let target: HTMLElement | null = null

    if (letter === '#') {
      target = rows.find((el) => !/^[a-zA-Z]/.test(el.dataset.artistName ?? '')) ?? null
      if (!target) target = sortDir === 'desc' ? rows[rows.length - 1] : rows[0]
    } else {
      target = rows.find((el) =>
        (el.dataset.artistName ?? '').toUpperCase().startsWith(letter)
      ) ?? null

      if (!target) {
        const letterCode = letter.charCodeAt(0)
        let best: HTMLElement | null = null
        let bestDist = Infinity
        for (const row of rows) {
          const name = (row.dataset.artistName ?? '').toUpperCase()
          if (!name) continue
          const dist = Math.abs(name.charCodeAt(0) - letterCode)
          if (dist < bestDist) { bestDist = dist; best = row }
        }
        target = best
      }
    }

    if (target) {
      target.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }
  }

  function letterFromY(clientY: number): { letter: string; topPct: number } | null {
    const strip = stripRef.current
    if (!strip) return null
    const rect = strip.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    const index = Math.min(letters.length - 1, Math.floor(ratio * letters.length))
    // Center the bubble on the chosen letter slot
    const topPct = ((index + 0.5) / letters.length) * 100
    return { letter: letters[index], topPct }
  }

  const startFadeTimer = useCallback(() => {
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current)
    fadeTimerRef.current = setTimeout(() => setActiveLetter(null), 800)
  }, [])

  // Wrap letterFromY in useCallback so it can be a dependency
  const memoLetterFromY = useCallback(letterFromY, [letters])

  // Wrap scrollToLetter in useCallback so it can be a dependency
  const memoScrollToLetter = useCallback(scrollToLetter, [sortDir])

  function handleClick(e: React.MouseEvent) {
    const result = memoLetterFromY(e.clientY)
    if (!result) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    memoScrollToLetter(result.letter)
    startFadeTimer()
  }

  const handleTouchStart = useCallback((e: TouchEvent) => {
    e.preventDefault()
    const touch = e.touches[0]
    const result = memoLetterFromY(touch.clientY)
    if (!result) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    memoScrollToLetter(result.letter)
  }, [memoLetterFromY, memoScrollToLetter])

  const handleTouchMove = useCallback((e: TouchEvent) => {
    e.preventDefault()
    const touch = e.touches[0]
    const result = memoLetterFromY(touch.clientY)
    if (!result) return
    if (result.letter !== activeLetter) {
      setActiveLetter(result.letter)
      setBubbleTopPct(result.topPct)
      memoScrollToLetter(result.letter)
    }
  }, [activeLetter, memoLetterFromY, memoScrollToLetter])

  const handleTouchEnd = useCallback(() => {
    startFadeTimer()
  }, [startFadeTimer])

  // Attach touch listeners imperatively with { passive: false } to allow preventDefault()
  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    el.addEventListener('touchstart', handleTouchStart as unknown as EventListener, { passive: false })
    el.addEventListener('touchmove', handleTouchMove as unknown as EventListener, { passive: false })
    el.addEventListener('touchend', handleTouchEnd as unknown as EventListener)
    return () => {
      el.removeEventListener('touchstart', handleTouchStart as unknown as EventListener)
      el.removeEventListener('touchmove', handleTouchMove as unknown as EventListener)
      el.removeEventListener('touchend', handleTouchEnd as unknown as EventListener)
    }
  }, [handleTouchStart, handleTouchMove, handleTouchEnd])

  return (
    <div
      ref={stripRef}
      role="listbox"
      aria-label="Jump to letter"
      style={{
        position: 'absolute',
        right: 0,
        top: 0,
        width: 16,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingTop: 4,
        paddingBottom: 4,
        zIndex: 10,
        cursor: 'pointer',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
      onClick={handleClick}
    >
      {/* Bubble label — position: absolute inside the strip, to its left */}
      {activeLetter && (
        <div
          style={{
            position: 'absolute',
            top: `${bubbleTopPct}%`,
            right: '100%',
            transform: 'translateY(-50%)',
            marginRight: 6,
            width: 28,
            height: 28,
            borderRadius: 14,
            background: 'var(--bg-secondary)',
            color: 'var(--text-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 13,
            fontWeight: 600,
            pointerEvents: 'none',
            boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
            whiteSpace: 'nowrap',
          }}
        >
          {activeLetter}
        </div>
      )}

      {letters.map((letter) => {
        const isActive = activeLetter === letter
        const isHovered = hoveredLetter === letter
        return (
          <span
            key={letter}
            role="option"
            aria-label={`Jump to artists starting with ${letter === '#' ? 'symbol' : letter}`}
            aria-selected={activeLetter === letter}
            onMouseEnter={() => setHoveredLetter(letter)}
            onMouseLeave={() => setHoveredLetter(null)}
            style={{
              fontSize: isActive ? 11 : 10,
              lineHeight: 1,
              color: (isActive || isHovered) ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontWeight: isActive ? 600 : 400,
              transition: 'color 0.1s, font-size 0.1s',
            }}
          >
            {letter}
          </span>
        )
      })}
    </div>
  )
}
