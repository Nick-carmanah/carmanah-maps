import type { ExpressionSpecification, LayerSpecification, Map as MlMap, RequestParameters } from 'maplibre-gl'
import { contourClient, contourClientMade, type ContourClient } from '../lib/contours/client'
import type { TileId } from '../lib/contours/grid'
import { CONTOUR_LAYER, ELE, HEAVY } from '../lib/contours/mvt'
import { CONTOUR_MAX_ZOOM, CONTOUR_MIN_ZOOM, type HeightUnit } from '../lib/contours/steps'
import { packRegistry } from '../lib/packs/registry'
import { TERRAIN_CREDIT } from './basemap'

/**
 * Contour lines on the map (docs/contour-lines.md).
 *
 * The lines are made on the phone from the terrain tiles the map already
 * uses for hill shading, heights and 3D (src/lib/contours/), and handed to
 * MapLibre as ordinary vector tiles through the `carmanah-contour://`
 * protocol. So MapLibre draws them like any other lines: over streets or
 * satellite, draped on the ground in 3D, labelled along the heavier ones,
 * and stretched when zoomed in past the closest zoom they are made for.
 *
 * Where they sit: part of the base map. Above the hill shading; under the
 * streets map's water, roads and names; under imported maps and everything
 * of the person's own. With a custom map open on its own (no base map round
 * it) they are off the map, as the hill shading is.
 *
 * Off means off: the source, its layers, the protocol's client and its
 * worker exist only while the switch is on and a base map is showing.
 *
 * Colours are src/theme.css's (--contour-*), read when the layers are made:
 * brown on the light streets map; on satellite, light lines on a dark casing,
 * so they show over dark forest and over snow.
 */

export const CONTOUR_PROTOCOL = 'carmanah-contour'
export const CONTOUR_SOURCE = 'contours'
export const CONTOUR_CASING = 'contour-casing'
export const CONTOUR_LINES = 'contour-line'
export const CONTOUR_LABELS = 'contour-label'
export const CONTOUR_LAYER_IDS = [CONTOUR_CASING, CONTOUR_LINES, CONTOUR_LABELS] as const
/** The layer the lines go right above. */
const ABOVE = 'hillshade'

const TILE_URL = /^carmanah-contour:\/\/tile\/(m|ft)\/(\d+)\/(\d+)\/(\d+)$/

export const contourTileUrl = (unit: HeightUnit) => `${CONTOUR_PROTOCOL}://tile/${unit}/{z}/{x}/{y}`

/** The unit and tile a protocol address names, or null. */
export function contourTileOf(url: string): { unit: HeightUnit; tile: TileId } | null {
  const m = TILE_URL.exec(url)
  if (!m) return null
  const tile = { z: +m[2], x: +m[3], y: +m[4] }
  const n = 2 ** tile.z
  if (tile.z < CONTOUR_MIN_ZOOM || tile.z > CONTOUR_MAX_ZOOM || tile.x >= n || tile.y >= n) return null
  return { unit: m[1] as HeightUnit, tile }
}

/** The protocol: the one tile of lines it names. */
export async function handleContourRequest(params: { url: string }, abort: AbortController, client: ContourClient = contourClient()): Promise<{ data: ArrayBuffer }> {
  const asked = contourTileOf(params.url)
  if (!asked) throw new Error(`bad contour tile: ${params.url}`)
  return { data: await client.tile(asked.tile, asked.unit, abort.signal) }
}

// ---- Colours ----

export interface ContourColours {
  /** On the streets map. */
  line: string
  text: string
  halo: string
  /** On satellite: light lines and text on a dark casing. */
  satLine: string
  satCasing: string
  satText: string
  satHalo: string
}

/** src/theme.css's values: used where there is no page to read them from (tests). */
export const CONTOUR_COLOURS_DEFAULT: ContourColours = {
  line: '#7a4a21',
  text: '#5b3413',
  halo: '#fffaf0',
  satLine: '#fff3c4',
  satCasing: '#1a1206',
  satText: '#fffbe6',
  satHalo: '#1a1206',
}

/** The colours from src/theme.css. */
export function contourColours(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): ContourColours {
  if (!doc?.documentElement || typeof getComputedStyle === 'undefined') return CONTOUR_COLOURS_DEFAULT
  const css = getComputedStyle(doc.documentElement)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  const d = CONTOUR_COLOURS_DEFAULT
  return {
    line: read('--contour-line', d.line),
    text: read('--contour-text', d.text),
    halo: read('--contour-halo', d.halo),
    satLine: read('--contour-sat-line', d.satLine),
    satCasing: read('--contour-sat-casing', d.satCasing),
    satText: read('--contour-sat-text', d.satText),
    satHalo: read('--contour-sat-halo', d.satHalo),
  }
}

// ---- Layers ----

const heavy = ['==', ['get', HEAVY], 1] as ExpressionSpecification
/** Thin lines, heavier every fifth: a little wider as the map zooms in. */
const lineWidth = (extra = 0) =>
  ['interpolate', ['linear'], ['zoom'], CONTOUR_MIN_ZOOM, ['case', heavy, 1.1 + extra, 0.5 + extra], CONTOUR_MAX_ZOOM, ['case', heavy, 1.8 + extra, 0.9 + extra]] as ExpressionSpecification

/** The layers, for the base map showing. Exported for the tests. */
export function contourLayerSpecs(unit: HeightUnit, satellite: boolean, c: ContourColours = contourColours()): LayerSpecification[] {
  const common = { source: CONTOUR_SOURCE, 'source-layer': CONTOUR_LAYER, minzoom: CONTOUR_MIN_ZOOM }
  return [
    {
      // Only over satellite: the dark edge that keeps a light line readable on snow and rock.
      id: CONTOUR_CASING,
      type: 'line',
      ...common,
      layout: { visibility: satellite ? 'visible' : 'none' },
      paint: { 'line-color': c.satCasing, 'line-width': lineWidth(1.6), 'line-opacity': 0.55 },
    },
    {
      id: CONTOUR_LINES,
      type: 'line',
      ...common,
      paint: {
        'line-color': satellite ? c.satLine : c.line,
        'line-width': lineWidth(),
        'line-opacity': ['case', heavy, 0.9, satellite ? 0.85 : 0.7],
      },
    },
    {
      // The height along each heavier line, with its unit: "1200 m" is never mistaken for feet.
      id: CONTOUR_LABELS,
      type: 'symbol',
      ...common,
      filter: heavy,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 320,
        'text-field': ['concat', ['to-string', ['get', ELE]], ` ${unit}`],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-max-angle': 30,
        'text-padding': 4,
      },
      paint: {
        'text-color': satellite ? c.satText : c.text,
        'text-halo-color': satellite ? c.satHalo : c.halo,
        'text-halo-width': 1.6,
      },
    },
  ]
}

/** What the map should show of contour lines. */
export interface ContourView {
  /** The Contour lines switch. */
  on: boolean
  /** Metres or feet (the Altitude setting). */
  unit: HeightUnit
  /** The base map showing; 'none' while a custom map is open on its own. */
  basemap: 'streets' | 'satellite' | 'none'
}

export interface ContourMapDeps {
  /** MapLibre's addProtocol. */
  addProtocol: (name: string, load: (params: RequestParameters, abort: AbortController) => Promise<{ data: unknown }>) => void
  /** The client, made only when a tile is first asked for. */
  client: () => ContourClient
  colours: () => ContourColours
}

/** The page's own: MapLibre's protocols, the one client, theme.css's colours. */
export function contourMapDeps(maplibre: { addProtocol: ContourMapDeps['addProtocol'] }): ContourMapDeps {
  return { addProtocol: (name, load) => maplibre.addProtocol(name, load), client: contourClient, colours: contourColours }
}

let registered = false

function register(deps: ContourMapDeps): void {
  if (registered) return
  registered = true
  deps.addProtocol(CONTOUR_PROTOCOL, (params, abort) => handleContourRequest(params, abort, deps.client()))
}

/** For tests: as if the page had just loaded. */
export function resetContourProtocol(): void {
  registered = false
}

const watching = new WeakMap<object, () => void>()
/** The address each map's lines were last added with: it carries the unit. */
const shownUrl = new WeakMap<object, string>()

/**
 * Make the map match: the source and layers there in the right unit and
 * colours while the switch is on and a base map shows, and gone otherwise,
 * with the worker stopped. Safe to call whenever any of it may have changed.
 */
export function syncContours(map: MlMap, view: ContourView, deps: ContourMapDeps): void {
  const want = view.on && view.basemap !== 'none'
  const source = map.getSource(CONTOUR_SOURCE)
  const url = contourTileUrl(view.unit)
  if (source && (!want || shownUrl.get(map) !== url)) {
    for (const id of CONTOUR_LAYER_IDS) if (map.getLayer(id)) map.removeLayer(id)
    map.removeSource(CONTOUR_SOURCE)
  }
  if (!want) {
    watching.get(map)?.()
    watching.delete(map)
    // Nothing was ever started if the switch was never on.
    if (source) deps.client().stop()
    return
  }
  const satellite = view.basemap === 'satellite'
  const specs = contourLayerSpecs(view.unit, satellite, deps.colours())
  if (!map.getSource(CONTOUR_SOURCE)) {
    register(deps)
    map.addSource(CONTOUR_SOURCE, { type: 'vector', tiles: [url], minzoom: CONTOUR_MIN_ZOOM, maxzoom: CONTOUR_MAX_ZOOM, attribution: TERRAIN_CREDIT })
    shownUrl.set(map, url)
    const order = map.getLayersOrder()
    const before = order[order.indexOf(ABOVE) + 1]
    for (const spec of specs) map.addLayer(spec, before)
  } else {
    // Same lines, another base map under them: only the colours change.
    for (const spec of specs) {
      for (const [name, value] of Object.entries(spec.paint ?? {})) map.setPaintProperty(spec.id, name, value)
      map.setLayoutProperty(spec.id, 'visibility', (spec.layout as { visibility?: string } | undefined)?.visibility ?? 'visible')
    }
  }
  if (!watching.has(map)) watching.set(map, watchForTerrain(map, deps))
}

/** The map is going away: stop watching it, and stop the worker if one was ever started. */
export function stopContours(map: MlMap): void {
  watching.get(map)?.()
  watching.delete(map)
  if (contourClientMade()) contourClient().stop()
}

/** A tile that came out with terrain missing is asked for again no sooner than this after it was made. */
export const RETRY_AFTER_MS = 15_000

/**
 * Tiles that came out with terrain missing are asked for again when there
 * may be terrain for them: signal comes back, an area is saved, or the map
 * is moved a while later with the phone online. MapLibre never asks again by
 * itself for a tile it has an answer for, and "no lines" is an answer.
 *
 * The whole source is refreshed, not only the tiles named: MapLibre also
 * keeps tiles that have left the view, and an empty one kept there would
 * come back empty when the map returns to it. Refreshing the source lets go
 * of those, and asks again for each tile in view; the ones made from terrain
 * are handed back from what the client kept, without being made again.
 */
function watchForTerrain(map: MlMap, deps: ContourMapDeps): () => void {
  const again = (olderThanMs: number) => {
    if (!map.getSource(CONTOUR_SOURCE)) return
    if (deps.client().takeMissing(olderThanMs).length) map.refreshTiles(CONTOUR_SOURCE)
  }
  const onMoved = () => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) again(RETRY_AFTER_MS)
  }
  const onOnline = () => again(0)
  map.on('moveend', onMoved)
  const hasWindow = typeof window !== 'undefined'
  if (hasWindow) window.addEventListener('online', onOnline)
  const unsubscribe = packRegistry.subscribe(onOnline)
  return () => {
    map.off('moveend', onMoved)
    if (hasWindow) window.removeEventListener('online', onOnline)
    unsubscribe()
  }
}
