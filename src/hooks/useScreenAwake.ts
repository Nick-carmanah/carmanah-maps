import { useEffect } from 'react'
import { holdScreen } from '../lib/keep-awake'

/**
 * Keeps the screen on while `active`: through the crew app's keep-awake
 * plugin where the app has one (src/lib/keep-awake.ts), else where the
 * browser allows it (Screen Wake Lock), as below. See "In the crew app" in
 * docs/offline-sharing.md.
 */
export function useScreenAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return
    return holdScreen(webScreenLock)
  }, [active])
}

/** The web's lock, asked again whenever the page comes back into view,
 * because the browser drops it when the page is hidden. Where it isn't
 * supported nothing happens. */
function webScreenLock(): () => void {
  let lock: { release(): Promise<void> } | null = null
  let ended = false
  const request = () => {
    if (document.visibilityState !== 'visible') return
    navigator.wakeLock?.request('screen').then(
      (l) => {
        if (ended) l.release().catch(() => {})
        else lock = l
      },
      () => {},
    )
  }
  request()
  document.addEventListener('visibilitychange', request)
  return () => {
    ended = true
    document.removeEventListener('visibilitychange', request)
    lock?.release().catch(() => {})
  }
}
