import type { LngLat, Map as MlMap } from 'maplibre-gl'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from './heat-layers'
import {
  CREW_TRACK_LAYER,
  DRAPE_STEP_PX,
  isPinLayer,
  LINE_REACH_PX,
  measureNear,
  mercatorY,
  OWN_LINE_LAYER,
  PIN_REACH_PX,
  type GroundBox,
  type NearHit,
  type Project,
} from './tap-target'
import type { Position } from 'geojson'

export type Hit = ReturnType<MlMap['queryRenderedFeatures']>[number]

/**
 * How far round the finger, on the screen, the ground is worked out (the
 * region nearPx cuts lines to): wider than any reach (22 px past a line's
 * edge, plus up to 4 px of its half width), so a line drawn within reach
 * always lies on the ground inside it, even where the map's own
 * screen-to-ground answer is off by up to about 18 px (3D terrain: 11 px
 * seen); and an eighth wider again on the ground.
 */
export const GROUND_AROUND_PX = 44
/**
 * At most this many places a tap are put on the screen (each one costs the
 * map, with 3D terrain on, about 0.1 ms on a laptop, more on a phone). The
 * ground region and measuring nearest first keep a tap to a few dozen; past
 * this, nothing more is measured, and what is left, the furthest, counts as
 * out of reach.
 */
export const MOST_PLACES_PER_TAP = 150

/**
 * What is a finger's width from a tap, and how far (tap-target.ts decides
 * what opens): heat marks within HEAT_TAP_SLOP_PX; pins whose drawn mark is
 * within PIN_REACH_PX; the person's own lines and areas' edges, and
 * crew-mates' tracks, within LINE_REACH_PX. Up to three small square queries,
 * only on a tap that has nothing a finger aims at right under it; nothing is
 * drawn, so there is no layer to hide, print or list, and nothing more for
 * the map to do while it pans. Hidden layers are not asked. `heatOnly`
 * (planning a route): only heat, as before lines and pins had a reach.
 */
export function nearTap(map: MlMap, point: { x: number; y: number }, { heatOnly = false } = {}): NearHit<Hit>[] {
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
  const found = [
    ...around(HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX),
    ...(heatOnly
      ? []
      : [...around(map.getLayersOrder().filter(isPinLayer), PIN_REACH_PX), ...around([OWN_LINE_LAYER, CREW_TRACK_LAYER], LINE_REACH_PX)]),
  ]
  if (!found.length) return []
  const draped = !!map.getTerrain()
  const { region, guess } = groundAround(map, point)
  // Each place once (a line's corners are shared by its pieces), its height looked up once, and no more than
  // MOST_PLACES_PER_TAP of them.
  const placed = new Map<string, { x: number; y: number } | null>()
  const project: Project = (position) => {
    const key = `${position[0]},${position[1]}`
    const known = placed.get(key)
    if (known !== undefined) return known
    if (placed.size >= MOST_PLACES_PER_TAP) return null
    const lngLat = { lng: position[0]!, lat: position[1]! }
    // A place behind the camera (a steep pitch, up close) would land mirrored on the screen: not measured.
    // Its depth is worked out at its height on the terrain, as the map draws it.
    const elevation = draped ? (map.queryTerrainElevation(lngLat) ?? 0) : 0
    const depth = map.transform.lngLatToCameraDepth(lngLat as LngLat, elevation)
    const at = depth >= -1 && depth <= 1 ? map.project(lngLat) : null
    placed.set(key, at)
    return at
  }
  return measureNear(found, point, project, { drapeStepPx: draped ? DRAPE_STEP_PX : undefined, region, guess })
}

/**
 * The ground under the finger's neighbourhood (GROUND_AROUND_PX each way), an
 * eighth wider each way; and a guess at where a place near the finger is on
 * the screen, from where the map puts the ground under the finger and
 * beside it (as if the ground there were flat), to measure what is nearest
 * first. Neither when the map can't say (above the horizon): then every line
 * found is measured as it comes, up to the cap.
 */
function groundAround(map: MlMap, point: { x: number; y: number }): { region?: GroundBox; guess?: (position: Position) => { x: number; y: number } } {
  const s = GROUND_AROUND_PX
  const ground: { lng: number; lat: number }[] = []
  for (const [dx, dy] of [[0, 0], [s, 0], [0, s], [-s, -s], [s, -s], [s, s], [-s, s]] as const) {
    const at = map.unproject([point.x + dx, point.y + dy])
    if (!at || !Number.isFinite(at.lng) || !Number.isFinite(at.lat)) return {}
    ground.push(at)
  }
  const lngs = ground.map((g) => g.lng)
  const lats = ground.map((g) => g.lat)
  const [west, east, south, north] = [Math.min(...lngs), Math.max(...lngs), Math.min(...lats), Math.max(...lats)]
  const padX = (east - west) / 8
  const padY = (north - south) / 8
  const region = { west: west - padX, east: east + padX, south: south - padY, north: north + padY }
  // Ground (longitude, Web Mercator y) to screen, as a flat plane through the ground under the finger.
  const [g, r, d] = ground.map((p) => [p.lng, mercatorY(p.lat)] as const)
  const rx = r![0] - g![0]
  const ry = r![1] - g![1]
  const ux = d![0] - g![0]
  const uy = d![1] - g![1]
  const det = rx * uy - ux * ry
  if (!Number.isFinite(det) || det === 0) return { region }
  const guess = (position: Position) => {
    const x = position[0]! - g![0]
    const y = mercatorY(position[1]!) - g![1]
    return { x: point.x + (s * (uy * x - ux * y)) / det, y: point.y + (s * (rx * y - ry * x)) / det }
  }
  return { region, guess }
}
