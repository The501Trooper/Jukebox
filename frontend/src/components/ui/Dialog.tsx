import { useEffect, useRef } from 'react'
import { XIcon } from 'lucide-react'
import { IconButton } from './Button'

interface DialogProps {
  title: React.ReactNode
  /** Accessible name when `title` isn't plain text */
  ariaLabel?: string
  onClose: () => void
  children: React.ReactNode
  /** Optional button row pinned under the body */
  footer?: React.ReactNode
  maxWidth?: number
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Modal shell: framed card, text-colour backdrop at 45%, Close (×).
 * Esc and backdrop click close it; Tab cycles inside; focus returns to the
 * previously focused element on close.
 */
export function Dialog({ title, ariaLabel, onClose, children, footer, maxWidth = 440 }: DialogProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  // Keep the latest onClose without re-running the mount effect
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    const card = cardRef.current
    const first = card?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()

    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab' || !card) return
      const items = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (items.length === 0) return
      const head = items[0]
      const tail = items[items.length - 1]
      if (e.shiftKey && document.activeElement === head) { e.preventDefault(); tail.focus() }
      else if (!e.shiftKey && document.activeElement === tail) { e.preventDefault(); head.focus() }
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('keydown', handleKey)
      previouslyFocused?.focus?.()
    }
  }, [])

  return (
    <div style={st.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div
        ref={cardRef}
        style={{ ...st.card, maxWidth }}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
      >
        <div style={st.header}>
          <h2 style={st.title}>{title}</h2>
          <IconButton variant="ghost" aria-label="Close" onClick={onClose} style={{ color: 'var(--color-neutral-700)' }}>
            <XIcon size={18} aria-hidden="true" />
          </IconButton>
        </div>
        <div style={st.body}>{children}</div>
        {footer && <div style={st.footer}>{footer}</div>}
      </div>
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 100,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    background: 'color-mix(in srgb, var(--color-text) 45%, transparent)',
  },
  card: {
    width: '100%',
    maxHeight: '90vh',
    display: 'flex',
    flexDirection: 'column',
    background: 'var(--color-bg)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-lg)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '12px 12px 12px 20px',
    borderBottom: '1px solid var(--color-divider)',
    flexShrink: 0,
  },
  title: { margin: 0, fontSize: 22, lineHeight: 1.15, letterSpacing: '0.01em' },
  body: { padding: 20, overflowY: 'auto', flex: 1 },
  footer: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
    padding: '12px 20px',
    borderTop: '1px solid var(--color-divider)',
    flexShrink: 0,
  },
}
