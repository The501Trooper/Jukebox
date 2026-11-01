interface SegmentedControlProps<T extends string> {
  options: { value: T; label: React.ReactNode }[]
  value: T
  onChange: (value: T) => void
  'aria-label': string
  /** Stretch to the container, options sharing the width equally */
  fill?: boolean
}

/** Single-choice toggle group (e.g. Video | Audio). Buttons use aria-pressed. */
export function SegmentedControl<T extends string>({ options, value, onChange, fill, ...rest }: SegmentedControlProps<T>) {
  return (
    <div className={fill ? 'seg seg-fill' : 'seg'} role="group" aria-label={rest['aria-label']}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className="seg-opt"
          aria-pressed={opt.value === value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
