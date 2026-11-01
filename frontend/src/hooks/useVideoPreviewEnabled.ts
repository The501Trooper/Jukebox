import { useAuthStore } from '../store/authStore'
import { useConfigStore } from '../store/configStore'
import { useUiStore } from '../store/uiStore'

/** Whether this device shows video in the Now Playing card: the admin decides for the kiosk */
export function useVideoPreviewEnabled(): boolean {
  const isKiosk = useAuthStore((s) => s.user?.username === 'kiosk')
  const kioskSetting = useConfigStore((s) => s.kioskVideoPreview)
  const ownSetting = useUiStore((s) => s.videoPreview)
  return isKiosk ? kioskSetting : ownSetting
}
