/**
 * Tiny SPA router — no external dependency.
 *
 * • `usePathname()` — React hook that returns the current pathname and
 *   re-renders when it changes (back button, navigate() calls).
 * • `navigate(to)` — pushes a new history entry and triggers a re-render.
 *
 * The nginx config already serves index.html for any unrecognised path
 * (try_files … /index.html), so direct URL entry and page refresh work.
 */
import { useState, useEffect } from 'react'

/** React hook: returns window.location.pathname and re-renders on change. */
export function usePathname(): string {
  const [path, setPath] = useState(() => window.location.pathname)

  useEffect(() => {
    const handler = () => setPath(window.location.pathname)
    window.addEventListener('popstate', handler)
    return () => window.removeEventListener('popstate', handler)
  }, [])

  return path
}

/** Push a new URL and trigger re-renders in any usePathname() subscriber. */
export function navigate(to: string): void {
  window.history.pushState(null, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
