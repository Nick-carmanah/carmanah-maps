import type { LngLat, Map as MlMap } from 'maplibre-gl'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from './heat-layers'
import {
  CREW_TRACK_LAYER,
  DRAPE_STEP_PX,
  isPinReachLayer,
  LINE_REACH_PX,
  nearPx,
  OWN_LINE_LAYER,
  PIN_REACH_PX,
  type NearHit,
  type Project,
} from './tap-target'

export type Hit = ReturnType<MlMap['queryRenderedFeatures']>[number]

/**
 * What is a finger's width from a tap, and how far (tap-target.ts decides
 * what opens): heat marks within HEAT_TAP_SLOP_PX; pins (and the safe tree
 * beside a pin) within PIN_REACH_PX; the person's own lines and areas' edges,
 * and crew-mates' tracks, within LINE_REACH_PX. Three small square queries,
 * only on a tap that has nothing a finger aims at right under it; nothing is
 * drawn, so there is no layer to hide, print or list, and nothing more for
 * the map to do while it pans. Hidden layers are not asked.
 */
export function nearTap(map: MlMap, point: { x: number; y: number }): NearHit<Hit>[] {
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
  const draped = !!map.getTerrain()
  const project: Project = (position) => {
    const lngLat = { lng: position[0]!, lat: position[1]! }
    // A place behind the camera (a steep pitch, up close) would land mirrored on the screen: not measured.
    const elevation = draped ? (map.queryTerrainElevation(lngLat) ?? 0) : 0
    const depth = map.transform.lngLatToCameraDepth(lngLat as LngLat, elevation)
    if (!(depth >= -1 && depth <= 1)) return null
    return map.project(lngLat)
  }
  const found = [
    ...around(HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX),
    ...around(map.getLayersOrder().filter(isPinReachLayer), PIN_REACH_PX),
    ...around([OWN_LINE_LAYER, CREW_TRACK_LAYER], LINE_REACH_PX),
  ]
  return found.map((hit) => ({ hit, px: nearPx(hit, point, project, draped ? DRAPE_STEP_PX : undefined) }))
}
