import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, Map as MlMap } from 'maplibre-gl'
import type { Feature, FeatureCollection } from 'geojson'
import { CREW_PATTERNS } from '../lib/crew/styles'
import { HEAT_SQUARE_ZOOM } from './heat-layers'
import type { DrawnMark, DrawnTrack } from '../lib/crew/session'
import { CREW_PREFIX } from '../lib/crew/ids'
import { PIN_LABEL_OFFSET } from './symbol-images'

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
 * the line first, and a heat mark or a pin beside the finger wins over the
 * band alone (tap-target.ts). On the flat map the track itself is measured
 * from the finger too, so of it and one of the person's lines beside the
 * finger the nearer opens.
 */
export const CREW_LAYERS = ['crew-hit', 'crew-casing', 'crew-line-0', 'crew-line-1', 'crew-line-2', 'crew-start', 'crew-label'] as const
/** The lowest layer of the person's own data (MapView): the Crew layer goes just under it. */
export const CREW_BEFORE = 'uf-fill'
export { CREW_PREFIX, crewShareId, isCrewId } from '../lib/crew/ids'

/**
 * Crew-mates' marks: a source of their own, just under the person's own pins
 * (like the built-in layers), so a crew mark stays in view inside a drawn
 * area and the person's own pin on the same spot is still the one on top.
 * Each is the same symbol an own mark of that type has (`sym-<key>`,
 * symbol-images.ts), in a ring of its person's colour, with their name under
 * it from CREW_LABEL_MIN_ZOOM: plainly someone else's. A plain pin is a dot
 * in their colour. Read-only: a tap opens its sheet (tap-target.ts ranks it
 * with the built-in pins).
 */
export const CREW_MARK_SOURCE = 'crew-marks'
export const CREW_MARK_LAYERS = ['crew-mark-ring', 'crew-mark-pt', 'crew-mark-sym', 'crew-mark-label'] as const
/** The lowest layer of the person's own pins (MapView): crew marks go just under it. */
export const CREW_MARK_BEFORE = 'uf-pts'
/** This person's own danger trees the crew's list says are safe: a small Safe tree beside their pin, over it, under the names. */
export const CREW_OWN_SAFE_SOURCE = 'crew-own-safe'
export const CREW_OWN_SAFE_LAYER = 'crew-own-safe'
const CREW_OWN_SAFE_BEFORE = 'uf-label'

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

/** How wide a crew track is drawn at its widest, its casing: what a tap near one measures to (tap-target.ts). */
export const CREW_TRACK_WIDTH = 7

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
    paint: { 'line-color': '#111111', 'line-width': CREW_TRACK_WIDTH, 'line-opacity': 0.75 },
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

const MARK_SPECS: LayerSpecification[] = [
  // The ring in the person's colour: whose it is, before a word is read.
  {
    id: 'crew-mark-ring',
    type: 'circle',
    source: CREW_MARK_SOURCE,
    paint: {
      // Wider than the symbol's own badge, so the ring shows round it.
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 9, 8, 14, 11, 20],
      'circle-color': '#111111',
      'circle-opacity': 0.55,
      'circle-stroke-width': 3,
      'circle-stroke-color': ['get', 'color'],
    },
  },
  // A plain pin: a dot in their colour…
  {
    id: 'crew-mark-pt',
    type: 'circle',
    source: CREW_MARK_SOURCE,
    filter: ['==', ['get', 'symbol'], ''],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 8, 5.5, 11, 7],
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff',
    },
  },
  // …its symbol otherwise, the same picture as an own mark of that type.
  {
    id: 'crew-mark-sym',
    type: 'symbol',
    source: CREW_MARK_SOURCE,
    filter: ['!=', ['get', 'symbol'], ''],
    layout: {
      'icon-image': ['concat', 'sym-', ['get', 'symbol']],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.42, 8, 0.7, 11, 1],
      'icon-allow-overlap': true,
    },
  },
  {
    id: 'crew-mark-label',
    type: 'symbol',
    source: CREW_MARK_SOURCE,
    minzoom: CREW_LABEL_MIN_ZOOM,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-offset': PIN_LABEL_OFFSET,
      'text-anchor': 'top',
      'text-max-width': 9,
      'text-optional': true,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.8 },
  },
]

/** What a crew mark is drawn as: a safe tree once the crew's list says a danger tree is safe (session.ts, shownAs), else its type. */
const drawnShownAs = (type: string, shownAs: string | undefined) => shownAs || type

/** Crew-mates' marks: a point each, with its symbol, its person's colour and name. */
export function crewMarksGeoJSON(marks: readonly DrawnMark[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: marks.map(({ item, mark, style, shownAs }): Feature => ({
      type: 'Feature',
      // The name as map text from the cleaned label (bridge.ts), never markup.
      // A mark that came with no name: said so, never an empty space.
      properties: { id: `${CREW_PREFIX}${item.id}`, symbol: drawnShownAs(mark.type, shownAs), color: style.color, label: item.by.noName ? 'No name given' : item.by.label },
      geometry: { type: 'Point', coordinates: mark.position },
    })),
  }
}

const OWN_SAFE_SPEC: LayerSpecification = {
  id: CREW_OWN_SAFE_LAYER,
  type: 'symbol',
  source: CREW_OWN_SAFE_SOURCE,
  layout: {
    'icon-image': 'sym-safe-tree',
    'icon-size': 0.55,
    // Up and to the right of the pin, so the pin itself still shows.
    'icon-offset': [26, -26],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  },
}

/** Own danger trees marked safe by the crew: a point each, where the pin is. */
export function ownSafeGeoJSON(own: ReadonlyArray<{ id: string; position: [number, number] }>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: own.map(({ id, position }): Feature => ({ type: 'Feature', properties: { id }, geometry: { type: 'Point', coordinates: position } })),
  }
}

function drawOwnSafe(map: MlMap, own: ReadonlyArray<{ id: string; position: [number, number] }>): boolean {
  try {
    const source = map.getSource(CREW_OWN_SAFE_SOURCE) as GeoJSONSource | undefined
    if (!source && !own.length) return true
    if (!map.getLayer(CREW_OWN_SAFE_BEFORE)) return false
    const data = ownSafeGeoJSON(own)
    if (source) source.setData(data)
    else map.addSource(CREW_OWN_SAFE_SOURCE, { type: 'geojson', data })
    if (!map.getLayer(CREW_OWN_SAFE_LAYER)) map.addLayer(OWN_SAFE_SPEC, CREW_OWN_SAFE_BEFORE)
    return true
  } catch {
    return false
  }
}

/** Draw these marks (an empty list clears them). False when the map can't take them yet. */
export function drawCrewMarks(map: MlMap, marks: readonly DrawnMark[]): boolean {
  try {
    const source = map.getSource(CREW_MARK_SOURCE) as GeoJSONSource | undefined
    if (!source && !marks.length) return true
    if (!map.getLayer(CREW_MARK_BEFORE)) return false
    const data = crewMarksGeoJSON(marks)
    if (source) source.setData(data)
    else map.addSource(CREW_MARK_SOURCE, { type: 'geojson', data })
    for (const layer of MARK_SPECS) if (!map.getLayer(layer.id)) map.addLayer(layer, CREW_MARK_BEFORE)
    return true
  } catch {
    return false
  }
}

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
export function drawCrewWhenReady(
  map: MlMap,
  tracks: readonly DrawnTrack[],
  marks: readonly DrawnMark[] = [],
  ownSafe: ReadonlyArray<{ id: string; position: [number, number] }> = [],
): () => void {
  const draw = () => {
    const a = drawCrew(map, tracks)
    const b = drawCrewMarks(map, marks)
    const c = drawOwnSafe(map, ownSafe)
    return a && b && c
  }
  if (draw()) return () => {}
  const stop = () => {
    map.off('load', retry)
    map.off('styledata', retry)
  }
  function retry() {
    if (draw()) stop()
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
    for (const id of [...CREW_MARK_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id)
    if (map.getSource(CREW_MARK_SOURCE)) map.removeSource(CREW_MARK_SOURCE)
    if (map.getLayer(CREW_OWN_SAFE_LAYER)) map.removeLayer(CREW_OWN_SAFE_LAYER)
    if (map.getSource(CREW_OWN_SAFE_SOURCE)) map.removeSource(CREW_OWN_SAFE_SOURCE)
  } catch {
    // Map already gone.
  }
}
