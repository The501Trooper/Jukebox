import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { apiGetConnectInfo, type ConnectInfo } from '../api/admin'
import { Dialog } from './ui/Dialog'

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
  const { setConnectOpen, setSettingsOpen, setSettingsTab } = useUiStore()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [info, setInfo] = useState<ConnectInfo | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    apiGetConnectInfo().then(setInfo).catch(() => setError(true))
  }, [])

  function openAppSettings() {
    setConnectOpen(false)
    setSettingsOpen(true)
    setSettingsTab('app')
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
      label: 'Scan with your camera',
      body: (
        <div style={st.qr} data-testid="connect-qr">
          <QRCodeSVG value={url} size={180} marginSize={0} title={`QR code for ${url}`} />
        </div>
      ),
    })
    steps.push({
      label: 'Or type this address',
      body: <div style={st.url} data-testid="connect-url">{url}</div>,
    })
  }

  return (
    <Dialog title="Join from your phone" onClose={() => setConnectOpen(false)} maxWidth={420}>
      {error && <div style={st.dim}>Couldn't load connection info.</div>}
      {!info && !error && <div style={st.dim}>Loading…</div>}
      {info && (
        <>
          <div style={st.heading}>Play your own music</div>
          <div style={st.subheading}>Add songs to the {info.jukebox_name} queue from your phone</div>

          {steps.map((step, i) => (
            <div key={step.label} style={st.step}>
              <div style={st.num} aria-hidden="true">{i + 1}</div>
              <div style={st.stepContent}>
                <div style={st.stepLabel}>{step.label}</div>
                {step.body}
              </div>
            </div>
          ))}

          {!url && (
            <div style={st.notice} role="status">
              {isAdmin ? (
                <>
                  The guest address hasn't been set up yet.{' '}
                  <button style={st.link} onClick={openAppSettings}>Set it in Settings → App</button>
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
  dim: { fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center', padding: '24px 0' },
  heading: { fontSize: 22, fontWeight: 600, color: 'var(--text-primary)', textAlign: 'center' },
  subheading: { fontSize: 14, color: 'var(--text-secondary)', textAlign: 'center', marginTop: 4, marginBottom: 8 },
  step: { display: 'flex', gap: 14, alignItems: 'flex-start', marginTop: 18 },
  num: {
    flexShrink: 0, width: 30, height: 30, borderRadius: '50%',
    background: 'var(--text-info)', color: 'var(--bg-primary)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 15, fontWeight: 600,
  },
  stepContent: { flex: 1, minWidth: 0, paddingTop: 4 },
  stepLabel: { fontSize: 15, color: 'var(--text-primary)' },
  big: { fontSize: 22, fontWeight: 600, color: 'var(--text-primary)', marginTop: 4, wordBreak: 'break-word' },
  // QR stays black-on-white in dark mode so phone cameras can read it
  qr: { display: 'inline-block', background: '#fff', padding: 12, borderRadius: 'var(--radius-md)', marginTop: 8, lineHeight: 0 },
  url: { fontSize: 18, fontWeight: 600, color: 'var(--text-primary)', marginTop: 4, wordBreak: 'break-all' },
  notice: {
    marginTop: 18, padding: '12px 14px', borderRadius: 'var(--radius-md)',
    background: 'var(--bg-info)', color: 'var(--text-info)', fontSize: 14,
  },
  link: {
    background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
    color: 'inherit', textDecoration: 'underline', font: 'inherit',
  },
}
