import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MlMap } from 'maplibre-gl'
import type { Feature, FeatureCollection } from 'geojson'
import { CREW_PATTERNS } from '../lib/crew/styles'
import { HEAT_SQUARE_ZOOM } from './heat-layers'
import type { DrawnTrack } from '../lib/crew/session'
import { CREW_PREFIX } from '../lib/crew/ids'

/**
 * The Crew layer on the map: crew-mates' shared tracks (src/lib/crew), on a
 * source and layers of their own, apart from My Data's, like the built-in
 * layers (reference-layers.ts).
 *
 * Where it sits: under everything of the person's own (their areas, lines,
 * pins and the track being recorded), above the base map, opened maps, live
 * fires and the grid. A crew track is read-only: a tap on it opens its
 * read-only sheet when nothing else that opens is under the finger but a
 * fire's perimeter (tap-target.ts).
 *
 * Never colour alone: each person also has a line pattern (solid, dashed,
 * dotted), and where each track starts is a dot in their colour with their
 * name beside it. (Not along the line: a walked track turns too tightly for
 * the map to fit words along it, and they would mostly not show.) The words
 * are drawn as map text from the cleaned label (bridge.ts), never as markup.
 */

export const CREW_SOURCE = 'crew'
/** The name, and the dot where a track starts, show from this zoom in: further out heat marks are round dots too (src/map/heat-layers.ts). */
export const CREW_LABEL_MIN_ZOOM = HEAT_SQUARE_ZOOM
export const CREW_START_MIN_ZOOM = CREW_LABEL_MIN_ZOOM
/**
 * Bottom to top. `crew-hit` is a wide, unseen line under the rest: a finger in
 * a glove near a track still opens it, while a finger on the drawn line finds
 * the line first, and a heat mark beside the finger wins over the band alone
 * (tap-target.ts).
 */
export const CREW_LAYERS = ['crew-hit', 'crew-casing', 'crew-line-0', 'crew-line-1', 'crew-line-2', 'crew-start', 'crew-label'] as const
/** The lowest layer of the person's own data (MapView): the Crew layer goes just under it. */
export const CREW_BEFORE = 'uf-fill'
export { CREW_PREFIX, crewShareId, isCrewId } from '../lib/crew/ids'

/** The tracks' lines; the start points are the only points in the source. */
const LINES = (): ExpressionSpecification => ['!=', ['geometry-type'], 'Point']
const STARTS = (): ExpressionSpecification => ['==', ['geometry-type'], 'Point']

const lineLayer = (pattern: 0 | 1 | 2): LayerSpecification => ({
  id: `crew-line-${pattern}`,
  type: 'line',
  source: CREW_SOURCE,
  filter: ['all', LINES(), ['==', ['get', 'pattern'], pattern]],
  layout: { 'line-cap': pattern === 2 ? 'round' : 'butt', 'line-join': 'round' },
  paint: {
    'line-color': ['get', 'color'],
    'line-width': 3.5,
    ...(CREW_PATTERNS[pattern] ? { 'line-dasharray': [...CREW_PATTERNS[pattern]!] } : {}),
  },
})

const LAYER_SPECS: LayerSpecification[] = [
  {
    id: 'crew-hit',
    type: 'line',
    source: CREW_SOURCE,
    filter: LINES(),
    paint: { 'line-color': '#000000', 'line-width': 22, 'line-opacity': 0 },
  },
  {
    id: 'crew-casing',
    type: 'line',
    source: CREW_SOURCE,
    filter: LINES(),
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#111111', 'line-width': 7, 'line-opacity': 0.75 },
  },
  lineLayer(0),
  lineLayer(1),
  lineLayer(2),
  // Where each track starts: a dot in the person's colour…
  {
    id: 'crew-start',
    type: 'circle',
    source: CREW_SOURCE,
    filter: STARTS(),
    minzoom: CREW_START_MIN_ZOOM,
    paint: { 'circle-radius': 6, 'circle-color': ['get', 'color'], 'circle-stroke-width': 2.5, 'circle-stroke-color': '#111111' },
  },
  // …with their name beside it.
  {
    id: 'crew-label',
    type: 'symbol',
    source: CREW_SOURCE,
    filter: STARTS(),
    minzoom: CREW_LABEL_MIN_ZOOM,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 13,
      'text-anchor': 'left',
      'text-offset': [0.9, 0],
      'text-max-width': 12,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.8 },
  },
]

/** Each track's line, then a point where it starts carrying the person's name. */
export function crewGeoJSON(tracks: readonly DrawnTrack[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: tracks.flatMap(({ item, track, style }): Feature[] => {
      // "<name>’s track": a name alone would read as a pin's ("SAFETY ZONE").
      const properties = { id: `${CREW_PREFIX}${item.id}`, label: `${item.by.label}’s track`, color: style.color, pattern: style.pattern }
      return [
        {
          type: 'Feature',
          properties,
          geometry:
            track.legs.length === 1
              ? { type: 'LineString', coordinates: track.legs[0] }
              : { type: 'MultiLineString', coordinates: track.legs },
        },
        { type: 'Feature', properties, geometry: { type: 'Point', coordinates: track.legs[0][0] } },
      ]
    }),
  }
}

/**
 * Draw these tracks (an empty list clears them). False when the map can't
 * take them yet (My Data's layers aren't there to go under): try again.
 */
export function drawCrew(map: MlMap, tracks: readonly DrawnTrack[]): boolean {
  try {
    const source = map.getSource(CREW_SOURCE) as GeoJSONSource | undefined
    if (!source && !tracks.length) return true
    if (!map.getLayer(CREW_BEFORE)) return false
    const data = crewGeoJSON(tracks)
    if (source) source.setData(data)
    else map.addSource(CREW_SOURCE, { type: 'geojson', data })
    for (const layer of LAYER_SPECS) if (!map.getLayer(layer.id)) map.addLayer(layer, CREW_BEFORE)
    return true
  } catch {
    return false
  }
}

/** Draw now, or as soon as the map can take them. Returns a function that stops waiting. */
export function drawCrewWhenReady(map: MlMap, tracks: readonly DrawnTrack[]): () => void {
  if (drawCrew(map, tracks)) return () => {}
  const stop = () => {
    map.off('load', retry)
    map.off('styledata', retry)
  }
  function retry() {
    if (drawCrew(map, tracks)) stop()
  }
  map.on('load', retry)
  map.on('styledata', retry)
  return stop
}

/** Take the layers off (the map is going, or sharing went away). */
export function removeCrew(map: MlMap): void {
  try {
    for (const id of [...CREW_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id)
    if (map.getSource(CREW_SOURCE)) map.removeSource(CREW_SOURCE)
  } catch {
    // Map already gone.
  }
}
