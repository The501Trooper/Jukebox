import { useRef, useState, useCallback } from 'react'

const LETTERS = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K',
  'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z']

interface AlphaScrubberProps {
  scrollContainerRef: React.RefObject<HTMLDivElement>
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
      if (!target) target = rows[0]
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

  function handleClick(e: React.MouseEvent) {
    const result = letterFromY(e.clientY)
    if (!result) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    scrollToLetter(result.letter)
    startFadeTimer()
  }

  function handleTouchStart(e: React.TouchEvent) {
    e.preventDefault()
    const touch = e.touches[0]
    const result = letterFromY(touch.clientY)
    if (!result) return
    setActiveLetter(result.letter)
    setBubbleTopPct(result.topPct)
    scrollToLetter(result.letter)
  }

  function handleTouchMove(e: React.TouchEvent) {
    e.preventDefault()
    const touch = e.touches[0]
    const result = letterFromY(touch.clientY)
    if (!result) return
    if (result.letter !== activeLetter) {
      setActiveLetter(result.letter)
      setBubbleTopPct(result.topPct)
      scrollToLetter(result.letter)
    }
  }

  function handleTouchEnd() {
    startFadeTimer()
  }

  return (
    <div
      ref={stripRef}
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
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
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
