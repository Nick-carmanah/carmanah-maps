import { LngLat, type Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'

/**
 * Where the crosshair is: the ground drawn under it, as [lng, lat]. On the
 * flat map, and in 3D wherever nothing stands in front of it, that is the
 * map's middle (map.getCenter()), exactly. In 3D the middle can be hidden: a
 * slope that falls away from you steeper than the line of sight (at the 3D
 * button's 55° tilt and 1.3 stretch, about 28°), or a ridge between you and
 * it. The crosshair is then drawn over the ground in front, and this is that
 * ground: the first the line of sight through the crosshair meets. (Seen in
 * the Selkirks after a Go to: the middle 268 m behind the slope the
 * crosshair was drawn on.) Moving the map by hand ends the same way in
 * MapLibre, which puts the middle on that ground when the finger lifts; a
 * move the app makes keeps the middle where it was sent (Go to, Locate), so
 * the readout and everything done at the crosshair ask this, not the middle.
 *
 * It follows the line of sight from the camera through the middle over the
 * ground as drawn (the heights of the terrain tiles on screen, as MapLibre's
 * own pick of a point reads them, the stretch included), in steps no longer
 * than the ground could climb to meet it: some 50 to 100 heights read, well
 * under a millisecond. Within 2 px of the middle it is the middle, exactly,
 * so a place sent to reads back as it was typed, though the drawn ground
 * there can be a metre or two from the height MapLibre gives the middle.
 * Past the middle only when the line of sight passes over the ground there,
 * as while a move is under way (each frame's height is the middle's, eased).
 */
export function crosshairGround(map: MlMap): Position {
  const centre = map.getCenter()
  const at: Position = [centre.lng, centre.lat]
  // (A map with no 3D at all, as tests stand one in, is the flat map.)
  const terrain = map.getTerrain?.() ? map.terrain : null
  if (!terrain) return at
  const tr = map.transform
  const camera = tr.getCameraLngLat()
  const cameraUp = tr.getCameraAltitude()
  const middleUp = tr.elevation
  const [cx, cy] = mercator(camera.lng, camera.lat)
  const [mx, my] = mercator(centre.lng, centre.lat)
  /** Metres to a unit of the world (its width), here. */
  const metres = EARTH_M * Math.cos((centre.lat * Math.PI) / 180)
  /** Camera to middle, along the ground, in metres. */
  const run = Math.hypot(mx - cx, my - cy) * metres
  // Looking straight down (or from below the middle: never, MapLibre keeps the camera above it).
  if (run < 1 || cameraUp <= middleUp) return at
  const pixel = metres / (512 * 2 ** map.getZoom())
  const drawn = terrain.tileManager.getRenderableTiles().filter(Boolean)
  const zoom = tr.tileZoom
  /** The ground's height as drawn at a point of the world: the terrain tile on screen there, else as MapLibre looks up the middle's. */
  const ground = (x: number, y: number) => {
    for (const { tileID } of drawn) {
      const { z, x: col, y: row } = tileID.canonical
      const u = (x - tileID.wrap) * 2 ** z - col
      const v = y * 2 ** z - row
      if (u >= 0 && u < 1 && v >= 0 && v < 1) return terrain.getElevation(tileID, u * EXTENT, v * EXTENT, EXTENT)
    }
    return terrain.getElevationForLngLatZoom(lngLatOf(x, y), zoom)
  }
  /** Height of the line of sight over the ground, `f` of the way from the camera (1: the middle). */
  const clearance = (f: number) => cameraUp - f * (cameraUp - middleUp) - ground(cx + f * (mx - cx), cy + f * (my - cy))
  /** Clearance can shrink by at most this much a metre on: the line falling, the ground rising its steepest. */
  const closing = (cameraUp - middleUp) / run + MAX_RISE * terrain.exaggeration
  /** The smallest step, as a part of the run: an eighth of a pixel. */
  const least = Math.max(0.25, pixel / 8) / run
  /** As far as the line could go: below the deepest sea floor. */
  const end = (cameraUp - LOWEST_M) / (cameraUp - middleUp)
  /** The point the line meets the ground, `g` of the way: the middle itself within 2 px of it. */
  const met = (g: number): Position => (Math.abs(1 - g) * run <= 2 * pixel ? at : position(lngLatOf(cx + g * (mx - cx), cy + g * (my - cy))))
  let f = 0
  let c = clearance(0)
  if (c <= 0) return at
  for (let i = 0; i < 2000; i++) {
    let next = f + Math.max(c / closing / run, least)
    // The middle itself is always looked at: the line meets the ground there, or very near.
    if (f < 1 && next > 1) next = 1
    if (next >= end) return met(end)
    const ahead = clearance(next)
    if (ahead <= 0) {
      // Met between f and next: narrow it down.
      let lo = f
      let hi = next
      for (let k = 0; k < 20; k++) {
        const mid = (lo + hi) / 2
        if (clearance(mid) > 0) lo = mid
        else hi = mid
      }
      return met(hi)
    }
    f = next
    c = ahead
  }
  return at
}

/** The earth's girth at the equator, as MapLibre takes it, in metres. */
const EARTH_M = 40_075_016.686
/** The steepest the ground climbs, before the stretch: 75°, steeper than any slope the terrain tiles hold. */
const MAX_RISE = Math.tan((75 * Math.PI) / 180)
/** Lower than any sea floor the terrain tiles hold, in metres. */
const LOWEST_M = -12_000
/** A tile's own units across (MapLibre's EXTENT). */
const EXTENT = 8192

/** Web Mercator, the world 0 to 1 each way (MapLibre's MercatorCoordinate). */
function mercator(lng: number, lat: number): [number, number] {
  const y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360
  return [(lng + 180) / 360, y]
}

function lngLatOf(x: number, y: number): LngLat {
  const lat = (360 / Math.PI) * Math.atan(Math.exp(((180 - y * 360) * Math.PI) / 180)) - 90
  return new LngLat(x * 360 - 180, lat)
}

const position = (p: LngLat): Position => [p.lng, p.lat]

/**
 * The crosshair's place for the coordinate readout, told to `onPlace` each
 * time it changes: while the map moves, at most every `everyMs` (the
 * readout keeps up without working out every frame); exactly once it stops;
 * and in 3D again each time a frame is drawn at rest, which is when the
 * height MapLibre gives the middle is put right after a move (the frame
 * after it ends) and when terrain arrives under the crosshair. Never waits
 * for every tile in view to answer (MapLibre's `idle`): on a weak signal the
 * streets may not for many seconds. Told once at the start. Returns a
 * function that stops it.
 */
export function watchCrosshair(map: MlMap, onPlace: (at: Position) => void, everyMs = 150): () => void {
  let told: Position | null = null
  let toldAt = -Infinity
  const tell = () => {
    const at = crosshairGround(map)
    if (told && told[0] === at[0] && told[1] === at[1]) return
    told = at
    onPlace(at)
  }
  const moving = () => {
    const now = performance.now()
    if (now - toldAt < everyMs) return
    toldAt = now
    tell()
  }
  // The flat map changes only by moving: nothing is worked out at rest.
  const drawn = () => {
    if (map.getTerrain?.() && !map.isMoving()) tell()
  }
  map.on('move', moving)
  map.on('moveend', tell)
  map.on('render', drawn)
  tell()
  return () => {
    map.off('move', moving)
    map.off('moveend', tell)
    map.off('render', drawn)
  }
}

/**
 * In 3D, keeps the camera looking at the middle of the map at the height of
 * the ground there: a place the map is sent to (Go to, Locate following you,
 * a fit to a file) is drawn under the crosshair once its terrain has come,
 * unless nearer ground hides it, and the camera eases to that height over a
 * move instead of jumping once the move ends (crosshairGround, above, finds
 * the ground under the crosshair either way).
 *
 * MapLibre means to keep it so: with terrain on, the camera looks at the
 * middle at the height of the ground there (its centerClampedToGround), set
 * again each frame and whenever terrain tiles arrive. In 5.24 three slips
 * undo it in its own animated moves, which every button and the app's own
 * moves are (Go to, Zoom in and out, a double tap, the 3D button's tilt,
 * Locate's flight to you, a fit; a finger's drag or pinch is not):
 *
 * - During the move it works out the height for each frame, then sets the
 *   frame from the camera state asked for at the start, so the height stays
 *   the one from before the move (fixed upstream by #8543, after 5.24).
 * - It eases to the height of the place the move was asked for, which is not
 *   where the middle ends when the move keeps another point still (a double
 *   tap off the middle zooms about the finger) or puts the place off the
 *   middle (Go to's preview, shown below its sheet): a step once it ends
 *   (also fixed by #8543, for easeTo).
 * - At its end it leaves the height frozen (`_elevationFreeze`, there for
 *   moves by hand), so nothing sets it again, the terrain arriving included,
 *   until a finger next moves the map (reported upstream as #8514).
 *
 * Seen: the 3D button near Victoria (25 m), then Go to 49.6832, -114.9412
 * (1,743 m with 3D's 1.3 stretch): the readout gave the typed position, and
 * the ground drawn under the crosshair was 2.7 km from it; a pin dropped at
 * the crosshair went to the typed position, drawn 273 px above it at 500 m
 * to 80 px (headless Chrome with WebGL, MapLibre 5.24.2).
 *
 * So, as #8543 does and #8514 asks: each frame's height goes into the camera
 * state the move is made from, an easeTo eases to the height of the ground
 * where its middle will end, and when the map comes to rest MapLibre is let
 * set the height again. A place whose terrain hasn't come is drawn flat (or
 * from coarser terrain tiles already held) and the camera looks at it as
 * drawn, so what the readout says is still what the crosshair is over; when
 * its terrain comes, the camera rises with the ground. With no terrain for a
 * place at all (no signal, not saved) it stays flat, and so stays right.
 * (A flight, flyTo, still eases to the place asked for: the app flies only
 * to put a place in the middle, Locate's first fix.)
 *
 * 2D is untouched: none of this runs without terrain. While a finger is on
 * the map MapLibre holds the height as it means to, and puts the middle back
 * on the ground when the finger lifts.
 *
 * This reaches into MapLibre's camera where its API doesn't go, so it is
 * made for 5.24 only and does nothing on any other version (the map's own
 * `version`): package.json allows any 5.x, and an update would leave these
 * lines working on code they were not checked against, or doubling what a
 * fixed MapLibre does itself. test/maplibre-internals.test.ts fails on any
 * other installed version and on any change to the lines this relies on:
 * on an update, check MapLibre's own 3D (upstream #8543, #8514) and take
 * this out, rather than widen it. Nothing it adds can throw inside a frame:
 * a part MapLibre no longer has, or that fails, is left as MapLibre has it.
 * Returns a function that undoes it.
 */
export function keepCrosshairOnGround(map: MlMap): () => void {
  if (!WRITTEN_FOR.test(String((map as { version?: unknown }).version))) return () => {}
  const m = map as unknown as CameraInternals
  const undo: (() => void)[] = []

  // Each frame of a move: the height MapLibre works out goes into the camera state the frame is set from.
  const ease = m._updateElevation
  if (typeof ease === 'function') {
    const own = Object.prototype.hasOwnProperty.call(m, '_updateElevation')
    let copying = true
    m._updateElevation = function (this: CameraInternals, ...args: unknown[]) {
      ease.apply(this, args)
      if (copying) copying = copyHeight(this)
    }
    undo.push(() => {
      if (own) m._updateElevation = ease
      else delete m._updateElevation
    })
  }

  // An easeTo eases to the height of the ground where its middle will end (upstream #8543's, for easeTo).
  // MapLibre makes a new camera helper each time a style loads (its projection set again): each is taken in.
  const helpers: { helper: NonNullable<CameraInternals['cameraHelper']>; was: unknown; own: boolean }[] = []
  const takeIn = () => {
    const helper = m.cameraHelper
    const handleEaseTo = helper?.handleEaseTo
    if (!helper || helpers.some((h) => h.helper === helper) || typeof handleEaseTo !== 'function') return
    helpers.push({ helper, was: handleEaseTo, own: Object.prototype.hasOwnProperty.call(helper, 'handleEaseTo') })
    helper.handleEaseTo = function (this: unknown, ...args: unknown[]) {
      const out = handleEaseTo.apply(this, args)
      const centre = endCentre(args[0] as EaseTransform, args[1] as EaseOptions)
      if (centre && out && typeof out === 'object') (out as { elevationCenter?: unknown }).elevationCenter = centre
      return out
    }
  }
  // Only on the flat world's projection (the app's), the one this was worked out on.
  const projected = (e: { newProjection?: string }) => {
    if (e.newProjection === 'mercator') takeIn()
  }
  takeIn()
  map.on('projectiontransition', projected)
  undo.push(() => {
    map.off('projectiontransition', projected)
    for (const { helper, was, own } of helpers) {
      if (own) helper.handleEaseTo = was as typeof helper.handleEaseTo
      else delete helper.handleEaseTo
    }
  })

  // At rest: MapLibre sets the height for the middle again, each frame and when terrain comes.
  const atRest = () => {
    if (!map.getTerrain() || map.isMoving() || m._elevationFreeze !== true) return
    m._elevationFreeze = false
    // The next frame sets the height for the middle, from the terrain there now.
    map.triggerRepaint()
  }
  map.on('moveend', atRest)
  undo.push(() => map.off('moveend', atRest))
  return () => {
    for (const step of undo) step()
  }
}

/** The MapLibre this is made for (keepCrosshairOnGround). */
const WRITTEN_FOR = /^5\.24\./

/** The frame's height into the camera state the move is made from: false when that can't be done (left as MapLibre has it from then). */
function copyHeight(m: CameraInternals): boolean {
  const asked = m._requestedCameraState
  if (!asked) return true
  if (typeof asked.setElevation !== 'function' || typeof asked.setMinElevationForCurrentTile !== 'function') return false
  try {
    asked.setElevation(m.transform.elevation)
    asked.setMinElevationForCurrentTile(m.transform.minElevationForCurrentTile)
    return true
  } catch {
    return false
  }
}

/**
 * Where an easeTo's middle will end, worked out as upstream #8543 does: the
 * camera at the move's end zoom, tilt, turn and padding, with the point it
 * keeps still (`around`) where it is, or else the place asked for at the
 * middle (moved by `offset`). Null when it can't be worked out (MapLibre's
 * own place is used).
 */
function endCentre(tr: EaseTransform, o: EaseOptions): LngLat | null {
  try {
    const asked = o.center != null ? LngLat.convert(o.center as never) : tr.screenPointToLocation(tr.centerPoint.add(o.offsetAsPoint))
    const { center, zoom } = tr.applyConstrain(asked, o.zoom ?? tr.zoom)
    const end = tr.clone()
    end.setZoom(zoom)
    end.setRoll(o.roll)
    end.setPitch(o.pitch)
    end.setBearing(o.bearing)
    end.setPadding(o.padding)
    if (o.around) end.setLocationAtPoint(o.around, o.aroundPoint)
    else end.setLocationAtPoint(center, end.centerPoint.add(o.offsetAsPoint))
    const c = end.center
    return Number.isFinite(c.lng) && Number.isFinite(c.lat) ? c : null
  } catch {
    return null
  }
}

/** What this reads and sets of MapLibre 5.24's map (its Camera) that isn't its documented API. */
interface CameraInternals {
  transform: { elevation: number; minElevationForCurrentTile: number }
  /** The camera state a move is made from, frame by frame (a copy of `transform`; dropped at each moveend). */
  _requestedCameraState?: { setElevation?(m: number): void; setMinElevationForCurrentTile?(m: number): void }
  /** While true, nothing sets the height again (a finger on the map, and in 5.24 every animated move since). */
  _elevationFreeze?: boolean
  /** Each frame of an animated move: works out the height for it, on `transform`. */
  _updateElevation?: (...args: unknown[]) => void
  /** Works out an easeTo: its frames, and the place whose ground it eases the height to (`elevationCenter`). */
  cameraHelper?: { handleEaseTo?: (...args: unknown[]) => unknown }
}

/** The transform an easeTo is worked out on (MapLibre's ITransform, the part used here). */
interface EaseTransform {
  zoom: number
  center: LngLat
  centerPoint: { add(p: unknown): unknown }
  clone(): EaseTransform
  applyConstrain(center: LngLat, zoom: number): { center: LngLat; zoom: number }
  screenPointToLocation(p: unknown): LngLat
  setZoom(z: number): void
  setRoll(r: number): void
  setPitch(p: number): void
  setBearing(b: number): void
  setPadding(p: unknown): void
  setLocationAtPoint(at: LngLat, point: unknown): void
}

/** What easeTo hands its helper (MapLibre's EaseToHandlerOptions). */
interface EaseOptions {
  center?: unknown
  zoom?: number
  bearing: number
  pitch: number
  roll: number
  padding: unknown
  around?: LngLat
  aroundPoint?: unknown
  offsetAsPoint: unknown
}
