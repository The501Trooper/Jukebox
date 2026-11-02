interface KickerProps {
  children: React.ReactNode
  /** Accent-700 (default) or muted neutral, for group labels */
  tone?: 'accent' | 'muted'
  size?: number
  style?: React.CSSProperties
  id?: string
}

/** Uppercase condensed label, e.g. "NOW PLAYING · ADDED BY SAM". */
export function Kicker({ children, tone = 'accent', size = 13, style, id }: KickerProps) {
  return (
    <div
      id={id}
      style={{
        fontFamily: 'var(--font-heading)',
        fontWeight: 600,
        fontSize: size,
        letterSpacing: '0.14em',
        textTransform: 'uppercase',
        lineHeight: 1.3,
        color: tone === 'accent' ? 'var(--color-accent-700)' : 'var(--color-neutral-600)',
        ...style,
      }}
    >
      {children}
    </div>
  )
}
