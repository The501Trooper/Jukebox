import { useState } from 'react'
import { IconDisc, IconVideo } from '@tabler/icons-react'

interface CoverArtProps {
  url: string | null | undefined
  size: number
  type?: 'audio' | 'video' | null
  radius?: number | string
  style?: React.CSSProperties
}

/**
 * Renders a cover art image with a type-appropriate icon fallback.
 * Falls back to the icon whenever url is null/undefined or the image fails to load (e.g. 404).
 */
export default function CoverArt({ url, size, type, radius = 4, style }: CoverArtProps) {
  const [failed, setFailed] = useState(false)

  const containerStyle: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: radius,
    background: 'var(--bg-secondary)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    overflow: 'hidden',
    color: 'var(--text-tertiary)',
    ...style,
  }

  if (!url || failed) {
    const iconSize = Math.round(size * 0.45)
    return (
      <div style={containerStyle} aria-hidden="true">
        {type === 'video'
          ? <IconVideo size={iconSize} />
          : <IconDisc size={iconSize} />
        }
      </div>
    )
  }

  return (
    <div style={containerStyle} aria-hidden="true">
      <img
        src={url}
        width={size}
        height={size}
        style={{ objectFit: 'cover', display: 'block', width: '100%', height: '100%' }}
        onError={() => setFailed(true)}
        alt=""
      />
    </div>
  )
}
