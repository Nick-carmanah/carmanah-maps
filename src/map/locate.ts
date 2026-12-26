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

/** Put the control on the map (its own button stays out of the page) and report its state from now on. */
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
  control.onAdd(map)
}
