import { useEffect, useState } from 'react'

/** True while the CSS media query matches; re-renders on change. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)

  useEffect(() => {
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])

  return matches
}

/** The app's single responsive breakpoint (matches App.css) */
export const useIsNarrow = () => useMediaQuery('(max-width: 767px)')
