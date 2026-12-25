import type { GeolocateControl } from 'maplibre-gl'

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
  /** Was on, and the GPS has no position. */
  | 'lost'
  /** Refused: only the phone's settings can change it. */
  | 'blocked'

export type LocateEvent = 'start' | 'fix' | 'focus' | 'moved-away' | 'end' | 'denied' | 'no-fix'

export function nextLocateState(state: LocateState, event: LocateEvent): LocateState {
  switch (event) {
    case 'start':
      return 'waiting'
    case 'focus':
      return 'following'
    case 'fix':
      return state === 'off' || state === 'showing' ? state : 'following'
    case 'moved-away':
      return 'showing'
    case 'end':
      return 'off'
    case 'denied':
      return 'blocked'
    case 'no-fix':
      return state === 'off' || state === 'blocked' ? state : 'lost'
  }
}

/** Report the control's state from now on. */
export function watchLocate(
  control: GeolocateControl,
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
    on(e.code === 1 ? 'denied' : 'no-fix')()
    onError(e.code ?? 2)
  })
}
