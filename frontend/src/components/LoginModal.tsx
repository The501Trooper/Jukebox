import { useEffect, useRef, useState } from 'react'
import { IconX } from '@tabler/icons-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'

type Mode = 'login' | 'register'

export default function LoginModal() {
  const { setLoginOpen } = useUiStore()
  const { login, register } = useAuthStore()

  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [firstName, setFirstName] = useState('')
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const usernameRef = useRef<HTMLInputElement>(null)

  // Reset form when mode changes
  useEffect(() => {
    setError('')
    setPin('')
    setConfirmPin('')
    setFirstName('')
    usernameRef.current?.focus()
  }, [mode])

  useEffect(() => {
    usernameRef.current?.focus()
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setLoginOpen(false)
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [setLoginOpen])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!username.trim() || pin.length < 4) return
    if (mode === 'register') {
      if (!firstName.trim()) { setError('First name is required'); return }
      if (pin !== confirmPin) { setError('PINs do not match'); return }
    }
    setError('')
    setLoading(true)
    try {
      if (mode === 'login') {
        await login(username.trim(), pin)
      } else {
        await register(username.trim(), firstName.trim(), pin, confirmPin)
      }
      setLoginOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : mode === 'login' ? 'Login failed' : 'Registration failed')
    } finally {
      setLoading(false)
    }
  }

  const isRegister = mode === 'register'
  const canSubmit = !loading && username.trim() && pin.length >= 4 && (!isRegister || (confirmPin.length >= 4 && firstName.trim().length > 0))

  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setLoginOpen(false) }}
    >
      <div style={styles.card} role="dialog" aria-modal="true" aria-label={isRegister ? 'Create account' : 'Sign in'}>
        <div style={styles.header}>
          <span style={styles.title}>{isRegister ? 'Create account' : 'Sign in'}</span>
          <button style={styles.close} aria-label="Close" onClick={() => setLoginOpen(false)}>
            <IconX size={18} />
          </button>
        </div>

        <form style={styles.body} onSubmit={handleSubmit}>
          <div style={styles.field}>
            <label style={styles.label} htmlFor="login-username">Username</label>
            <input
              id="login-username"
              ref={usernameRef}
              style={styles.input}
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={loading}
            />
          </div>

          {isRegister && (
            <div style={styles.field}>
              <label style={styles.label} htmlFor="login-firstname">First name</label>
              <input
                id="login-firstname"
                style={styles.input}
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                disabled={loading}
              />
            </div>
          )}

          <div style={styles.field}>
            <label style={styles.label} htmlFor="login-pin">PIN</label>
            <input
              id="login-pin"
              style={styles.input}
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              disabled={loading}
            />
          </div>

          {isRegister && (
            <div style={styles.field}>
              <label style={styles.label} htmlFor="login-confirm-pin">Confirm PIN</label>
              <input
                id="login-confirm-pin"
                style={styles.input}
                type="password"
                inputMode="numeric"
                maxLength={6}
                autoComplete="new-password"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                disabled={loading}
              />
            </div>
          )}

          {error && <div style={styles.error}>{error}</div>}

          <button
            type="submit"
            style={{ ...styles.submitBtn, opacity: canSubmit ? 1 : 0.5 }}
            disabled={!canSubmit}
          >
            {loading ? (isRegister ? 'Creating…' : 'Signing in…') : (isRegister ? 'Create account' : 'Sign in')}
          </button>

          <div style={styles.switchRow}>
            {isRegister ? (
              <>Already have an account?{' '}
                <button type="button" style={styles.switchBtn} onClick={() => setMode('login')}>Sign in</button>
              </>
            ) : (
              <>Don't have an account?{' '}
                <button type="button" style={styles.switchBtn} onClick={() => setMode('register')}>Create one</button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.4)',
    zIndex: 100,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-lg)',
    width: '100%',
    maxWidth: 360,
    margin: 16,
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 16px',
    borderBottom: '0.5px solid var(--border-tertiary)',
  },
  title: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' },
  close: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    display: 'flex',
    alignItems: 'center',
    padding: 4,
    borderRadius: 6,
  },
  body: {
    padding: 20,
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  field: { display: 'flex', flexDirection: 'column', gap: 6 },
  label: { fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' },
  input: {
    padding: '8px 10px',
    borderRadius: 6,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    fontSize: 14,
    fontFamily: 'inherit',
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
  },
  error: {
    fontSize: 12,
    color: 'var(--text-danger)',
    padding: '6px 10px',
    background: 'rgba(163,45,45,0.08)',
    borderRadius: 6,
  },
  submitBtn: {
    padding: '9px 16px',
    borderRadius: 6,
    border: 'none',
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'opacity 0.15s',
  },
  switchRow: {
    fontSize: 12,
    color: 'var(--text-secondary)',
    textAlign: 'center',
  },
  switchBtn: {
    background: 'none',
    border: 'none',
    color: 'var(--text-info)',
    fontSize: 12,
    cursor: 'pointer',
    fontFamily: 'inherit',
    padding: 0,
    textDecoration: 'underline',
  },
}
