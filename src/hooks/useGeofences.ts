import { useEffect, useRef } from 'react'
import { insideFence } from '../lib/fences'
import { locationPermission } from '../lib/location-help'
import { positionWatching, subscribeFix } from '../lib/position'
import type { UserFeature } from '../lib/features'

/** What is said when geofence alerts can't work: the GPS's own words after it. */
export const fencesNotWorking = (gps: string) => `Geofence alerts are not working. GPS: ${gps}`

/** Said as fences armed in an earlier visit are about to ask for location as the page opens. */
export const FENCE_ASK_NOTE = 'Geofence alerts are on: they need your location.'

let notificationsAsked = false

/**
 * Ask whether geofence alerts may show as notifications, only while that is
 * undecided. `fromTap`: the tap that arms fences, which always asks then, so
 * the phone's prompt comes from a tap. The hook's own call asks once a visit,
 * and not after a tap has. An old Safari's callback-style answer, or a throw,
 * is not an error here.
 */
export function askFenceNotifications(fromTap = false): void {
  if ((notificationsAsked && !fromTap) || typeof Notification === 'undefined' || Notification.permission !== 'default') return
  notificationsAsked = true
  try {
    void Promise.resolve(Notification.requestPermission()).catch(() => {})
  } catch {
    // Nothing to ask with: alerts still show in the page.
  }
}

/**
 * Watches GPS while any fence is armed and alerts on boundary crossings.
 * Alerts use toast + vibration + system notification (when permitted).
 *
 * Fences armed in an earlier visit carry on as the page opens, so they ask
 * for location with no tap: the person armed them, and they are a safety
 * alert. When they are what asks (nothing else is listening to the GPS yet)
 * and the phone may put up its prompt (the permission isn't known to be
 * granted or refused), `onNote` says why just before.
 */
export function useGeofences(
  features: UserFeature[],
  onAlert: (message: string) => void,
  onNote?: (message: string) => void,
) {
  const featuresRef = useRef(features)
  featuresRef.current = features
  const onNoteRef = useRef(onNote)
  onNoteRef.current = onNote
  const insideRef = useRef<Map<string, boolean>>(new Map())
  const anyArmed = features.some((f) => f.geofence?.enabled)
  // The first marks the hook is handed are the stored ones, as the page loaded them.
  const armedAtOpen = useRef<boolean | null>(null)
  if (armedAtOpen.current === null && features.length) armedAtOpen.current = anyArmed

  // Ask for notification permission once, when the first fence is armed.
  useEffect(() => {
    if (anyArmed) askFenceNotifications()
  }, [anyArmed])

  useEffect(() => {
    if (!anyArmed) {
      insideRef.current.clear()
      return
    }
    // Only the fences' first listen as the page opens says why; arming one later is a tap.
    const atOpen = armedAtOpen.current === true
    armedAtOpen.current = false
    let live = true
    let stop: (() => void) | undefined
    const listen = () => {
      stop = subscribeFix(({ lng, lat }) => {
        const position = [lng, lat]
        for (const feature of featuresRef.current) {
          if (!feature.geofence?.enabled) continue
          const inside = insideFence(position, feature)
          const wasInside = insideRef.current.get(feature.id)
          insideRef.current.set(feature.id, inside)
          if (wasInside === undefined || inside === wasInside) continue

          const message = inside
            ? `Entered ${feature.name}`
            : `LEFT ${feature.name}`
          onAlert(message)
          navigator.vibrate?.([200, 100, 200])
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('Carmanah Maps geofence', { body: message })
          }
        }
      }, (message) => onAlert(fencesNotWorking(message)))
    }
    if (atOpen && !positionWatching()) {
      void locationPermission().then((state) => {
        if (!live) return
        // Asked again now: a tap may have started the GPS (and its prompt) while the answer was awaited.
        if ((state === 'prompt' || state === 'unknown') && !positionWatching()) onNoteRef.current?.(FENCE_ASK_NOTE)
        listen()
      })
    } else listen()
    return () => {
      live = false
      stop?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyArmed])
}
