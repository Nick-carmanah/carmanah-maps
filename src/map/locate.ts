import type { GeolocateControl, Map as MlMap } from 'maplibre-gl'

/**
 * What the Locate button shows. MapLibre's GeolocateControl does the work
 * (dot, accuracy ring, following) but its own button goes grey for good when
 * location is refused, so ours drives it and says what is going on.
 */
export type LocateState =
  | 'off'
  /** On, no position yet. */
  | 'waiting'
  /** The map follows the dot. */
  | 'following'
  /** The dot shows, but the map was moved away. */
  | 'showing'
  /** Was on, and the GPS has no position. The next one brings the map back to you. */
  | 'lost'
  /** The same after the map was moved away: the next one only moves the dot. */
  | 'lost-away'
  /** Refused: only the phone's settings can change it. */
  | 'blocked'

/** The back layer of the "how to turn location on" steps (hooks/useBackLayer.ts). */
export const LOCATION_HELP_LAYER = 'location-help'

/**
 * Would a tap on Locate turn location on (or, refused, show how)? In every
 * other state a tap turns it off or changes what the map does, which a
 * "turn it on" button must never do.
 */
export function locateCanTurnOn(state: LocateState): boolean {
  return state === 'off' || state === 'blocked'
}

export type LocateEvent = 'start' | 'fix' | 'focus' | 'moved-away' | 'end' | 'denied' | 'no-fix'

export function nextLocateState(state: LocateState, event: LocateEvent): LocateState {
  switch (event) {
    case 'start':
      return 'waiting'
    case 'focus':
      return 'following'
    case 'fix':
      if (state === 'off' || state === 'showing') return state
      return state === 'lost-away' ? 'showing' : 'following'
    case 'moved-away':
      return 'showing'
    case 'end':
      return 'off'
    case 'denied':
      return 'blocked'
    case 'no-fix':
      if (state === 'off' || state === 'blocked') return state
      return state === 'showing' || state === 'lost-away' ? 'lost-away' : 'lost'
  }
}

/** A fix allows a closer zoom only past this: no jump for a hair (a flight can end a hair short). */
const CLOSER = 0.01

/**
 * How the map follows you, once Locate has brought it to you: each fix
 * moves the middle of the map to you at once, with no frames in between,
 * and leaves the zoom and the turn as they are.
 *
 * MapLibre's own follow flies to every fix, zoomed to fit its accuracy (at
 * most 15). A flight longer than a frame (a fix about 15 m on, or more) dips
 * under the zoom it ends at, and for that frame MapLibre wants the next
 * coarser tiles: it cancels the tiles still on their way and asks for them
 * again a frame later. With a fix a second on a slow bar they never came,
 * and with no answer at all they never failed, so "No map" never showed.
 * It also undid any zoom made while following (a pinch or the zoom buttons
 * don't stop it), and held course-up's turns until each flight ended.
 *
 * The tap is still MapLibre's own: it flies the map to you, zoomed to fit
 * the fix, at most 15. A later fix that allows a closer zoom than the map's
 * (a first fix from cell towers, then the GPS; a flight stopped part way)
 * takes the map to it in the same jump, until you zoom yourself: from then
 * the zoom is yours. A move under way (your hand, the tap's flight) is left
 * alone: the next fix catches up. Course-up turns the map apart from this
 * (compass-control.ts).
 */
function followWithoutZooming(control: GeolocateControl, map: MlMap): void {
  const flyTo = control._updateCamera
  /** Following is starting (Locate was tapped): its first move is MapLibre's flight to you. */
  let starting = true
  /** You zoomed since then: no fix changes the zoom. */
  let zoomYours = false
  const stopped = () => {
    starting = true
  }
  // Turned off, or the map moved by hand: the tap that starts it again flies to you.
  control.on('trackuserlocationend', stopped)
  // Refused: MapLibre turns itself off without saying so.
  control.on('error', (e: { code?: number }) => e.code === 1 && stopped())
  // A pinch, the zoom buttons, or another part of the app showing something.
  map.on('zoomstart', (e: { geolocateSource?: boolean }) => {
    if (!e.geolocateSource) zoomYours = true
  })
  /** The zoom MapLibre's flight to this fix would end at. */
  const zoomFor = (position: GeolocationPosition): number | undefined => {
    const { longitude, latitude, accuracy } = position.coords
    // MapLibre's own box (LngLatBounds.fromLngLat): the accuracy each way.
    const dLat = (360 * accuracy) / 40075017
    const dLng = dLat / Math.cos((latitude * Math.PI) / 180)
    return map.cameraForBounds(
      [
        [longitude - dLng, latitude - dLat],
        [longitude + dLng, latitude + dLat],
      ],
      { ...control.options.fitBoundsOptions, bearing: map.getBearing() },
    )?.zoom
  }
  control._updateCamera = (position) => {
    if (starting) {
      starting = false
      zoomYours = false
      return flyTo(position)
    }
    if (map.isMoving()) return
    const closer = zoomYours ? undefined : zoomFor(position)
    const zoom = closer !== undefined && closer > map.getZoom() + CLOSER ? { zoom: closer } : {}
    // Marked as the control's own move, so it keeps following.
    map.jumpTo({ center: [position.coords.longitude, position.coords.latitude], ...zoom }, { geolocateSource: true })
  }
}

/** Each map's Locate control (watchLocate), for stopFollowing. */
const controls = new WeakMap<MlMap, GeolocateControl>()

/**
 * Stop following, as moving the map by hand does: the dot keeps showing
 * where you are, the button says the map was moved away, and one tap on it
 * follows again. Call it just before the app moves the map to show
 * something the person asked for (an import, a position, a saved area, a
 * feature or map chosen from a list).
 *
 * MapLibre keeps following through any move that zooms (a pinch must not
 * stop it), and fitBounds always zooms, so on its own the next fix pulled
 * the map straight back to you. This is MapLibre's own step for a move by
 * hand (GeolocateControl._onMoveStart, 5.24), without its "not while
 * zooming". Nothing else changes: a track records from its own watch.
 */
export function stopFollowing(map: MlMap): void {
  const control = controls.get(map)
  if (control?._watchState !== 'ACTIVE_LOCK') return
  control._watchState = 'BACKGROUND'
  control._geolocateButton?.classList.add('maplibregl-ctrl-geolocate-background')
  control._geolocateButton?.classList.remove('maplibregl-ctrl-geolocate-active')
  control.fire('trackuserlocationend')
  control.fire('userlocationlostfocus')
}

/**
 * Put the control on the map (its own button stays out of the page), have it
 * follow without zooming, and report its state from now on.
 */
export function watchLocate(
  control: GeolocateControl,
  map: MlMap,
  onState: (state: LocateState) => void,
  onError: (code: number) => void,
): void {
  let state: LocateState = 'off'
  const on = (event: LocateEvent) => () => {
    state = nextLocateState(state, event)
    onState(state)
  }
  // MapLibre's order: "start" then "focus" when tapped again after moving
  // away; "end" then "lost focus" when the map is moved by hand.
  control.on('trackuserlocationstart', on('start'))
  control.on('userlocationfocus', on('focus'))
  control.on('geolocate', on('fix'))
  control.on('trackuserlocationend', on('end'))
  control.on('userlocationlostfocus', on('moved-away'))
  control.on('error', (e: { code?: number }) => {
    if (e.code === 1) {
      // MapLibre (5.24) doesn't count a refused watch as ended. It would start
      // the next one as a second watch: no high accuracy, positions up to ten
      // minutes old, timeouts ignored. Taking the control off the map resets
      // the count.
      control.onRemove()
      control.onAdd(map)
    }
    on(e.code === 1 ? 'denied' : 'no-fix')()
    onError(e.code ?? 2)
  })
  followWithoutZooming(control, map)
  controls.set(map, control)
  control.onAdd(map)
}
