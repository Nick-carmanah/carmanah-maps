import type { CoveringTilesOptions, ExpressionSpecification, LayerSpecification, Map as MlMap, RequestParameters } from 'maplibre-gl'
import { contourClient, contourClientMade, type ContourClient, type ContourMapLink } from '../lib/contours/client'
import { DEM_MAX_ZOOM, tileKey, type TileId } from '../lib/contours/grid'
import { CONTOUR_LAYER, ELE, HEAVY } from '../lib/contours/mvt'
import {
  CONTOUR_MIN_ZOOM,
  CONTOUR_TILE_MAX,
  CONTOUR_TILE_MIN,
  CONTOUR_TILE_SIZE,
  contourSteps,
  knownSteps,
  type ContourSteps,
  type HeightUnit,
} from '../lib/contours/steps'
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
 * One step for the whole view: the step for the map's zoom
 * (src/lib/contours/steps.ts) is in the tiles' address, so every tile on
 * screen carries the same lines, whatever zoom MapLibre drew it at. When the
 * map comes to rest at a zoom with another step, the address changes and
 * every tile is made again with the new one. Tilted (3D), MapLibre draws far
 * ground from shallower tiles, where those lines would run together: tiles
 * more than one zoom shallower than the view's own get none (`from` in the
 * address), and the Layers row says so.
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

/** What the tiles of a view are made with: the unit, the view's steps, and the shallowest tile drawn. */
export interface ContourParams {
  unit: HeightUnit
  steps: ContourSteps
  /** Tiles shallower than this are the far ground of a tilted view: no lines on them. */
  from: number
}

const TILE_URL = /^carmanah-contour:\/\/tile\/(m|ft)\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/

export const contourTileUrl = ({ unit, steps, from }: ContourParams) => `${CONTOUR_PROTOCOL}://tile/${unit}/${steps.every}/${steps.heavy}/${from}/{z}/{x}/{y}`

/** What a protocol address names, or null: only the steps.ts table's steps, and tiles of the zooms made. */
export function contourTileOf(url: string): { params: ContourParams; tile: TileId } | null {
  const m = TILE_URL.exec(url)
  if (!m) return null
  const unit = m[1] as HeightUnit
  const steps = { every: +m[2], heavy: +m[3] }
  const from = +m[4]
  const tile = { z: +m[5], x: +m[6], y: +m[7] }
  const n = 2 ** tile.z
  if (!knownSteps(unit, steps.every, steps.heavy)) return null
  if (from < CONTOUR_TILE_MIN || from > CONTOUR_TILE_MAX) return null
  if (tile.z < CONTOUR_TILE_MIN || tile.z > CONTOUR_TILE_MAX || tile.x >= n || tile.y >= n) return null
  return { params: { unit, steps, from }, tile }
}

/** The protocol: the one tile of lines it names (empty for the far ground). */
export async function handleContourRequest(params: { url: string }, abort: AbortController, client: ContourClient = contourClient()): Promise<{ data: ArrayBuffer }> {
  const asked = contourTileOf(params.url)
  if (!asked) throw new Error(`bad contour tile: ${params.url}`)
  if (asked.tile.z < asked.params.from) return { data: new ArrayBuffer(0) }
  return { data: await client.tile({ tile: asked.tile, unit: asked.params.unit, steps: asked.params.steps }, abort.signal) }
}

/** The view MapLibre draws: its zoom and tilt, and the tiles it covers. Exported for the tests' stand-in map. */
export type ContourCamera = Pick<MlMap, 'getZoom' | 'getPitch' | 'coveringTiles'> & { terrain?: unknown }

// The map's own terrain goes with the options (MapLibre's own sources pass it the same way), so in 3D
// the tiles are the ones MapLibre draws; its public typing leaves it out.
const coveringOf = (map: ContourCamera, options: CoveringTilesOptions): TileId[] =>
  map.coveringTiles({ ...options, terrain: map.terrain } as CoveringTilesOptions).map((t) => ({ z: t.canonical.z, x: t.canonical.x, y: t.canonical.y }))

/**
 * The view's steps and shallowest tile. Flat, every tile is at the view's
 * own zoom and all get lines. Tilted, tiles more than one zoom shallower than
 * the view's own are left without.
 */
export function contourParams(map: ContourCamera, unit: HeightUnit): ContourParams {
  const zoom = map.getZoom()
  const steps = contourSteps(Math.max(zoom, CONTOUR_MIN_ZOOM), unit)!
  const own = Math.floor(zoom) // MapLibre's zoom for the view's own 512 px tiles
  const from = map.getPitch() > 0 ? Math.min(CONTOUR_TILE_MAX, Math.max(CONTOUR_TILE_MIN, own - 1)) : CONTOUR_TILE_MIN
  return { unit, steps, from }
}

/** The tiles of lines MapLibre draws the view from, and whether the far ground of a tilted view goes without. */
export function contourTilesInView(map: ContourCamera, params: ContourParams): { tiles: TileId[]; far: boolean } {
  const all = coveringOf(map, { tileSize: CONTOUR_TILE_SIZE, minzoom: 0, maxzoom: CONTOUR_TILE_MAX })
  const tiles = all.filter((t) => t.z >= params.from)
  return { tiles, far: map.getPitch() > 0 && tiles.length < all.length }
}

/** The terrain's tiles (src/map/basemap.ts). */
const TERRAIN_TILE_SIZE = 256

/**
 * The terrain tiles the map uses for its view, as MapLibre picks them for
 * src/map/basemap.ts's terrain: 256 px, zoom 12 at most, rounded to the
 * nearest zoom; in 3D, as 512 px tiles with the zoom below (MapLibre's
 * terrain loads one zoom shallower).
 */
export function terrainInView(map: ContourCamera): Set<string> {
  const options = map.terrain
    ? { tileSize: TERRAIN_TILE_SIZE * 2, minzoom: 0, maxzoom: DEM_MAX_ZOOM, roundZoom: false }
    : { tileSize: TERRAIN_TILE_SIZE, minzoom: 0, maxzoom: DEM_MAX_ZOOM, roundZoom: true }
  return new Set(coveringOf(map, options).map(tileKey))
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
/** Thin lines, and heavier ones: a little wider as the map zooms in. */
const lineWidth = (extra = 0) =>
  ['interpolate', ['linear'], ['zoom'], CONTOUR_MIN_ZOOM, ['case', heavy, 1.1 + extra, 0.5 + extra], CONTOUR_TILE_MAX - 1, ['case', heavy, 1.8 + extra, 0.9 + extra]] as ExpressionSpecification

/** The height along a heavier line, with its unit: "1200 m" is never mistaken for feet. */
const labelText = (unit: HeightUnit) => ['concat', ['to-string', ['get', ELE]], ` ${unit}`] as ExpressionSpecification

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
        // A height every 250 px along a line, and on bends of up to 60° between letters: lines traced from real
        // ground wiggle, and at MapLibre's 45° whole views went without a height (docs/contour-lines.md).
        'symbol-spacing': 250,
        'text-field': labelText(unit),
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-max-angle': 60,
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

interface Shown {
  view: ContourView
  url: string
  unit: HeightUnit
  /** The address changed: tiles that were loading then may hold the old step until reloaded. */
  stale: boolean
  /** Stop listening to the map. */
  off: () => void
}

/** Each map's lines, while they are on it. */
const shown = new WeakMap<object, Shown>()

/** What the client needs of the map: whether it is still loading terrain, the terrain for its view, and asking for tiles again. */
export function contourMapLink(map: MlMap): ContourMapLink {
  return {
    terrainSettled: () => {
      try {
        return map.isSourceLoaded('terrain')
      } catch {
        return true // no terrain source: nothing more is coming
      }
    },
    terrainInView: () => terrainInView(map),
    refresh: (tiles) => {
      if (map.getSource(CONTOUR_SOURCE)) map.refreshTiles(CONTOUR_SOURCE, tiles)
    },
  }
}

/**
 * Make the map match: the source and layers there in the right unit,
 * steps and colours while the switch is on and a base map shows, and gone
 * otherwise, with the worker stopped and nothing listened to. Safe to call
 * whenever any of it may have changed; it is called again by itself each
 * time the map comes to rest, as the steps follow the zoom.
 */
export function syncContours(map: MlMap, view: ContourView, deps: ContourMapDeps): void {
  const want = view.on && view.basemap !== 'none'
  const was = shown.get(map)
  if (!want) {
    if (!was) return // never on: nothing was started, and nothing is
    was.off()
    shown.delete(map)
    for (const id of CONTOUR_LAYER_IDS) if (map.getLayer(id)) map.removeLayer(id)
    if (map.getSource(CONTOUR_SOURCE)) map.removeSource(CONTOUR_SOURCE)
    deps.client().stop()
    return
  }
  const url = contourTileUrl(contourParams(map, view.unit))
  const satellite = view.basemap === 'satellite'
  const specs = contourLayerSpecs(view.unit, satellite, deps.colours())
  if (!was || !map.getSource(CONTOUR_SOURCE)) {
    register(deps)
    // Hear the map's terrain before the first tile is asked for (src/lib/contours/client.ts).
    deps.client().attach(contourMapLink(map))
    map.addSource(CONTOUR_SOURCE, {
      type: 'vector',
      tiles: [url],
      minzoom: CONTOUR_TILE_MIN,
      maxzoom: CONTOUR_TILE_MAX,
      attribution: TERRAIN_CREDIT,
    })
    const order = map.getLayersOrder()
    const before = order[order.indexOf(ABOVE) + 1]
    for (const spec of specs) map.addLayer(spec, before)
    was?.off()
    // The steps follow the zoom: looked at again each time the map comes to rest.
    const rested = () => {
      const now = shown.get(map)
      if (!now) return
      syncContours(map, now.view, deps)
      // Terrain the map holds that tiles of lines lacked is read now (src/lib/contours/client.ts lookAgain).
      deps.client().lookAgain()
    }
    // A tile still loading when the address changes is "reloaded" by MapLibre from the data it already
    // fetched, so it keeps the old step. Once every tile has come, all are asked for again at the new
    // address: those made already come back at once from what the client keeps.
    const loaded = (e: { sourceId?: string }) => {
      const now = shown.get(map)
      if (!now?.stale || e.sourceId !== CONTOUR_SOURCE) return
      let done = false
      try {
        done = map.isSourceLoaded(CONTOUR_SOURCE)
      } catch {
        // the source is gone
      }
      if (!done) return
      now.stale = false
      map.refreshTiles(CONTOUR_SOURCE)
    }
    map.on('moveend', rested)
    map.on('sourcedata', loaded)
    shown.set(map, {
      view,
      url,
      unit: view.unit,
      stale: false,
      off: () => {
        map.off('moveend', rested)
        map.off('sourcedata', loaded)
      },
    })
    return
  }
  // Another base map under them: only the colours change.
  for (const spec of specs) {
    for (const [name, value] of Object.entries(spec.paint ?? {})) map.setPaintProperty(spec.id, name, value)
    map.setLayoutProperty(spec.id, 'visibility', (spec.layout as { visibility?: string } | undefined)?.visibility ?? 'visible')
  }
  if (was.unit !== view.unit) map.setLayoutProperty(CONTOUR_LABELS, 'text-field', labelText(view.unit))
  const stale = was.stale || was.url !== url
  if (was.url !== url) {
    // Another step, unit, or tilt: every tile is made again. MapLibre keeps showing the old ones until each new one comes.
    ;(map.getSource(CONTOUR_SOURCE) as unknown as { setTiles(tiles: string[]): void }).setTiles([url])
  }
  shown.set(map, { ...was, view, url, unit: view.unit, stale })
}

/**
 * The map is going away: stop listening to it, and stop the client if this
 * map's lines were what it was making. Another map going away (one that
 * never showed contour lines) leaves them be.
 */
export function stopContours(map: MlMap): void {
  const was = shown.get(map)
  if (!was) return
  was.off()
  shown.delete(map)
  if (contourClientMade()) contourClient().stop()
}
