import { useEffect } from 'react'
import { pause, resume, skip, setVolume as apiSetVolume } from '../api/client'
import { usePlayerStore } from '../store/playerStore'

export function useKeyboardShortcuts(focusSearch: (() => void) | null) {
  const status = usePlayerStore((s) => s.status)
  const volume = usePlayerStore((s) => s.volume)
  const setStatus = usePlayerStore((s) => s.setStatus)
  const setVolume = usePlayerStore((s) => s.setVolume)

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement).tagName
      const inInput =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        (e.target as HTMLElement).isContentEditable

      // / — focus search (only on control page)
      if (e.key === '/' && !inInput && focusSearch) {
        e.preventDefault()
        focusSearch()
        return
      }

      // Escape — blur focused input
      if (e.key === 'Escape' && inInput) {
        ;(e.target as HTMLElement).blur()
        return
      }

      if (inInput) return

      if (e.key === ' ') {
        e.preventDefault()
        if (status === 'paused') {
          resume().catch(() => {})
          setStatus('playing')
        } else {
          pause().catch(() => {})
          setStatus('paused')
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        skip().catch(() => {})
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault()
        const next = volume === 0 ? 100 : 0
        setVolume(next)
        apiSetVolume(next).catch(() => {})
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [status, volume, setStatus, setVolume, focusSearch])
}
