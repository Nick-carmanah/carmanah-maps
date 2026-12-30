import type { LngLat, Map as MlMap } from 'maplibre-gl'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from './heat-layers'
import {
  CREW_TRACK_LAYER,
  isPinLayer,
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
 * what opens): heat marks within HEAT_TAP_SLOP_PX; and on the flat map, pins
 * whose drawn mark is within PIN_REACH_PX, and the person's own lines and
 * areas' edges, and crew-mates' tracks, within LINE_REACH_PX. Up to three
 * small square queries, only on a tap that has nothing a finger aims at right
 * under it; nothing is drawn, so there is no layer to hide, print or list,
 * and nothing more for the map to do while it pans. Hidden layers are not
 * asked.
 *
 * Heat only, as before lines and pins had a reach (a tap opens what is right
 * under the finger, or a heat mark beside it):
 *  - while a route is being planned (`heatOnly`): the tap adds a route point;
 *  - with 3D terrain on: the map drapes lines over hills, and a line behind a
 *    ridge can sit beside the finger on the screen while hidden; telling
 *    which is which needs more than the map says, so in 3D only what the
 *    finger is on opens, as it always has;
 *  - should the installed MapLibre lose the camera depth this reads (see
 *    test/tap-near.test.ts): no line is measured where it may land mirrored.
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
  return found.map((hit) => ({ hit, px: nearPx(hit, point, project) }))
}
