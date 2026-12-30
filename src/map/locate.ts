import type { FitBoundsOptions, GeolocateControl, LngLatBoundsLike, Map as MlMap } from 'maplibre-gl'

/**
 * What the Locate button shows. MapLibre's GeolocateControl does the work
 * (dot, accuracy ring, following) but its own button goes grey for good when
 * location is refused, so ours drives it and says what is going on.
 */
export type LocateState =
  | 'off'
  /** On, no position yet. */
  | 'waiting'
  /** The same after the map was moved to show something: the first fix only shows the dot. A tap follows. */
  | 'waiting-away'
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

export type LocateEvent =
  | 'start'
  | 'fix'
  | 'focus'
  | 'moved-away'
  | 'end'
  | 'denied'
  | 'no-fix'
  /** The app showed something asked for with no fix yet, or none now (stopFollowing). */
  | 'shown'
  /** Following again with no fix now (followAgain). */
  | 'refollow'

export function nextLocateState(state: LocateState, event: LocateEvent): LocateState {
  switch (event) {
    case 'start':
      return 'waiting'
    case 'focus':
      return 'following'
    case 'fix':
      if (state === 'off' || state === 'showing') return state
      return state === 'lost-away' || state === 'waiting-away' ? 'showing' : 'following'
    case 'moved-away':
      return 'showing'
    case 'end':
      return 'off'
    case 'denied':
      return 'blocked'
    case 'no-fix':
      if (state === 'off' || state === 'blocked') return state
      return state === 'showing' || state === 'lost-away' || state === 'waiting-away' ? 'lost-away' : 'lost'
    case 'shown':
      // No fix, and the map moved away from where one would be: the next one only moves the dot.
      if (state === 'following') return 'showing'
      if (state === 'waiting') return 'waiting-away'
      return state === 'lost' ? 'lost-away' : state
    case 'refollow':
      if (state === 'waiting-away') return 'waiting'
      return state === 'lost-away' ? 'lost' : state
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
/** Where following was, to take it up again as it was (followAgain). */
interface FollowPoint {
  starting: boolean
  zoomYours: boolean
}

interface Following {
  /** The next fix that brings the map to you flies there, as a tap's does. */
  restart(): void
  /** Where following is now. */
  point(): FollowPoint
  /** Take following up again from there: no flight, the zoom as it was. */
  resume(at: FollowPoint): void
  /** How many times following has moved the map to you (its flight, or a jump to a fix). */
  moves(): number
}

function followWithoutZooming(control: GeolocateControl, map: MlMap): Following {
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
  /** Times this has moved the map to you. */
  let moves = 0
  control._updateCamera = (position) => {
    if (starting) {
      starting = false
      zoomYours = false
      moves++
      return flyTo(position)
    }
    if (map.isMoving()) return
    moves++
    const closer = zoomYours ? undefined : zoomFor(position)
    const zoom = closer !== undefined && closer > map.getZoom() + CLOSER ? { zoom: closer } : {}
    // Marked as the control's own move, so it keeps following.
    map.jumpTo({ center: [position.coords.longitude, position.coords.latitude], ...zoom }, { geolocateSource: true })
  }
  return {
    restart: stopped,
    point: () => ({ starting, zoomYours }),
    resume: (at) => {
      starting = at.starting
      zoomYours = at.zoomYours
    },
    moves: () => moves,
  }
}

/** Each map's Locate control and what watchLocate keeps of it, for stopFollowing and followAgain. */
interface Follow {
  control: GeolocateControl
  following: Following
  /** Tell the Locate button (nextLocateState). */
  tell: (event: LocateEvent) => void
  /** stopFollowing moved it to BACKGROUND_ERROR from here, and no fix or timeout has come since. */
  awayFrom: 'WAITING_ACTIVE' | 'ACTIVE_ERROR' | null
  /**
   * Where following was when stopFollowing stopped it, until the person
   * changes it themselves (a tap on Locate, a drag, location refused):
   * followAgain takes it up from here, or does nothing.
   */
  stoppedAt: FollowPoint | null
  /** A position has come since the page opened. */
  hadFix: boolean
}
const follows = new WeakMap<MlMap, Follow>()

/**
 * Stop following, as moving the map by hand does: the dot keeps showing
 * where you are, and the button says the map was moved away. Call it just
 * before the app moves the map to show something the person asked for (an
 * import, a position, a saved area, a feature or map chosen from a list),
 * not for a move the app makes by itself. True if it was following (or
 * about to: Locate on with no fix yet, or none now) and now isn't.
 *
 * MapLibre keeps following through any move that zooms (a pinch must not
 * stop it), and fitBounds always zooms, so on its own the next fix pulled
 * the map straight back to you. While following, this is MapLibre's own step
 * for a move by hand (GeolocateControl._onMoveStart, 5.24), without its "not
 * while zooming". With no fix (still finding you, or the GPS lost: MapLibre
 * would bring the map to the next one), it is MapLibre's own state for "moved
 * away, no fix" (BACKGROUND_ERROR), told to the button as such: the "moved
 * away" events would say there is a fix.
 *
 * After it, one tap on Locate (tapLocate): with a fix, the map comes to you
 * and follows; still finding you, the first fix will bring it (and the
 * button says "Finding" throughout); with the GPS lost, a tap stops looking,
 * as "No fix" always has. Nothing else changes: a track records from its own
 * watch.
 */
export function stopFollowing(map: MlMap): boolean {
  const follow = follows.get(map)
  if (!follow) return false
  const { control } = follow
  const button = control._geolocateButton
  const at = follow.following.point()
  switch (control._watchState) {
    case 'ACTIVE_LOCK':
      control._watchState = 'BACKGROUND'
      button?.classList.add('maplibregl-ctrl-geolocate-background')
      button?.classList.remove('maplibregl-ctrl-geolocate-active')
      control.fire('trackuserlocationend')
      control.fire('userlocationlostfocus')
      follow.stoppedAt = at
      return true
    case 'WAITING_ACTIVE':
    case 'ACTIVE_ERROR':
      follow.awayFrom = control._watchState
      control._watchState = 'BACKGROUND_ERROR'
      button?.classList.remove('maplibregl-ctrl-geolocate-active', 'maplibregl-ctrl-geolocate-active-error')
      button?.classList.add('maplibregl-ctrl-geolocate-background-error', 'maplibregl-ctrl-geolocate-waiting')
      follow.following.restart()
      follow.stoppedAt = at
      follow.tell('shown')
      return true
    default:
      return false
  }
}

/** Following again, from where `at` says it was. */
function resume(follow: Follow, at: FollowPoint): void {
  const { control } = follow
  const button = control._geolocateButton
  if (control._watchState === 'BACKGROUND') {
    // MapLibre's own step for a tap here, with following's own move to the
    // last fix (followWithoutZooming): a jump at the zoom as it was, or, if
    // following had not yet brought the map to you (still finding you when
    // it stopped; the fix came meanwhile), the flight a tap makes. The fixes
    // that came while the map was away (a vehicle, a helicopter) may be
    // kilometres on, and "following" with the map elsewhere would tell Mark
    // the crosshair is on you.
    control._watchState = 'ACTIVE_LOCK'
    button?.classList.remove('maplibregl-ctrl-geolocate-background')
    button?.classList.add('maplibregl-ctrl-geolocate-active')
    follow.following.resume(at)
    control.fire('trackuserlocationstart')
    control.fire('userlocationfocus')
    if (control._lastKnownPosition) control._updateCamera(control._lastKnownPosition)
  } else if (control._watchState === 'BACKGROUND_ERROR') {
    // As it was, or (the GPS lost meanwhile) following with no fix.
    const to = follow.awayFrom ?? 'ACTIVE_ERROR'
    follow.awayFrom = null
    control._watchState = to
    button?.classList.remove('maplibregl-ctrl-geolocate-background-error')
    button?.classList.add(to === 'WAITING_ACTIVE' ? 'maplibregl-ctrl-geolocate-active' : 'maplibregl-ctrl-geolocate-active-error')
    follow.following.resume(at)
    follow.tell('refollow')
  }
}

/**
 * Follow again after stopFollowing, when what was shown is put away unused
 * (a position previewed in Go to, the sheet closed without going): at the
 * zoom the map is put back to, with no flight, straight to the last fix (as
 * following moves it at each fix). If following had not reached you yet (a
 * fix came while it was away), to you, as a tap on Locate does. With no fix
 * yet, back to waiting for one. Nothing if the person has taken it over since:
 * a tap on Locate, location refused, or a move of the map by hand (a drag,
 * a pinch: looking around).
 */
export function followAgain(map: MlMap): void {
  const follow = follows.get(map)
  const at = follow?.stoppedAt
  if (!follow || !at) return
  follow.stoppedAt = null
  resume(follow, at)
}

/**
 * A tap on the Locate button. Still finding you after a show, it follows
 * again (the first fix brings the map to you), where MapLibre's tap would
 * stop looking; everywhere else, MapLibre's own tap.
 */
export function tapLocate(map: MlMap): void {
  const follow = follows.get(map)
  if (!follow) return
  if (follow.control._watchState === 'BACKGROUND_ERROR' && follow.awayFrom === 'WAITING_ACTIVE') {
    const at = follow.stoppedAt ?? { starting: true, zoomYours: false }
    follow.stoppedAt = null
    resume(follow, at)
  } else {
    follow.control.trigger()
  }
}

/**
 * How many times Locate has moved the map to you (a tap's flight, or
 * following's jump to a fix). Compared with an earlier count, it says
 * whether Locate has brought the map to you since: what Go to's sheet asks
 * after a tap on Locate (go-to-view.ts).
 */
export function locateMoves(map: MlMap): number {
  return follows.get(map)?.following.moves() ?? 0
}

/**
 * Has a position come to Locate since the page opened? After one, the GPS
 * failing is "no position now", not "yet" (the Locate button's words, and
 * MapView's note, which counts the same events).
 */
export function locateHadFix(map: MlMap | null): boolean {
  return !!(map && follows.get(map)?.hadFix)
}

/**
 * Fit the map to something. Asked for by the person (an import, a feature or
 * map chosen from a list): following stops first (stopFollowing).
 *
 * The app's own fit (a map reopened at launch) leaves Locate exactly as it
 * was. While the map follows you (or, with the GPS lost after following
 * reached you, stays where you were last seen), the fit is left undone: the next fix would only bring the map
 * back, and until it came "following" would be untrue, and Mark would take
 * the crosshair to be on you. Otherwise (Locate off, still finding you, or
 * never found yet) it is marked as Locate's own kind of move (geolocateSource): unmarked, a
 * fit MapLibre makes as a jump (Reduce Motion) reads as a move by hand, and
 * its zoom would count as the person's.
 */
export function showBounds(map: MlMap, bounds: LngLatBoundsLike, options: FitBoundsOptions, asked = true): void {
  if (asked) {
    stopFollowing(map)
    map.fitBounds(bounds, options)
    return
  }
  const follow = follows.get(map)
  const state = follow?.control._watchState
  // Following, or the GPS lost after following had brought the map to you.
  // Lost before any fix (the first wait ran out: ACTIVE_ERROR too) is still
  // finding you, and the map is nowhere in particular: it is fitted.
  const onYou = state === 'ACTIVE_LOCK' || (state === 'ACTIVE_ERROR' && !follow!.following.point().starting)
  if (onYou) return
  map.fitBounds(bounds, options, { geolocateSource: true })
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
  const follow: Follow = {
    control,
    following: followWithoutZooming(control, map),
    tell: (event) => on(event)(),
    awayFrom: null,
    stoppedAt: null,
    hadFix: false,
  }
  // A fix: no longer without one. A wait run out: no longer just waiting.
  control.on('geolocate', () => {
    follow.awayFrom = null
    follow.hadFix = true
  })
  control.on('error', (e: { code?: number }) => {
    if (e.code === 1) {
      follow.awayFrom = null
      follow.stoppedAt = null
    } else if (follow.awayFrom === 'WAITING_ACTIVE') follow.awayFrom = 'ACTIVE_ERROR'
  })
  // The person's own change (a tap, off, a drag): what stopFollowing did is over.
  // (stopFollowing sets stoppedAt after its own "end".)
  const personal = () => {
    follow.awayFrom = null
    follow.stoppedAt = null
  }
  control.on('trackuserlocationstart', personal)
  control.on('trackuserlocationend', personal)
  // A move by hand (it carries the touch or mouse event) once it is already
  // away, where MapLibre says nothing: the person is looking around, and a
  // preview closed afterwards doesn't follow again.
  map.on('movestart', (e: { originalEvent?: unknown }) => {
    if (e.originalEvent) follow.stoppedAt = null
  })
  follows.set(map, follow)
  control.onAdd(map)
}
