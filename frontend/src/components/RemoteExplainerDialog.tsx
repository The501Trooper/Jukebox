import { SmartphoneIcon, ArrowRightIcon, TvIcon } from 'lucide-react'
import { useUiStore } from '../store/uiStore'
import { usePlayerName } from '../store/configStore'
import { navigate } from '../router'
import { Dialog } from './ui/Dialog'
import { Button } from './ui/Button'

/** "Why is this device silent?" — opened from the header's remote cue. */
export default function RemoteExplainerDialog() {
  const setExplainOpen = useUiStore((s) => s.setExplainOpen)
  const playerName = usePlayerName()
  const close = () => setExplainOpen(false)

  return (
    <Dialog
      title="Why is this device silent?"
      onClose={close}
      footer={
        <>
          <Button onClick={() => { close(); navigate('/player') }}>Use this device as the Player</Button>
          <Button variant="primary" onClick={close}>Got it</Button>
        </>
      }
    >
      <div style={st.diagram} aria-hidden="true">
        <SmartphoneIcon size={36} />
        <ArrowRightIcon size={22} style={{ color: 'var(--color-neutral-500)' }} />
        <TvIcon size={44} />
      </div>
      <p style={st.p}>
        This device is a remote. Everyone shares one stream, and it plays on the <b>{playerName}</b>.
      </p>
      <p style={{ ...st.p, color: 'var(--color-neutral-700)' }}>
        What you see here runs about 2 seconds ahead of the speakers, so a skip takes a moment to reach the room.
      </p>
    </Dialog>
  )
}

const st: Record<string, React.CSSProperties> = {
  diagram: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    padding: '8px 0 18px',
    color: 'var(--color-accent-700)',
  },
  p: { margin: '0 0 10px', fontSize: 14, lineHeight: 1.5 },
}
