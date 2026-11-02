import { useEffect, useState } from 'react'
import { DiscIcon, ClapperboardIcon } from 'lucide-react'

interface CoverArtProps {
  url: string | null | undefined
  size: number | string
  type?: 'audio' | 'video' | null
  radius?: number | string
  style?: React.CSSProperties
}

/**
 * Renders a cover art image with a type-appropriate icon fallback.
 * Falls back to the icon whenever url is null/undefined or the image fails to load (e.g. 404).
 * size may be a number (px) or a CSS string (e.g. 'min(45vw, 45vh)').
 */
export default function CoverArt({ url, size, type, radius = 4, style }: CoverArtProps) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [url])

  const containerStyle: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: radius,
    background: 'var(--color-surface)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    overflow: 'hidden',
    color: 'var(--color-neutral-600)',
    ...style,
  }

  if (!url || failed) {
    const iconSize = typeof size === 'number' ? Math.round(size * 0.45) : 80
    return (
      <div style={containerStyle} aria-hidden="true">
        {type === 'video'
          ? <ClapperboardIcon size={iconSize} />
          : <DiscIcon size={iconSize} />
        }
      </div>
    )
  }

  return (
    <div style={containerStyle} aria-hidden="true">
      <img
        src={url}
        style={{ objectFit: 'cover', display: 'block', width: '100%', height: '100%' }}
        onError={() => setFailed(true)}
        alt=""
      />
    </div>
  )
}
