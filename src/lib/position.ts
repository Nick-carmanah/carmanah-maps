import { gpsErrorMessage } from './location-help'

/** One GPS fix as the browser (or the crew app's WebView) reports it. */
export interface GpsFix {
  lng: number
  lat: number
  /** Horizontal accuracy, metres (W3C: 95% confidence); null if unknown. */
  accuracy: number | null
  /** Metres, as the device reports it; null if unknown. */
  altitude: number | null
  altitudeAccuracy: number | null
  /** Ground speed, m/s; null if unknown. */
  speed: number | null
  /** Direction of travel, degrees true; null when unknown or standing still. */
  heading: number | null
  /** When the fix was taken, ms since 1970. */
  time: number
}

type FixListener = (fix: GpsFix) => void
type ErrorListener = (message: string) => void

/**
 * Shared GPS watcher: starts watchPosition when the first consumer subscribes,
 * stops when the last unsubscribes, so navigation, geofences, track recording,
 * GPS averaging and the GPS info panel share one watch.
 *
 * In dev, window.__posFeed(lng, lat, extra?) injects a synthetic fix to every
 * subscriber (desktop testing has no GPS); `extra` sets accuracy, altitude,
 * speed, heading or time (accuracy defaults to 5 m).
 */
const subscribers = new Set<{ fix: FixListener; error?: ErrorListener }>()
let watchId: number | null = null
let lastError: string | null = null
/** Location was refused (not just no signal). */
let denied = false
let latest: GpsFix | null = null

const finite = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

export function fixFromPosition(pos: GeolocationPosition): GpsFix {
  const c = pos.coords
  return {
    lng: c.longitude,
    lat: c.latitude,
    accuracy: finite(c.accuracy),
    altitude: finite(c.altitude),
    altitudeAccuracy: finite(c.altitudeAccuracy),
    speed: finite(c.speed),
    heading: finite(c.heading),
    time: finite(pos.timestamp) ?? Date.now(),
  }
}

function emitFix(fix: GpsFix) {
  latest = fix
  lastError = null
  for (const s of [...subscribers]) s.fix(fix)
}

function emitError(message: string) {
  lastError = message
  for (const s of [...subscribers]) s.error?.(message)
}

function startWatch() {
  // What the last watch was told says nothing about this one.
  denied = false
  lastError = null
  if (!navigator.geolocation) {
    lastError = 'GPS not available on this device'
    return
  }
  watchId = navigator.geolocation.watchPosition(
    (pos) => emitFix(fixFromPosition(pos)),
    (err) => {
      // Refused: this watch is dead. The next subscriber, or retryPosition(), starts another.
      if (err.code === 1) {
        denied = true
        if (watchId !== null) navigator.geolocation.clearWatch(watchId)
        watchId = null
      }
      emitError(gpsErrorMessage(err.code))
    },
    { enableHighAccuracy: true, maximumAge: 0 },
  )
}

/** Every fix while subscribed; `onError` hears GPS errors (permission, no
 * signal). Returns the unsubscribe function. */
export function subscribeFix(onFix: FixListener, onError?: ErrorListener): () => void {
  const sub = { fix: onFix, error: onError }
  subscribers.add(sub)
  if (watchId === null) startWatch()
  if (!navigator.geolocation) onError?.('GPS not available on this device')
  return () => {
    subscribers.delete(sub)
    if (subscribers.size === 0 && watchId !== null) {
      navigator.geolocation?.clearWatch(watchId)
      watchId = null
    }
  }
}

/** Location was allowed after being refused: listen again for whoever is waiting. */
export function retryPosition(): void {
  if (subscribers.size && watchId === null) startWatch()
}

/** Location is refused for this app, so waiting won't help. */
export function positionDenied(): boolean {
  return denied
}

/** Why the running watch has no position. (Told to subscribers too, but not to later ones.) */
export function positionError(): string | null {
  return watchId === null ? null : lastError
}

/** The most recent fix this session (may be old: check its time). */
export function lastFix(): GpsFix | null {
  return latest
}

/** A tool is watching GPS now (a track recording, navigation, a geofence…). */
export function positionWatching(): boolean {
  return watchId !== null
}

/**
 * A fix from a watch that isn't this one: the map's Locate button runs
 * MapLibre's own. Kept as the latest when it is the newer, so Mark (lib/mark.ts)
 * knows where the phone is while only the blue dot is on. Subscribers aren't
 * told: they hear from the shared watch.
 */
export function noteFix(fix: GpsFix): void {
  if (!latest || fix.time >= latest.time) latest = fix
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__posFeed = (
    lng: number,
    lat: number,
    extra: Partial<GpsFix> = {},
  ) =>
    emitFix({
      lng,
      lat,
      accuracy: 5,
      altitude: null,
      altitudeAccuracy: null,
      speed: null,
      heading: null,
      time: Date.now(),
      ...extra,
    })
}
