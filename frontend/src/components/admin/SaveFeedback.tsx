import { CheckIcon } from 'lucide-react'

const OK = new Set(['Saved', 'Removed'])

/** Inline result of a save: a check + "Saved" in accent-700, or the error text in red. Renders nothing when empty. */
export default function SaveFeedback({ text }: { text: string }) {
  if (!text) return null
  const ok = OK.has(text)
  return (
    <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 600, color: ok ? 'var(--color-accent-700)' : 'var(--color-danger)' }}>
      {ok && <CheckIcon size={14} aria-hidden="true" />}
      {text}
    </span>
  )
}
