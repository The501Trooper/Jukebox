import { useEffect, useState } from 'react'
import { useUiStore } from '../store/uiStore'

const DEFAULT_IDLE_SECONDS = 60
// Test hook: Playwright sets this to a couple of seconds instead of waiting a minute
const IDLE_OVERRIDE_KEY = 'jukebox_kiosk_idle_seconds'

function idleSeconds(): number {
  try {
    const n = Number(localStorage.getItem(IDLE_OVERRIDE_KEY))
    if (n > 0) return n
  } catch { /* ignore */ }
  return DEFAULT_IDLE_SECONDS
}

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel'] as const

/**
 * Kiosk only: after a minute with no pointerdown, keydown or wheel, reset the
 * UI (menus, dialogs, search, filters, Queue tab) and cover it with the
 * fallback artwork. Any tap or key wakes it, without reaching the UI below.
 * `zoom` is the page's CSS zoom, which also scales vh/vw; the art divides it back out.
 */
export default function KioskIdle({ zoom = 1 }: { zoom?: number }) {
  const [idle, setIdle] = useState(false)
  const resetForIdle = useUiStore((s) => s.resetForIdle)

  useEffect(() => {
    if (idle) return
    const ms = idleSeconds() * 1000
    let timer = setTimeout(goIdle, ms)
    function goIdle() {
      resetForIdle()
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      setIdle(true)
    }
    function bump() {
      clearTimeout(timer)
      timer = setTimeout(goIdle, ms)
    }
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, bump, { capture: true, passive: true }))
    return () => {
      clearTimeout(timer)
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, bump, { capture: true }))
    }
  }, [idle, resetForIdle])

  // A key also wakes it, and is swallowed so it can't trigger a shortcut
  useEffect(() => {
    if (!idle) return
    function wake(e: KeyboardEvent) {
      e.preventDefault()
      e.stopPropagation()
      setIdle(false)
    }
    window.addEventListener('keydown', wake, { capture: true })
    return () => window.removeEventListener('keydown', wake, { capture: true })
  }, [idle])

  if (!idle) return null

  return (
    <div
      style={st.layer}
      data-testid="kiosk-idle"
      aria-label="Tap to wake the jukebox"
      role="button"
      // Wake on click (after pointerup on this layer), so the tap can't land on the UI beneath
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation()
        setIdle(false)
      }}
    >
      <img
        src="/api/config/default-cover"
        alt=""
        draggable={false}
        style={{ ...st.art, width: `calc(55vh / ${zoom})`, height: `calc(55vh / ${zoom})`, maxWidth: `calc(90vw / ${zoom})`, maxHeight: `calc(90vw / ${zoom})` }}
      />
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  layer: {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#0a0a0a',
    cursor: 'pointer',
    touchAction: 'none',
  },
  art: {
    objectFit: 'cover',
    border: '1px solid rgba(255, 255, 255, 0.2)',
    userSelect: 'none',
  },
}
