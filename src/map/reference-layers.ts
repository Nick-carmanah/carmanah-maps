import type { GeoJSONSource, LayerSpecification, Map as MlMap } from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { displaySymbol } from '../lib/avenza-icons'
import { mapLabel } from '../lib/features'
import type { ReferenceFeature } from '../lib/reference-layers'
import { PIN_LABEL_OFFSET } from './symbol-images'

/**
 * Built-in (reference) layers on the map (src/lib/reference-layers.ts): their
 * own GeoJSON source and layers, apart from My Data's.
 *
 * Where they sit in the stack: just under the person's own pins, and above
 * everything else a pin could be lost under (their areas and lines, live fire
 * perimeters, the UTM grid, opened GeoPDFs). So a built-in pin stays in view
 * inside a drawn area or on an opened map, and one of the person's own pins
 * on the same spot is still the one on top. Which of them a tap opens is
 * decided by tap-target.ts, in the same order.
 *
 * Pins show at every zoom, smaller when zoomed out; names only from
 * REFERENCE_LABEL_MIN_ZOOM, so the province view isn't a wall of labels.
 * Symbols are the images MapView serves for My Data (`sym-<key>`, symbol-images.ts).
 */

export const REFERENCE_SOURCE = 'reference'
export const REFERENCE_LAYERS = ['ref-pts', 'ref-sym', 'ref-label'] as const
/** The pin layers (not the names): what a tap can land on. */
export const REFERENCE_PIN_LAYERS = ['ref-pts', 'ref-sym'] as const
export const REFERENCE_LABEL_MIN_ZOOM = 9

/** The lowest layer of the person's own pins (MapView): built-in layers go just under it. */
export const REFERENCE_BEFORE = 'uf-pts'

const LAYER_SPECS: LayerSpecification[] = [
  // A plain dot for a pin with no symbol…
  {
    id: 'ref-pts',
    type: 'circle',
    source: REFERENCE_SOURCE,
    filter: ['==', ['get', 'symbol'], ''],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 8, 5.5, 11, 7],
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff',
    },
  },
  // …its symbol otherwise.
  {
    id: 'ref-sym',
    type: 'symbol',
    source: REFERENCE_SOURCE,
    filter: ['!=', ['get', 'symbol'], ''],
    layout: {
      'icon-image': ['concat', 'sym-', ['get', 'symbol']],
      // Small when the whole province is in view, full size (symbol-images.ts) close in.
      'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.42, 8, 0.7, 11, 1],
      'icon-allow-overlap': true,
    },
  },
  {
    id: 'ref-label',
    type: 'symbol',
    source: REFERENCE_SOURCE,
    minzoom: REFERENCE_LABEL_MIN_ZOOM,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-offset': PIN_LABEL_OFFSET,
      'text-anchor': 'top',
      'text-max-width': 9,
      'text-optional': true,
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 1.5,
    },
  },
]

export function referenceGeoJSON(features: ReferenceFeature[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => ({
      type: 'Feature',
      // The index's symbol if it gave one, else the file's own: Avenza's
      // first-aid icon draws as our medical symbol (avenza-icons.ts).
      properties: { id: f.id, name: mapLabel(f.name), symbol: displaySymbol(f) ?? '', color: f.color },
      geometry: { type: 'Point', coordinates: f.coordinates },
    })),
  }
}

/**
 * Draw these pins (an empty list clears them). False when the map can't take
 * them yet, and then nothing was added: try again (drawReferenceWhenReady).
 *
 * The map can't take them until MapView has added My Data's layers, which it
 * does when the map's `load` fires. A map accepts sources and layers as soon
 * as its style is parsed, well before that, and the packs are read in tens of
 * milliseconds: layers added then would end up UNDER everything MapView adds
 * later. So nothing is added until the layer they go under is there.
 */
export function drawReference(map: MlMap, features: ReferenceFeature[]): boolean {
  try {
    const source = map.getSource(REFERENCE_SOURCE) as GeoJSONSource | undefined
    if (!source && !features.length) return true
    if (!map.getLayer(REFERENCE_BEFORE)) return false
    const data = referenceGeoJSON(features)
    if (source) source.setData(data)
    else map.addSource(REFERENCE_SOURCE, { type: 'geojson', data })
    for (const layer of LAYER_SPECS) if (!map.getLayer(layer.id)) map.addLayer(layer, REFERENCE_BEFORE)
    return true
  } catch {
    return false
  }
}

/**
 * Draw these pins now, or as soon as the map can take them: on its `load`,
 * or at any later change to its layers. Returns a function that stops waiting
 * (call it before drawing a newer list, and when the map goes).
 */
export function drawReferenceWhenReady(map: MlMap, features: ReferenceFeature[]): () => void {
  if (drawReference(map, features)) return () => {}
  const stop = () => {
    map.off('load', retry)
    map.off('styledata', retry)
  }
  function retry() {
    if (drawReference(map, features)) stop()
  }
  map.on('load', retry)
  map.on('styledata', retry)
  return stop
}

/** Take the layers off (the map is going). */
export function removeReference(map: MlMap): void {
  try {
    for (const id of [...REFERENCE_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id)
    if (map.getSource(REFERENCE_SOURCE)) map.removeSource(REFERENCE_SOURCE)
  } catch {
    // Map already gone.
  }
}
