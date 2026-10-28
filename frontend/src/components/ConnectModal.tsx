import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { apiGetConnectInfo, type ConnectInfo } from '../api/admin'
import { Dialog } from './ui/Dialog'
import { navigate } from '../router'
import { adminHref } from './admin/adminHref'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

// The kiosk opens the app on localhost, which a phone can't reach — so an
// admin-set guest address wins, and the current host is only a fallback when
// it's a real LAN address. Always http://: the HTTPS cert is self-signed and
// would greet guests with a certificate warning.
function resolveGuestUrl(guestAddress: string): string | null {
  const host = guestAddress || (LOOPBACK_HOSTS.has(window.location.hostname) ? '' : window.location.host)
  return host ? `http://${host}` : null
}

export default function ConnectModal() {
  const { setConnectOpen } = useUiStore()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [info, setInfo] = useState<ConnectInfo | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    apiGetConnectInfo().then(setInfo).catch(() => setError(true))
  }, [])

  function openAppSettings() {
    setConnectOpen(false)
    navigate(adminHref('app'))
  }

  const url = info ? resolveGuestUrl(info.guest_address) : null
  const steps: { label: string; body: React.ReactNode }[] = []
  if (info?.wifi_network_name) {
    steps.push({
      label: 'Join the Wi-Fi',
      body: <div style={st.big} data-testid="connect-wifi">{info.wifi_network_name}</div>,
    })
  }
  if (url) {
    steps.push({
      label: 'Scan, or open',
      body: (
        <>
          <div style={st.url} data-testid="connect-url">{url}</div>
          <div style={st.qr} data-testid="connect-qr">
            <QRCodeSVG value={url} size={150} marginSize={0} title={`QR code for ${url}`} />
          </div>
        </>
      ),
    })
  }

  return (
    <Dialog title="Join from your phone" onClose={() => setConnectOpen(false)} maxWidth={440}>
      {error && <div style={st.dim}>Couldn't load connection info.</div>}
      {!info && !error && <div style={st.dim}>Loading…</div>}
      {info && (
        <>
          <div style={st.lead}>Add songs to the {info.jukebox_name} queue from your phone.</div>

          {steps.map((step, i) => (
            <div key={step.label} style={st.step}>
              <div style={st.stepLabel}>{i + 1} · {step.label}</div>
              {step.body}
            </div>
          ))}

          {url && <div style={st.note}>Guests can add songs right away. No account needed.</div>}

          {!url && (
            <div style={st.notice} role="status">
              {isAdmin ? (
                <>
                  The guest address hasn't been set up yet.{' '}
                  <button style={st.link} onClick={openAppSettings}>Set it in Admin → App</button>
                </>
              ) : (
                'Ask an admin to finish setting this up.'
              )}
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}

const st: Record<string, React.CSSProperties> = {
  dim: { fontSize: 13, color: 'var(--color-neutral-700)', textAlign: 'center', padding: '24px 0' },
  lead: { fontSize: 14, color: 'var(--color-neutral-700)' },
  step: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--color-divider)' },
  stepLabel: {
    font: '600 12px var(--font-heading)',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: 'var(--color-accent-700)',
  },
  big: { font: '600 26px var(--font-heading)', marginTop: 4, overflowWrap: 'anywhere' },
  url: { font: '600 22px var(--font-heading)', marginTop: 4, wordBreak: 'break-all' },
  // QR stays black-on-white in dark mode so phone cameras can read it
  qr: { display: 'inline-block', background: '#fff', padding: 10, border: '1px solid var(--color-divider)', borderRadius: 'var(--radius-sm)', marginTop: 10, lineHeight: 0 },
  note: { marginTop: 16, fontSize: 13, color: 'var(--color-neutral-700)' },
  notice: {
    marginTop: 18, padding: '12px 14px', borderRadius: 'var(--radius-md)',
    background: 'var(--color-accent-100)', color: 'var(--color-accent-800)', fontSize: 14,
  },
  link: {
    background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
    color: 'inherit', textDecoration: 'underline', font: 'inherit',
  },
}
