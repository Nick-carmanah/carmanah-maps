import { useEffect } from 'react'

/**
 * Keeps the screen on while `active`, where the browser allows it (Screen
 * Wake Lock). Asked again whenever the page comes back into view, because
 * the browser drops the lock when the page is hidden. Where it isn't
 * supported nothing happens: see "In the crew app" in docs/offline-sharing.md.
 */
export function useScreenAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return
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
  }, [active])
}
