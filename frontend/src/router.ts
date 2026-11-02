/**
 * Tiny SPA router — no external dependency.
 *
 * • `usePathname()` — React hook that returns the current pathname and
 *   re-renders when it changes (back button, navigate() calls).
 * • `navigate(to)` — pushes a new history entry and triggers a re-render.
 *
 * • `setLeaveGuard(fn)` — lets a page veto leaving it (e.g. unsaved settings).
 *
 * The nginx config already serves index.html for any unrecognised path
 * (try_files … /index.html), so direct URL entry and page refresh work.
 */
import { useState, useEffect } from 'react'

/** Returns false to block navigating to `to` (the page then asks the user) */
type LeaveGuard = (to: string) => boolean
let leaveGuard: LeaveGuard | null = null

function currentUrl(): string {
  return window.location.pathname + window.location.search
}

/** Install (or clear, with null) the guard. Only one page guards at a time. */
export function setLeaveGuard(guard: LeaveGuard | null): void {
  leaveGuard = guard
}

// Registered at import, before any component's popstate listener, so a
// blocked Back/Forward can be undone before anything re-renders.
let guardedUrl = currentUrl()
window.addEventListener('popstate', (e) => {
  if (leaveGuard && !leaveGuard(currentUrl())) {
    e.stopImmediatePropagation()
    window.history.pushState(null, '', guardedUrl)
    return
  }
  guardedUrl = currentUrl()
})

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
  if (leaveGuard && !leaveGuard(to)) return
  window.history.pushState(null, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

/** Swap the current URL without a history entry or re-render (keeps the leave guard's record in step) */
export function replaceUrl(to: string): void {
  window.history.replaceState(null, '', to)
  guardedUrl = currentUrl()
}
