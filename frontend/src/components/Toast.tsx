import { useEffect } from 'react'
import { CheckIcon, CircleAlertIcon } from 'lucide-react'
import { useUiStore } from '../store/uiStore'

const TOAST_DURATION_MS = 2500
// Long enough to reach for Undo
const ACTION_TOAST_DURATION_MS = 6000

export default function Toast() {
  const toast = useUiStore((s) => s.toast)
  const hideToast = useUiStore((s) => s.hideToast)

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => hideToast(), toast.action ? ACTION_TOAST_DURATION_MS : TOAST_DURATION_MS)
    return () => clearTimeout(timer)
  }, [toast, hideToast])

  if (!toast) return null

  const isError = toast.type === 'error'
  const Icon = isError ? CircleAlertIcon : CheckIcon

  return (
    <div
      role="status"
      aria-live="polite"
      className="app-toast"
      style={{
        position: 'fixed',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 200,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 14px',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--color-text)',
        color: 'var(--color-bg)',
        boxShadow: 'var(--shadow-md)',
        fontSize: 13.5,
        maxWidth: 'calc(100vw - 24px)',
        animation: 'toast-in 0.2s ease-out',
        pointerEvents: toast.action ? 'auto' : 'none',
      }}
    >
      <Icon size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{toast.message}</span>
      {toast.action && (
        <button
          onClick={() => { toast.action!.onClick(); hideToast() }}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'var(--color-accent-300)',
            font: '600 13.5px var(--font-body)',
            cursor: 'pointer',
            padding: 4,
            flexShrink: 0,
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  )
}
