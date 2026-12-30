import type { LngLat, Map as MlMap } from 'maplibre-gl'
import type { Geometry } from 'geojson'
import { featureGeometry, type UserFeature } from '../lib/features'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from './heat-layers'
import {
  aheadOf,
  CREW_TRACK_LAYER,
  isPinLayer,
  LINE_REACH_PX,
  nearPx,
  outlineNear,
  OWN_LINE_LAYER,
  PIN_REACH_PX,
  REACH_WORK,
  ReachTooCostly,
  type GroundBox,
  type Near,
  type NearHit,
  type Project,
  type Work,
} from './tap-target'

export type Hit = ReturnType<MlMap['queryRenderedFeatures']>[number]

/**
 * What is a finger's width from a tap, and how far (tap-target.ts decides
 * what opens): heat marks within HEAT_TAP_SLOP_PX; and on the flat map, pins
 * whose drawn mark is within PIN_REACH_PX, and the person's own lines and
 * areas' edges, and crew-mates' tracks, within LINE_REACH_PX. Up to three
 * small square queries, only on a tap that has nothing a finger aims at right
 * under it; nothing is drawn, so there is no layer to hide, print or list,
 * and nothing more for the map to do while it pans. Hidden layers are not
 * asked.
 *
 * Heat only, as before lines and pins had a reach (a tap opens what is right
 * under the finger, or the nearest heat mark beside it; before, of several
 * heat squares, the first the map listed):
 *  - while a route is being planned (`heatOnly`): the tap adds a route point;
 *  - with 3D terrain on: the map drapes lines over hills, and a line behind a
 *    ridge can sit beside the finger on the screen while hidden; telling
 *    which is which needs more than the map says, so in 3D only what the
 *    finger is on opens, as it always has;
 *  - should the installed MapLibre lose the camera depth this reads (see
 *    test/tap-near.test.ts): no line is measured where it may land mirrored;
 *  - when what is beside the finger is too much to measure (REACH_WORK in
 *    tap-target.ts, a count of corners looked at and places put on the
 *    screen, `work`): the search stops there and nothing it found counts.
 *
 * The person's own lines and areas are measured to their own shapes as the
 * app drew them (`shapeOf`, by id: ownShapeOf), never to the tile pieces the
 * map gives: an area cut to tiles gains edges across its gaps that are never
 * drawn (outlineNear in tap-target.ts), and working out a piece's coordinates
 * is most of the cost of a tap beside many lines. Each is cut to the ground
 * round the finger first (groundAround). An area whose outline isn't known
 * has no reach (a tap right on its edge or inside it still opens it).
 *
 * The work is every corner of the lines and outlines found (looked at to see
 * whether it reaches the ground round the finger), each line, outline and
 * pin measured, and the places put on the screen: those on that ground, a
 * corner within a quarter pixel of the last one put there passed over. Past
 * REACH_WORK, the reach gives up. The map's own search for what is round
 * the finger comes on top. Measured on a
 * laptop with everything beside the finger (not under it), with the CPU 6×
 * slower, the worse of the map flat and tilted 60°, median (worst tap of
 * both): 5,000 pins round the finger 46 ms (50), nearly all the map's own
 * search; a 100,000-point tangle at zoom 18 16 ms (25); a 100,000-point
 * track at zoom 8 13 ms (14); five areas of 40,000 corners 7 ms (8); a
 * 50,000-corner area at zoom 8 8 ms (15); a tap at the top of a view tilted
 * 70° beside a 100,000-point track running on past the far limit 8 ms (10).
 * 2,000 lines of 100 corners meeting beside the finger, 90,000 of their
 * corners within 30 px of it, are past REACH_WORK: 82 ms (90), about 44 of
 * it the map's own search, and the tap opens what main opens; the same lines
 * packed into 60 px, 85 ms (93).
 */
export function nearTap(
  map: MlMap,
  point: { x: number; y: number },
  {
    heatOnly = false,
    shapeOf,
    work = { left: REACH_WORK },
  }: { heatOnly?: boolean; shapeOf?: (id: string) => Geometry | undefined; work?: Work } = {},
): NearHit<Hit>[] {
  const around = (layerIds: readonly string[], s: number): Hit[] => {
    const layers = layerIds.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none')
    if (!layers.length) return []
    return map.queryRenderedFeatures(
      [
        [point.x - s, point.y - s],
        [point.x + s, point.y + s],
      ],
      { layers },
    )
  }
  const transform = map.transform as { lngLatToCameraDepth?: (lngLat: LngLat, elevation: number) => number } | undefined
  const depthOf = typeof transform?.lngLatToCameraDepth === 'function' ? transform.lngLatToCameraDepth.bind(transform) : null
  const reach = !heatOnly && !map.getTerrain() && depthOf !== null
  /** Drawn: in front of the camera and short of its far limit (clip-space depth -1 to 1). */
  const drawn = (lngLat: { lng: number; lat: number }) => {
    const depth = depthOf!(lngLat as LngLat, 0)
    return depth >= -1 && depth <= 1
  }
  const project: Project = (position) => {
    const lngLat = { lng: position[0]!, lat: position[1]! }
    // On a tilted map a corner of a long line can be behind the camera, where the map would put it mirrored: not measured.
    if (reach && !drawn(lngLat)) return null
    return map.project(lngLat)
  }
  const heat = around(HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX).map((hit) => ({ hit, px: nearPx(hit, point, project) }))
  if (!reach) return heat
  const pins = around(map.getLayersOrder().filter(isPinLayer), PIN_REACH_PX)
  const lines = around([OWN_LINE_LAYER, CREW_TRACK_LAYER], LINE_REACH_PX)
  try {
    const near: Near = { work, ahead: aheadOf(map.getCenter(), map.getBearing()) }
    const found: NearHit<Hit>[] = [...heat, ...pins.map((hit) => ({ hit, px: nearPx(hit, point, project, near) }))]
    if (!lines.length) return found
    // The ground round the finger, for every line and area found: each piece is cut to it before it is put on the
    // screen. None drawn there: nothing within reach is.
    const around = groundAround(map, point, drawn)
    const ground = around?.box ?? null
    const measure = (hit: Hit, geometry: Geometry, box: GroundBox) =>
      nearPx({ layer: hit.layer, properties: hit.properties, geometry }, point, project, { ...near, box, sameSpot: around?.sameSpot })
    // The person's own lines and areas: measured once each, to their own shape as the app drew it (`shapeOf`), never
    // to the map's tile pieces, whose coordinates are then never asked for (working them out is most of the cost of
    // a tap beside many lines).
    const own = new Map<string, { px: number; area: boolean }>()
    const measureOwn = (hit: Hit) => {
      const id = String(hit.properties?.id)
      let known = own.get(id)
      if (!known) {
        const shape = shapeOf?.(id)
        const area = shape ? isPolygon(shape) : isPolygon(hit.geometry)
        let px = Infinity // an area with no known outline has no reach
        if (ground && shape) px = measure(hit, area ? outlineNear(shape, ground, work) : shape, ground)
        else if (ground && !area) px = measure(hit, hit.geometry, ground)
        known = { px, area }
        own.set(id, known)
      }
      return known
    }
    for (const hit of lines) {
      if (hit.layer.id === OWN_LINE_LAYER) found.push({ hit, ...measureOwn(hit) })
      else found.push({ hit, px: ground ? measure(hit, hit.geometry, ground) : Infinity })
    }
    return found
  } catch (error) {
    // Too much beside the finger to measure it all: the reach is given up, and the tap opens what main opens.
    if (error instanceof ReachTooCostly) return heat
    throw error
  }
}

const isPolygon = (geometry: Geometry) => geometry.type === 'Polygon' || geometry.type === 'MultiPolygon'

/**
 * MapView's `shapeOf` for the person's own features: each one's shape as the
 * app draws it (featureGeometry, what featuresToGeoJSON puts in the map's
 * source, holes and all), by its id; nothing for a pin; of two with the same
 * id, the last, as for any look-up by id. The look-up is made once for each
 * list of features (the list is a new one whenever any feature changes), and
 * each feature's shape once (a feature is a new object whenever it changes),
 * so a tap beside many lines costs no copying.
 */
export function ownShapeOf(features: readonly UserFeature[]): (id: string) => Geometry | undefined {
  let byId = BY_ID.get(features)
  if (!byId) {
    byId = new Map(features.map((f) => [f.id, f]))
    BY_ID.set(features, byId)
  }
  const found = byId
  return (id) => {
    const f = found.get(id)
    if (!f || f.kind === 'pin') return undefined
    let shape = SHAPES.get(f)
    if (!shape) {
      shape = featureGeometry(f)
      SHAPES.set(f, shape)
    }
    return shape
  }
}
const BY_ID = new WeakMap<readonly UserFeature[], Map<string, UserFeature>>()
const SHAPES = new WeakMap<UserFeature, Geometry>()

/**
 * How far round the finger the ground is worked out, for lines and areas'
 * outlines: 22 px past a line's drawn edge, for a line up to 16 px wide (its
 * middle within 30 px). A wider one (a file can say so) reaches less far past
 * its edge.
 */
export const GROUND_AROUND_PX = 30

/** How many times an edge of the square is halved to find where the drawn ground stops (to well under a pixel). */
const GROUND_HALVINGS = 20

/**
 * The ground on the flat map (no terrain, so the map's screen-to-ground
 * answer is exact) under the part of a square GROUND_AROUND_PX each way round
 * the finger that is drawn: the box round the ground under its corners that
 * are drawn, and where its edges stop being drawn. A place is drawn when it
 * is in front of the camera and short of its far limit (`drawn`), and the
 * map puts it back on the same pixel. Near the top of a view tilted 70°,
 * the square's upper corners lie past the far limit or above the horizon,
 * where the map's answer is a place far off or behind the camera; they
 * aren't taken, so the box stays round what is drawn near the finger. Null
 * when none of the square is drawn: nothing there is within reach.
 *
 * `sameSpot`: a quarter of a pixel on the ground (Near in tap-target.ts),
 * from the square's bottom edge, the ground in it nearest the camera, where
 * a pixel covers the least ground (across the screen: up it, a tilted map
 * squeezes the ground more), a seventh more for the box's corners beyond
 * the square. Only when both its bottom corners are drawn.
 */
function groundAround(
  map: MlMap,
  point: { x: number; y: number },
  drawn: (lngLat: LngLat) => boolean,
): { box: GroundBox; sameSpot?: { lon: number; lat: number } } | null {
  const s = GROUND_AROUND_PX
  const corners = ([[-s, -s], [s, -s], [s, s], [-s, s]] as const).map(([dx, dy]) => ({ x: point.x + dx, y: point.y + dy }))
  const groundAt = (p: { x: number; y: number }): LngLat | null => {
    const at = map.unproject([p.x, p.y])
    if (!at || !Number.isFinite(at.lng) || !Number.isFinite(at.lat) || !drawn(at)) return null
    const back = map.project(at)
    return Math.hypot(back.x - p.x, back.y - p.y) <= 1 ? at : null
  }
  const under = corners.map(groundAt)
  const ground: LngLat[] = []
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    if (under[i]) ground.push(under[i]!)
    if (!under[i] === !under[j]) continue
    // This edge runs out of what is drawn: where, to a hair.
    let inside = under[i] ? corners[i]! : corners[j]!
    let outside = under[i] ? corners[j]! : corners[i]!
    let last = (under[i] ?? under[j])!
    for (let k = 0; k < GROUND_HALVINGS; k++) {
      const mid = { x: (inside.x + outside.x) / 2, y: (inside.y + outside.y) / 2 }
      const at = groundAt(mid)
      if (at) {
        inside = mid
        last = at
      } else outside = mid
    }
    ground.push(last)
  }
  if (!ground.length) return null
  const box = {
    west: Math.min(...ground.map((g) => g.lng)),
    east: Math.max(...ground.map((g) => g.lng)),
    south: Math.min(...ground.map((g) => g.lat)),
    north: Math.max(...ground.map((g) => g.lat)),
  }
  const [, , right, left] = under
  if (!right || !left) return { box }
  // The bottom edge's length in degrees of longitude (Web Mercator: a degree of latitude there is 1/cos(lat) of one).
  const lat = ((left.lat + right.lat) / 2) * (Math.PI / 180)
  const across = Math.hypot(right.lng - left.lng, (right.lat - left.lat) / Math.cos(lat))
  const lon = (across / (2 * s)) * (0.25 / 1.15)
  return { box, sameSpot: { lon, lat: lon * Math.cos(lat) } }
}
