import { useEffect, useRef, useState } from 'react'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  /** 'md' = 36px, 'lg' = 44px (touch / primary actions) */
  size?: 'md' | 'lg'
}

function classes(variant: Variant, size: 'md' | 'lg', extra?: string) {
  return ['btn', `btn-${variant}`, size === 'lg' && 'btn-lg', extra].filter(Boolean).join(' ')
}

export function Button({ variant = 'secondary', size = 'md', className, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={classes(variant, size, className)} {...rest} />
}

interface IconButtonProps extends ButtonProps {
  /** Required: icon-only buttons have no visible text */
  'aria-label': string
}

export function IconButton({ variant = 'secondary', size = 'md', className, type = 'button', ...rest }: IconButtonProps) {
  return <button type={type} className={classes(variant, size, `btn-icon ${className ?? ''}`.trim())} {...rest} />
}

interface TwoTapButtonProps extends Omit<ButtonProps, 'onClick'> {
  /** Label shown after the first tap, e.g. "Clear all?" */
  confirmLabel: React.ReactNode
  /** aria-label while armed (when the button also has an aria-label) */
  confirmAriaLabel?: string
  onConfirm: () => void
}

const CONFIRM_TIMEOUT_MS = 4000

/**
 * Destructive action that needs two taps: the first swaps the label to
 * `confirmLabel`, the second runs `onConfirm`. Blur or a 4 s timeout cancels.
 */
export function TwoTapButton({ confirmLabel, confirmAriaLabel, onConfirm, children, onBlur, variant = 'secondary', ...rest }: TwoTapButtonProps) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  function handleClick() {
    clearTimeout(timer.current)
    if (armed) {
      setArmed(false)
      onConfirm()
      return
    }
    setArmed(true)
    timer.current = setTimeout(() => setArmed(false), CONFIRM_TIMEOUT_MS)
  }

  return (
    <Button
      {...rest}
      variant={armed ? 'danger' : variant}
      aria-label={armed && confirmAriaLabel ? confirmAriaLabel : rest['aria-label']}
      onClick={handleClick}
      onBlur={(e) => { clearTimeout(timer.current); setArmed(false); onBlur?.(e) }}
    >
      {armed ? confirmLabel : children}
    </Button>
  )
}
