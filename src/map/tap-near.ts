import type { LngLat, Map as MlMap } from 'maplibre-gl'
import type { Geometry } from 'geojson'
import { featureGeometry, type UserFeature } from '../lib/features'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from './heat-layers'
import {
  CREW_TRACK_LAYER,
  isPinLayer,
  LINE_REACH_PX,
  groundBoxOf,
  nearPx,
  outlineNear,
  OWN_LINE_LAYER,
  PIN_REACH_PX,
  type GroundBox,
  type NearHit,
  type Project,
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
 *    test/tap-near.test.ts): no line is measured where it may land mirrored.
 *
 * The person's own lines and areas are measured to their own shapes as the
 * app drew them (`shapeOf`, by id: ownShapeOf), never to the tile pieces the
 * map gives: an area cut to tiles gains edges across its gaps that are never
 * drawn (outlineNear in tap-target.ts), and working out a piece's coordinates
 * is most of the cost of a tap beside many lines. Each is cut to the ground
 * round the finger first. An area whose outline isn't known has no reach (a
 * tap right on its edge or inside it still opens it).
 *
 * The work grows with the corners that lie near the finger, nothing more:
 * only the parts of lines and outlines on the ground round the finger are put
 * on the screen. Measured on a laptop with everything beside the finger (not
 * under it), the map flat and tilted 60°, median, with the CPU 6× slower in
 * brackets: 5,000 pins round the finger 3 to 10 ms (13 to 47); 2,000 lines
 * of 100 corners meeting beside it 25 to 28 ms (147 to 171: about 40 of it
 * the map's own search, the rest the 90,000 corners that do lie within 30 px
 * of the finger); a 100,000-point tangle at zoom 18 3 to 6 ms (16); a
 * 100,000-point track at zoom 8 1 to 7 ms (3 to 37); five areas of 40,000
 * corners 3 to 5 ms (14 to 23); a 50,000-corner area at zoom 8 6 to 9 ms
 * (29 to 41).
 */
export function nearTap(
  map: MlMap,
  point: { x: number; y: number },
  { heatOnly = false, shapeOf }: { heatOnly?: boolean; shapeOf?: (id: string) => Geometry | undefined } = {},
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
  const found = [
    ...around(HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX),
    ...(reach
      ? [...around(map.getLayersOrder().filter(isPinLayer), PIN_REACH_PX), ...around([OWN_LINE_LAYER, CREW_TRACK_LAYER], LINE_REACH_PX)]
      : []),
  ]
  const project: Project = (position) => {
    const lngLat = { lng: position[0]!, lat: position[1]! }
    // On a tilted map a corner of a long line can be behind the camera, where the map would put it mirrored: not measured.
    if (reach) {
      const depth = depthOf!(lngLat as LngLat, 0)
      if (!(depth >= -1 && depth <= 1)) return null
    }
    return map.project(lngLat)
  }
  // The ground round the finger, for every line and area found: each piece is cut to it before it is put on the screen.
  const isLine = (hit: Hit) => hit.layer.id === OWN_LINE_LAYER || hit.layer.id === CREW_TRACK_LAYER
  const ground = found.some(isLine) ? groundAround(map, point) : undefined
  // The person's own lines and areas: measured once each, to their own shape as the app drew it (`shapeOf`), never
  // to the map's tile pieces, whose coordinates are then never asked for (working them out is most of the cost of
  // a tap beside many lines).
  const own = new Map<string, { px: number; area: boolean }>()
  const measureOwn = (hit: Hit) => {
    const id = String(hit.properties?.id)
    let known = own.get(id)
    if (!known) {
      const shape = shapeOf?.(id)
      const area = shape ? shape.type === 'Polygon' || shape.type === 'MultiPolygon' : isPolygon(hit.geometry)
      const as = (geometry: Geometry, box: GroundBox | undefined) => nearPx({ layer: hit.layer, properties: hit.properties, geometry }, point, project, box)
      let px: number
      if (!shape) px = area ? Infinity : as(hit.geometry, ground) // an area with no known outline has no reach
      else if (!area) px = as(shape, ground)
      else {
        // An area's outline: its sides on the ground round the finger, or near where the map found pieces of it.
        const near = ground ?? groundBoxOf(found.filter((h) => h.layer.id === OWN_LINE_LAYER && String(h.properties?.id) === id).map((h) => h.geometry))
        px = as(outlineNear(shape, near), near)
      }
      known = { px, area }
      own.set(id, known)
    }
    return known
  }
  return found.map((hit) => {
    if (hit.layer.id !== OWN_LINE_LAYER) return { hit, px: nearPx(hit, point, project, isLine(hit) ? ground : undefined) }
    const { px, area } = measureOwn(hit)
    return { hit, px, area }
  })
}

const isPolygon = (geometry: Geometry) => geometry.type === 'Polygon' || geometry.type === 'MultiPolygon'

/**
 * MapView's `shapeOf` for the person's own features: each one's shape as the
 * app draws it (featureGeometry, what featuresToGeoJSON puts in the map's
 * source), by its id; nothing for a pin. The look-up by id is made once for
 * each list of features, and each feature's shape once (a feature is a new
 * object whenever it changes), so a tap beside many lines costs no copying.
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
 * outlines: past any reach (22 px past a line's edge, plus up to 4 px of its
 * half width), so the square holds every place drawn within reach.
 */
export const GROUND_AROUND_PX = 30

/**
 * The ground under the finger's neighbourhood, on the flat map (no terrain,
 * so the map's screen-to-ground answer is exact): the box round the ground
 * under the corners of a square GROUND_AROUND_PX each way, which holds every
 * place drawn within reach of the finger. Undefined where the map's answer
 * doesn't come back to the same pixel (near the horizon): then the pieces'
 * own box is used.
 */
function groundAround(map: MlMap, point: { x: number; y: number }): GroundBox | undefined {
  const s = GROUND_AROUND_PX
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const [dx, dy] of [[-s, -s], [s, -s], [s, s], [-s, s]] as const) {
    const at = map.unproject([point.x + dx, point.y + dy])
    if (!at || !Number.isFinite(at.lng) || !Number.isFinite(at.lat)) return undefined
    const back = map.project(at)
    if (Math.hypot(back.x - point.x - dx, back.y - point.y - dy) > 1) return undefined
    west = Math.min(west, at.lng)
    east = Math.max(east, at.lng)
    south = Math.min(south, at.lat)
    north = Math.max(north, at.lat)
  }
  return { west, south, east, north }
}
