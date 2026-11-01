import { useEffect, useRef } from 'react'
import { videoElRef } from '../store/playerStore'

/** Redraws per second; plenty for a thumbnail and light on weak machines */
const FPS = 15
/** Give up (show the cover) if this share of frames is dropped in a check window */
const DROP_LIMIT = 0.3
const CHECK_MS = 5000

/**
 * Muted video in the Now Playing card. Mirrors frames from StreamPlayer's
 * hidden <video> (the stream every page already plays) into a canvas,
 * cropped to fill the card's square slot. Nothing is downloaded or decoded
 * twice and StreamPlayer is untouched.
 * Calls onUnavailable when the device can't keep up, so the card falls
 * back to the cover.
 */
export default function VideoPreview({ size, radius, style, onUnavailable }: {
  size: number
  radius?: string
  style?: React.CSSProperties
  onUnavailable: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const onUnavailableRef = useRef(onUnavailable)
  useEffect(() => { onUnavailableRef.current = onUnavailable })

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    let frame = 0
    let lastDraw = 0
    let lastCheck = performance.now()
    let lastQuality: { total: number; dropped: number } | null = null

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw) // rAF pauses on its own while the tab is hidden
      if (now - lastDraw < 1000 / FPS) return
      lastDraw = now

      const video = videoElRef.current
      if (!video || !video.videoWidth) return
      // Fill the square slot (like object-fit: cover): crop the sides of 16:9, centred
      const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
      const w = video.videoWidth * scale
      const h = video.videoHeight * scale
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)

      if (now - lastCheck >= CHECK_MS && video.getVideoPlaybackQuality) {
        lastCheck = now
        const q = video.getVideoPlaybackQuality()
        const cur = { total: q.totalVideoFrames, dropped: q.droppedVideoFrames }
        if (lastQuality) {
          const total = cur.total - lastQuality.total
          const dropped = cur.dropped - lastQuality.dropped
          if (total > 30 && dropped / total > DROP_LIMIT) onUnavailableRef.current()
        }
        lastQuality = cur
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [])

  const px = Math.round(size * (window.devicePixelRatio || 1))
  return (
    <canvas
      ref={canvasRef}
      width={px}
      height={px}
      role="img"
      aria-label="Now playing video"
      data-testid="now-playing-video"
      style={{ width: size, height: size, borderRadius: radius, background: '#000', flexShrink: 0, ...style }}
    />
  )
}
