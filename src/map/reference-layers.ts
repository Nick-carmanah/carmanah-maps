import type { GeoJSONSource, LayerSpecification, Map as MlMap } from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { displaySymbol } from '../lib/avenza-icons'
import type { ReferenceFeature } from '../lib/reference-layers'

/**
 * Built-in (reference) layers on the map (src/lib/reference-layers.ts): their
 * own GeoJSON source and layers, apart from My Data's, drawn just under it so
 * the crew's own pins stay on top.
 *
 * Pins show at every zoom, smaller when zoomed out; names only from
 * REFERENCE_LABEL_MIN_ZOOM, so the province view isn't a wall of labels.
 * Symbols are the images MapView registers for My Data (`sym-<key>`).
 *
 * MapView's tap handler opens anything on a layer whose id starts with `ref-`
 * and skips ids ending in `-label`, like My Data's `uf-` layers.
 */

export const REFERENCE_SOURCE = 'reference'
export const REFERENCE_LAYERS = ['ref-pts', 'ref-sym', 'ref-label'] as const
/** The pin layers (not the names): what a tap can land on. */
export const REFERENCE_PIN_LAYERS = ['ref-pts', 'ref-sym'] as const
export const REFERENCE_LABEL_MIN_ZOOM = 9

/** My Data's lowest layer (MapView): built-in layers go under it. */
const ABOVE = 'uf-fill'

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
      'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 8, 0.8, 11, 1],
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
      'text-offset': [0, 1.2],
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
      properties: { id: f.id, name: f.name, symbol: displaySymbol(f) ?? '', color: f.color },
      geometry: { type: 'Point', coordinates: f.coordinates },
    })),
  }
}

/** Draw these pins (an empty list clears them). False while the style is still loading. */
export function drawReference(map: MlMap, features: ReferenceFeature[]): boolean {
  const data = referenceGeoJSON(features)
  try {
    const source = map.getSource(REFERENCE_SOURCE) as GeoJSONSource | undefined
    if (source) source.setData(data)
    else if (!features.length) return true
    else map.addSource(REFERENCE_SOURCE, { type: 'geojson', data })
    const before = map.getLayer(ABOVE) ? ABOVE : undefined
    for (const layer of LAYER_SPECS) if (!map.getLayer(layer.id)) map.addLayer(layer, before)
    return true
  } catch {
    return false
  }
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
