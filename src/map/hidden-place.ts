import type { Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import { crosshairSight, placeHidden } from './ground-under-crosshair'
import { CROSSHAIR_PX } from '../lib/map-note'

/**
 * A place the app put under the crosshair (Go to, and Drop pin and Navigate
 * from Go to's sheet), as it is seen now:
 *
 * - `hidden`: in 3D, nearer ground stands between the camera and the place
 *   (a ridge, or a slope falling away steeper than the line of sight), and
 *   the crosshair is drawn on that ground; the readout and Mark give it
 *   (ground-under-crosshair.ts).
 * - `too-close`: in 3D, the camera is on a slope or in it, too close to read
 *   anything under the crosshair (crosshairSight, `tooClose`); the readout
 *   says so.
 * - `in-view`: the place is drawn under the crosshair (always, on the flat map).
 * - `moved-on`: the place is no longer at the crosshair: the map was moved
 *   off it (by hand, Locate, another Go to). Final: nothing more is said of it.
 */
export type PlaceSeen = 'hidden' | 'too-close' | 'in-view' | 'moved-on'

/** The place is still the one at the crosshair: drawn (or hidden) within the crosshair's own box of it. */
export function atCrosshair(map: MlMap, place: Position): boolean {
  const p = map.project(place as [number, number])
  const c = map.transform.centerPoint
  return Math.hypot(p.x - c.x, p.y - c.y) <= CROSSHAIR_PX / 2
}

/** How the place is seen now (PlaceSeen), with the map at rest: the place itself, not the map's middle. */
export function placeSeen(map: MlMap, place: Position): PlaceSeen {
  if (!atCrosshair(map, place)) return 'moved-on'
  // (On the flat map nothing is in front of anything: in view.)
  const sight = crosshairSight(map)
  if (sight.tooClose) return 'too-close'
  return placeHidden(map, place, sight) ? 'hidden' : 'in-view'
}

/**
 * Tells `onSeen` how the place is seen each time that changes: at the end of
 * each move (the app's own move there first), and in 3D each time a frame is
 * drawn at rest (its terrain arriving, which can hide it or show it). Nothing
 * while the map moves: the place is on its way to the crosshair, or leaving
 * it. Stops by itself once the map has moved on from the place. Returns a
 * function that stops it.
 */
export function watchPlace(map: MlMap, place: Position, onSeen: (seen: PlaceSeen) => void): () => void {
  let told: PlaceSeen | null = null
  const look = () => {
    if (map.isMoving()) return
    const seen = placeSeen(map, place)
    if (seen === told) return
    told = seen
    onSeen(seen)
    if (seen === 'moved-on') stop()
  }
  const drawn = () => {
    if (map.getTerrain?.()) look()
  }
  const stop = () => {
    map.off('moveend', look)
    map.off('render', drawn)
  }
  map.on('moveend', look)
  map.on('render', drawn)
  look()
  return stop
}

/**
 * What the note says (HiddenPlaceNote.tsx), on one line: what is in the way,
 * and what shows the place. The first that fits; the shorter beside the
 * buttons on the narrowest phones.
 */
export const HIDDEN_PLACE_NOTE = ['Behind the slope in front: tilt less or turn the map', 'Behind the slope: tilt less'] as const

/** The same, where the note has no room on the map: in the coordinate bar's name, and in Go to's sheet. */
export const HIDDEN_PLACE_SAID = 'The place you went to is behind the slope in front: tilt less or turn the map.'
