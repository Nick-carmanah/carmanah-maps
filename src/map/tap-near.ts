import type { LngLat, Map as MlMap } from 'maplibre-gl'
import type { Geometry } from 'geojson'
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
 * One of the person's areas is measured to its whole outline as the app
 * drew it (`shapeOf`, by its id: outlineNear in tap-target.ts says why), never
 * to the tile pieces the map gives, and only its sides on the ground round
 * the finger; an area whose outline isn't known has no reach (a tap right on
 * its edge or inside it still opens it).
 *
 * The work grows with the corners found near the finger, nothing more
 * (an area: the corners of its outline on the ground round the finger).
 * Measured on a laptop, the map flat or tilted 60°, median, with the CPU 6×
 * slower in brackets: 5,000 pins round the finger 3 to 5 ms (16 to 29);
 * 2,000 lines of 100 points meeting there about 1 ms (5 to 6); a
 * 100,000-point tangle at zoom 18 4 ms (22 to 24); a 100,000-point track at
 * zoom 8 1 to 3 ms (3 to 6); a 50,000-corner area at zoom 8 9 to 12 ms
 * (33 to 39). The worst seen in review: 25 ms (160).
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
  // The person's areas: the pieces the map found of each, then each measured once, to its whole outline.
  const isOwnArea = (hit: Hit) => hit.layer.id === OWN_LINE_LAYER && (hit.geometry.type === 'Polygon' || hit.geometry.type === 'MultiPolygon')
  const pieces = new Map<string, Geometry[]>()
  for (const hit of found) {
    if (!isOwnArea(hit)) continue
    const id = String(hit.properties?.id)
    pieces.set(id, [...(pieces.get(id) ?? []), hit.geometry])
  }
  const areaPx = new Map<string, number>()
  const ground = pieces.size ? groundAround(map, point) : undefined
  const measureArea = (hit: Hit) => {
    const id = String(hit.properties?.id)
    let px = areaPx.get(id)
    if (px === undefined) {
      const shape = shapeOf?.(id)
      const near = ground ?? groundBoxOf(pieces.get(id)!)
      px = shape ? nearPx({ layer: hit.layer, properties: hit.properties, geometry: outlineNear(shape, near) }, point, project) : Infinity
      areaPx.set(id, px)
    }
    return px
  }
  return found.map((hit) => ({ hit, px: isOwnArea(hit) ? measureArea(hit) : nearPx(hit, point, project) }))
}

/** How far round the finger the ground is worked out for an area's outline: past any reach (22 px, plus half a wide line). */
const GROUND_AROUND_PX = 30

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
  const padX = (east - west) / 10
  const padY = (north - south) / 10
  return { west: west - padX, south: south - padY, east: east + padX, north: north + padY }
}
