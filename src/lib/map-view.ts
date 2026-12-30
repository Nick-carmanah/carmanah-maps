import { readOwnerPref, writeOwnerPref } from './storage/prefs'

/**
 * Where the map was: its centre and zoom, so a reload opens it there. iOS
 * often discards a page that is in the background, and the reload went back
 * to the first view every time. One small setting of this person's, beside
 * their screen look, coordinate format and layer switches
 * (`carmanah-maps.<ownerId>.mapView`, storage/prefs.ts), so it goes when
 * their data does.
 *
 * The turn and tilt are not kept: a map that reopened turned, with course-up
 * no longer on, would read as north-up.
 */
export const MAP_VIEW_PREF = 'mapView'

export interface MapPlace {
  center: [number, number]
  zoom: number
}

/** The very first open: Victoria, BC. */
export const FIRST_VIEW: MapPlace = { center: [-123.37, 48.43], zoom: 6 }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** A stored view, or null for anything that isn't one (it then opens on FIRST_VIEW). */
export function parseMapPlace(raw: string | null): MapPlace | null {
  if (!raw) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  const { center, zoom } = (value ?? {}) as { center?: unknown; zoom?: unknown }
  if (!Array.isArray(center) || center.length !== 2) return null
  const [lng, lat] = center as unknown[]
  if (!finite(lng) || !finite(lat) || !finite(zoom)) return null
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90 || zoom < 0 || zoom > 24) return null
  return { center: [lng, lat], zoom }
}

/** Where this person's map was, or FIRST_VIEW. */
export function readMapPlace(): MapPlace {
  return parseMapPlace(readOwnerPref(MAP_VIEW_PREF)) ?? FIRST_VIEW
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places

/** Keep where the map is (to 0.1 m). */
export function saveMapPlace(place: MapPlace): void {
  const [lng, lat] = place.center
  if (!parseMapPlace(JSON.stringify(place))) return
  writeOwnerPref(MAP_VIEW_PREF, JSON.stringify({ center: [round(lng, 6), round(lat, 6)], zoom: round(place.zoom, 2) }))
}

/**
 * Keep the map's view as it settles: once a move has ended and the map has
 * stayed put for `quietMs` (not every frame, nor every fix while following),
 * at the latest `longestMs` after the first move not yet kept (following
 * moves the map every second, and a page killed in the foreground has no
 * "hidden" first), and at once when the page is hidden, which is when iOS
 * may discard it. Returns a function that stops keeping it.
 *
 * What that promises: the place is in the page's storage within a second of
 * the map coming to rest (30 s while it keeps moving), and at once when the
 * page is hidden. What it doesn't: the browser writes its storage to disk a
 * few seconds later, so a browser killed outright moments after a move
 * (Android's force stop, from the foreground) can reopen at the place
 * before. Seen on Android 16, Chrome 133: a pan, a force stop 3 to 4 s
 * later, the old place 3 times of 3; after a 15 s wait, or Home first, the
 * new one. No page can make the browser write sooner.
 */
export function keepMapPlace(
  map: {
    getCenter(): { wrap(): { lng: number; lat: number } }
    getZoom(): number
    on(type: 'moveend', listener: () => void): unknown
    off(type: 'moveend', listener: () => void): unknown
  },
  quietMs = 1000,
  longestMs = 30_000,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsaved = false
  /** When the first move not yet kept ended. */
  let since = 0
  const save = () => {
    clearTimeout(timer)
    timer = undefined
    if (!unsaved) return
    unsaved = false
    const c = map.getCenter().wrap()
    saveMapPlace({ center: [c.lng, c.lat], zoom: map.getZoom() })
  }
  const moved = () => {
    if (!unsaved) since = Date.now()
    unsaved = true
    clearTimeout(timer)
    timer = setTimeout(save, Math.max(0, Math.min(quietMs, since + longestMs - Date.now())))
  }
  const hidden = () => {
    if (document.visibilityState === 'hidden') save()
  }
  map.on('moveend', moved)
  document.addEventListener('visibilitychange', hidden)
  window.addEventListener('pagehide', save)
  return () => {
    save()
    map.off('moveend', moved)
    document.removeEventListener('visibilitychange', hidden)
    window.removeEventListener('pagehide', save)
  }
}
