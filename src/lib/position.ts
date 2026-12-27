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

/**
 * A fix, and how old it already was when it reached the app (lateOnArrival):
 * `Date.now() - lateMs` is when it was taken, on the phone's own clock.
 */
type FixListener = (fix: GpsFix, lateMs: number) => void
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
/** When `latest` reached the app, on both of the phone's own clocks (fixAgeMs). */
let latestSeen: Clocks | null = null
/** How old `latest` already was when it reached the app (lateOnArrival). */
let latestLateMs = 0

/**
 * The phone's two clocks. `mono` can't be set and never jumps, but stands
 * still while the phone sleeps; `wall` runs through sleep, but can be set.
 */
export interface Clocks {
  mono: number
  wall: number
}

export const clocksNow = (): Clocks => ({
  mono: typeof performance !== 'undefined' ? performance.now() : 0,
  wall: Date.now(),
})

/** After a break in the fixes this long, the next one may be one the phone had kept. */
export const FIX_BREAK_MS = 5000

/** A fix the app holds: when it arrived, and how old it was by then. */
export interface HeldFix {
  fix: GpsFix
  seen: Clocks
  lateMs: number
}

/**
 * How old a fix already was when it reached the app, as far as the fixes
 * themselves show it. A phone can hand over a position it had kept: unlocked
 * after a walk, the first thing it gives may be where it was locked.
 *
 * Two signs, neither of which sets a time stamp against the phone's clock
 * (fixAgeMs says why that can't be trusted). Stamps are only compared with
 * each other, so a GPS clock that is out by any amount changes nothing:
 *
 * - The same reading again (same place, same stamp), from the other watch or
 *   after a break: it is as old as it was, plus the time since.
 * - The first fix after a break in the fixes whose stamp is not as much later
 *   than the last one's as the break was long: it is old by the difference.
 *
 * A fix in a running stream is taken as new: nothing in it says otherwise.
 * So is the very first fix of a session (there is nothing to compare it with).
 * Where one fix is stamped by the GPS and the next by the phone, the first
 * after a break can look older than it is; the next one puts that right.
 */
export function lateOnArrival(prev: HeldFix | null, fix: GpsFix, seen: Clocks): number {
  if (!prev) return 0
  const since = Math.max(0, seen.mono - prev.seen.mono, seen.wall - prev.seen.wall)
  if (fix.time === prev.fix.time && fix.lng === prev.fix.lng && fix.lat === prev.fix.lat) return prev.lateMs + since
  if (since < FIX_BREAK_MS) return 0
  return Math.max(0, since - (fix.time - prev.fix.time))
}

/** `fix` is the latest from now on. */
function hold(fix: GpsFix) {
  const seen = clocksNow()
  latestLateMs = lateOnArrival(latest && latestSeen ? { fix: latest, seen: latestSeen, lateMs: latestLateMs } : null, fix, seen)
  latest = fix
  latestSeen = seen
}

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
  hold(fix)
  lastError = null
  denied = false
  for (const s of [...subscribers]) s.fix(fix, latestLateMs)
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

/** The most recent fix this session (may be old: see fixAgeMs). */
export function lastFix(): GpsFix | null {
  return latest
}

/**
 * How old the latest fix is, or null with none yet.
 *
 * Counted on the phone's own clocks from the moment the fix arrived, never
 * by setting the fix's timestamp against the phone's clock: an Android fix
 * is stamped by the GPS, and a phone that has been off the network for days
 * can be many seconds out, so a live fix would look old (or from the future).
 * The larger of the two clocks' answers: one of them misses the time the
 * phone slept, the other may have been set back. To that is added how old
 * the fix already was when it arrived, where that shows (lateOnArrival).
 */
export function fixAgeMs(now: Clocks = clocksNow()): number | null {
  if (!latestSeen) return null
  return Math.max(0, now.mono - latestSeen.mono, now.wall - latestSeen.wall) + latestLateMs
}

/** A tool is watching GPS now (a track recording, navigation, a geofence…). */
export function positionWatching(): boolean {
  return watchId !== null
}

/**
 * A fix from a watch that isn't this one: the map's Locate button runs
 * MapLibre's own. Kept as the latest, so Mark (lib/mark.ts) knows where the
 * phone is while only the blue dot is on. Subscribers aren't told: they hear
 * from the shared watch.
 *
 * The latest is the one that arrived last. Time stamps are not compared: a
 * phone stamps a GPS fix with the GPS's clock and a network fix with its own,
 * and one stamped "earlier" than the last would otherwise be dropped, and
 * every fix after it, until the position looked old.
 */
export function noteFix(fix: GpsFix): void {
  // A position came in: whatever an earlier watch was told, location is not refused now.
  denied = false
  hold(fix)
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
