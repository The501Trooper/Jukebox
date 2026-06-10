import { useEffect } from 'react'
import { useUiStore } from '../store/uiStore'

const TOAST_DURATION_MS = 2500

export default function Toast() {
  const toast = useUiStore((s) => s.toast)
  const hideToast = useUiStore((s) => s.hideToast)

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => hideToast(), TOAST_DURATION_MS)
    return () => clearTimeout(timer)
  }, [toast, hideToast])

  if (!toast) return null

  const isError = toast.type === 'error'

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)',
        transform: 'translateX(-50%)',
        zIndex: 200,
        padding: '10px 18px',
        borderRadius: 'var(--radius-md)',
        border: '0.5px solid var(--border-tertiary)',
        background: isError ? 'rgba(163,45,45,0.1)' : 'var(--bg-info)',
        color: isError ? 'var(--text-danger)' : 'var(--text-info)',
        fontSize: 13,
        fontWeight: 500,
        boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
        maxWidth: 'calc(100vw - 32px)',
        textAlign: 'center',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        animation: 'toast-in 0.2s ease-out',
        pointerEvents: 'none',
      }}
    >
      {toast.message}
    </div>
  )
}
