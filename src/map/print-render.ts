import maplibregl, { Map as MlMap } from 'maplibre-gl'
import type {
  ExpressionSpecification,
  RasterDEMSourceSpecification,
  StyleSpecification,
} from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { MAP_STYLE, TILEJSON_URL } from './basemap'
import { tileCacheKey } from '../lib/mappacks'
import { packTileForUrl, registerPackProtocol, savedTileJson } from '../lib/packs/protocol'
import { mapTransformRequest, registerNetProtocol } from '../lib/outside-tiles'
import { fetchWithin, netFailure, type NetFailure } from '../lib/net'
import { packRegistry } from '../lib/packs/registry'
import {
  mapLabel,
  DEFAULT_FILL_OPACITY,
  DEFAULT_LINE_WIDTH,
  type UserFeature,
} from '../lib/features'
import { visibleStyledFeatures, type Layer } from '../lib/layers'
import { addSymbolImagesForPrint, PIN_LABEL_OFFSET } from './symbol-images'
import { STATUS_COLORS, STATUS_FALLBACK_COLOR, type LiveFires } from '../lib/livefires'
import {
  areaCorners,
  encodeRgbFlate,
  worldSize,
  worldToLngLat,
  type MapArea,
  type MapImagePiece,
} from '../lib/geopdf-write'
import type { HeatSet } from '../lib/heat/format'
import { HEAT_SQUARE_ZOOM, heatColours, heatLayerSpecs, heatPointData, heatSquares } from './heat-layers'
import { throwIfAborted } from '../lib/compat'

/**
 * Draws a map area for "Send this area as a map" with a second, hidden
 * MapLibre map: same basemap style and the same layers the user sees, at the
 * page's pixel size, from tiles already saved on the device when offline.
 *
 * iOS won't give a canvas more than about 4,096 px a side, so a big page is
 * drawn in pieces. Each piece is drawn with a margin of map around it, so
 * labels near its edges are placed the same way as in its neighbours, and
 * reaches a little into its right and bottom neighbours, so PDF viewers
 * don't show hairline seams.
 */

/** Map pixels drawn around each piece and then cropped off. */
export const RENDER_BUFFER = 128
/** Map pixels each piece reaches into its right/bottom neighbour. */
const OVERLAP = 2
/** Biggest canvas side, in device pixels: iOS's limit. */
export const MAX_CANVAS_PX = 4096
const PIECE_TIMEOUT_MS = 90_000

// ---- What's on the map ------------------------------------------------------

export interface PrintLayers {
  /**
   * Every feature in a visible layer (imported ones included), in layer
   * order, each with its own style: color, width, fill, fillOpacity, symbol.
   */
  features: FeatureCollection
  /** BC Wildfire Service live fires, when that layer is on. */
  liveFires: { points: FeatureCollection; perimeters: FeatureCollection | null; fetchedAt: number } | null
  /** Heat detections, when that layer is on, aged as at `at` (when the sheet opened). */
  heat?: { set: HeatSet; at: number } | null
}

/**
 * The visible layers, read through the layer model's read API
 * (visibleStyledFeatures). This is the only place the tool reads features.
 */
export function printableLayers(state: {
  layers: Layer[]
  features: UserFeature[]
  liveFires: LiveFires | null
  showLivePerimeters: boolean
  heat?: HeatSet | null
  now?: number
}): PrintLayers {
  return {
    features: {
      type: 'FeatureCollection',
      features: visibleStyledFeatures(state.layers, state.features).map(({ feature, geometry, style }) => ({
        type: 'Feature',
        properties: {
          id: feature.id,
          name: mapLabel(feature.name),
          color: style.color,
          width: style.width,
          fill: style.fill,
          fillOpacity: style.fillOpacity,
          symbol: style.symbol ?? '',
        },
        geometry,
      })),
    },
    liveFires: state.liveFires
      ? {
          points: state.liveFires.points,
          perimeters: state.showLivePerimeters ? state.liveFires.perimeters : null,
          fetchedAt: state.liveFires.fetchedAt,
        }
      : null,
    heat: state.heat ? { set: state.heat, at: state.now ?? Date.now() } : null,
  }
}

// ---- Pieces -------------------------------------------------------------------

export interface RenderPiece {
  /** Position and size in the frame, map pixels (multiples of 16). */
  x: number
  y: number
  w: number
  h: number
  lastCol: boolean
  lastRow: boolean
}

/** Split `total` into `n` multiples of 16 that add up to it (total is a multiple of 16). */
function split(total: number, n: number): number[] {
  const units = total / 16
  const base = Math.floor(units / n)
  return Array.from({ length: n }, (_, i) => (base + (i < units % n ? 1 : 0)) * 16)
}

export function planPieces(area: MapArea, pixelRatio: number, maxCanvas = MAX_CANVAS_PX): RenderPiece[] {
  const maxInner = Math.floor((maxCanvas / pixelRatio - 2 * RENDER_BUFFER - OVERLAP) / 16) * 16
  if (maxInner < 64) throw new Error('canvas limit too small to draw the map')
  const cols = split(area.w, Math.ceil(area.w / maxInner))
  const rows = split(area.h, Math.ceil(area.h / maxInner))
  const pieces: RenderPiece[] = []
  let y = 0
  rows.forEach((h, r) => {
    let x = 0
    cols.forEach((w, c) => {
      pieces.push({ x, y, w, h, lastCol: c === cols.length - 1, lastRow: r === rows.length - 1 })
      x += w
    })
    y += h
  })
  return pieces
}

// ---- Are the tiles on the device? ---------------------------------------------

export interface TileCheck {
  /** Vector tile URL template, from the basemap's TileJSON (null: never loaded on this device). */
  tilesUrl: string | null
  /** Basemap and terrain tiles the page needs at full detail that aren't saved (online, they download); null when it can't tell. */
  notSaved: number | null
  /** Basemap (vector) tiles the page needs at full detail. */
  basemapTotal: number
  /** Offline: basemap tiles with nothing saved for them, not even coarser ones, so those parts come out blank. */
  basemapBlank: number | null
  /**
   * Offline: basemap tiles that will be drawn from a coarser saved tile (fewer
   * small roads and names). Terrain from coarser tiles isn't counted: saved
   * areas keep terrain only to z12, so close-up maps always use it, and the
   * hillshade just looks a little softer.
   */
  coarser: number
  /** The streets map can't download here (its tiles that aren't saved stay blank or coarser). */
  offline: boolean
  /** Why streets can't download: no signal, a connection too weak to answer,
   * or a server error (src/lib/net.ts). null when they can. */
  why: NetFailure | null
  /** Why terrain (hill shading) can't download, or null when it can (or is saved). */
  terrainWhy: NetFailure | null
}

const VECTOR_MAX_Z = 14
const TERRAIN_MAX_Z = (MAP_STYLE.sources.terrain as RasterDEMSourceSpecification).maxzoom ?? 14
const TERRAIN_URL = (MAP_STYLE.sources.terrain as RasterDEMSourceSpecification).tiles![0]
/**
 * How many zoom levels coarser a missing tile may be filled from, offline.
 * MapLibre does the filling (it requests a failed tile's parent); capture()
 * gives it up to this many rounds to climb.
 */
const MAX_FALLBACK = 4

let tileJsonMemo: { url: string; at: number } | null = null

/**
 * The basemap's tile URL template: from the network (within the app's time
 * limit, src/lib/net.ts), else a saved copy. `failure` is why the network
 * didn't give it, when it didn't.
 */
async function vectorTilesUrl(): Promise<{ url: string | null; failure: NetFailure | null }> {
  if (tileJsonMemo && Date.now() - tileJsonMemo.at < 10 * 60_000) return { url: tileJsonMemo.url, failure: null }
  let failure: NetFailure | null = null
  try {
    const res = await fetchWithin(TILEJSON_URL)
    const url = res.ok ? ((await res.json()) as { tiles?: string[] }).tiles?.[0] : undefined
    if (url) {
      tileJsonMemo = { url, at: Date.now() }
      return { url, failure: null }
    }
    if (!res.ok) failure = 'server'
  } catch (err) {
    failure = netFailure(err) ?? 'offline'
  }
  // The website's service worker keeps a copy.
  if (typeof caches !== 'undefined') {
    try {
      const res = await caches.match(TILEJSON_URL)
      const url = res?.ok ? ((await res.json()) as { tiles?: string[] }).tiles?.[0] : undefined
      if (url) return { url, failure }
    } catch {
      // try the next source
    }
  }
  // Offline in the crew app (no service worker): the copy the map saved, or one from the packs.
  const saved = (await savedTileJson().catch(() => null))?.tiles?.[0]
  return { url: saved ?? null, failure }
}

/**
 * Is this file saved for offline use? In an offline pack (src/lib/packs/),
 * or on the website in the service worker's Cache Storage. null = can't
 * tell (neither store exists here).
 */
async function savedOffline(url: string): Promise<boolean | null> {
  if (await packTileForUrl(url).catch(() => null)) return true
  if (typeof caches === 'undefined') return (await packRegistry.store().catch(() => null)) ? false : null
  try {
    return !!(await caches.match(url))
  } catch {
    return null
  }
}

/** Tiles (x, y) a source needs at zoom z to draw the area and its render margins. */
function tilesFor(area: MapArea, z: number): [number, number][] {
  const n = 2 ** z
  const s = worldSize(area.zoom)
  const tile = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v / s) * n)))
  const B = RENDER_BUFFER
  const out: [number, number][] = []
  for (let x = tile(area.x0 - B); x <= tile(area.x0 + area.w + B - 1e-6); x++) {
    for (let y = tile(area.y0 - B); y <= tile(area.y0 + area.h + B - 1e-6); y++) out.push([x, y])
  }
  return out
}

const tileUrl = (template: string, z: number, x: number, y: number) =>
  template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))

/** For each tile the area needs at zoom z: saved, saved only coarser (up to MAX_FALLBACK levels), or nothing. */
async function coverage(area: MapArea, z: number, template: string, key: (u: string) => string = (u) => u) {
  const memo = new Map<string, Promise<boolean | null>>()
  const saved = (tz: number, x: number, y: number) => {
    const url = tileUrl(template, tz, x, y)
    if (!memo.has(url)) memo.set(url, savedOffline(key(url)))
    return memo.get(url)!
  }
  const tiles = tilesFor(area, z)
  let unknown = false
  let notSaved = 0
  let coarser = 0
  let firstNotSaved: string | undefined
  await Promise.all(
    tiles.map(async ([x, y]) => {
      const here = await saved(z, x, y)
      if (here === null) unknown = true
      if (here !== false) return
      notSaved++
      firstNotSaved ??= tileUrl(template, z, x, y)
      for (let d = 1; d <= MAX_FALLBACK && z - d >= 0; d++) {
        if (await saved(z - d, x >> d, y >> d)) {
          coarser++
          return
        }
      }
    }),
  )
  return { total: tiles.length, notSaved: unknown ? null : notSaved, coarser, firstNotSaved }
}

/**
 * Can we actually fetch a tile? A phone on Wi-Fi with no internet behind it
 * (a camp hotspot, a dead satellite link) still says navigator.onLine.
 * Fetching one tile the map needs anyway answers it, and caches that tile.
 * Null when it came; else why not.
 */
async function unreachable(url: string): Promise<NetFailure | null> {
  try {
    const res = await fetchWithin(url)
    if (!res.ok) {
      void res.body?.cancel().catch(() => {})
      return 'server'
    }
    await res.arrayBuffer()
    return null
  } catch (err) {
    return netFailure(err) ?? 'offline'
  }
}

/**
 * Are the tiles for this area on the device? Counted at the zooms MapLibre
 * will ask for: vector tiles (512 px) at floor(zoom), 256 px terrain tiles at
 * round(zoom + 1). Offline, a tile that isn't saved is drawn from a coarser
 * saved one if there is one (saved areas keep terrain only to z12, so close-up
 * maps always use that); only tiles with nothing saved come out blank.
 *
 * Streets and terrain come from different servers, so each is asked for one
 * tile of its own that the page needs and isn't saved: either can be down
 * while the other works. Takes about the app's time limit at most
 * (src/lib/net.ts): the terrain tile is asked for while the TileJSON is on its
 * way, and a TileJSON that got no answer is answer enough for streets.
 */
export async function checkTiles(area: MapArea): Promise<TileCheck> {
  const vectorZ = Math.max(0, Math.min(VECTOR_MAX_Z, Math.floor(area.zoom)))
  const terrainZ = Math.max(0, Math.min(TERRAIN_MAX_Z, Math.round(area.zoom + 1)))
  const tileJson = vectorTilesUrl()
  const terrain = await coverage(area, terrainZ, TERRAIN_URL)
  const phoneOffline = typeof navigator !== 'undefined' && navigator.onLine === false
  const terrainProbe = phoneOffline || !terrain.firstNotSaved ? null : unreachable(terrain.firstNotSaved)
  terrainProbe?.catch(() => {})
  const { url: tilesUrl, failure } = await tileJson
  const vector = tilesUrl ? await coverage(area, vectorZ, tilesUrl, tileCacheKey) : null

  // Streets: no signal, or the TileJSON got no answer, says it; else one
  // street tile that isn't saved does.
  let why: NetFailure | null = phoneOffline
    ? 'offline'
    : failure === 'offline' || failure === 'no-answer' || (failure === 'server' && !tilesUrl)
      ? failure
      : null
  if (!why && vector?.firstNotSaved) why = await unreachable(vector.firstNotSaved)
  const terrainWhy: NetFailure | null = phoneOffline ? (terrain.firstNotSaved ? 'offline' : null) : terrainProbe ? await terrainProbe : null
  const offline = why !== null

  const both = [vector, terrain].filter((c) => c !== null)
  const notSaved = both.some((c) => c.notSaved === null) ? null : both.reduce((n, c) => n + c.notSaved!, 0)

  // Label fonts and map icons ship with the app (src/map/basemap.ts), so
  // only tiles can be missing.
  return {
    tilesUrl,
    notSaved,
    basemapTotal: vector?.total ?? 0,
    basemapBlank: !offline ? 0 : vector?.notSaved == null ? null : vector.notSaved - vector.coarser,
    coarser: offline ? (vector?.coarser ?? 0) : 0,
    offline,
    why,
    terrainWhy,
  }
}

// ---- Style ----------------------------------------------------------------------

/**
 * The app's basemap without satellite: Esri's terms don't allow its imagery
 * in an exported map (see SATELLITE_NOTE in src/lib/send-area.ts). Tiles are
 * listed directly (from the TileJSON already read), so the hidden map doesn't
 * fetch the TileJSON again.
 */
function printStyle(tilesUrl: string, hillshade = true): StyleSpecification {
  return {
    ...MAP_STYLE,
    sources: {
      openmaptiles: { type: 'vector', tiles: [tilesUrl], minzoom: 0, maxzoom: VECTOR_MAX_Z },
      ...(hillshade ? { terrain: MAP_STYLE.sources.terrain } : {}),
    },
    layers: MAP_STYLE.layers.filter((layer) => layer.id !== 'satellite' && (hillshade || layer.id !== 'hillshade')),
  }
}

const STATUS_COLOR = [
  'match',
  ['get', 'FIRE_STATUS'],
  ...Object.entries(STATUS_COLORS).flat(),
  STATUS_FALLBACK_COLOR,
] as unknown as ExpressionSpecification

const LABEL_PAINT = { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.5 }

/** The user's layers, styled as MapView draws them on screen (uf-* layers
 * there). Returns the symbol keys whose picture could not be drawn. */
/**
 * Heat detections as the screen draws them (heat-layers.ts): marks zoomed
 * out, squares up close. Returns whether the squares were too many and only
 * the newest HEAT_MAX_SQUARES were drawn (the credits say so).
 */
function addHeatPrintLayers(map: MlMap, heat: { set: HeatSet; at: number }, area: MapArea): boolean {
  const c = areaCorners(area)
  const lons = [c.nw[0], c.ne[0], c.se[0], c.sw[0]]
  const lats = [c.nw[1], c.ne[1], c.se[1], c.sw[1]]
  // A margin for the edge each piece is drawn with (RENDER_BUFFER).
  const padLon = (Math.max(...lons) - Math.min(...lons)) * 0.1
  const padLat = (Math.max(...lats) - Math.min(...lats)) * 0.1
  const bounds: [number, number, number, number] = [
    Math.min(...lons) - padLon,
    Math.min(...lats) - padLat,
    Math.max(...lons) + padLon,
    Math.max(...lats) + padLat,
  ]
  map.addSource('print-heat-points', { type: 'geojson', data: heatPointData(heat.set) })
  const squares = heatSquares(heat.set, heat.at, bounds)
  map.addSource('print-heat-squares', { type: 'geojson', data: squares.data })
  const before = map.getLayer('print-live-pts') ? 'print-live-pts' : undefined
  for (const spec of heatLayerSpecs(heatColours(), heat.at, 'print-')) map.addLayer(spec, before)
  // Squares are drawn only from HEAT_SQUARE_ZOOM in: further out, a cut one isn't missed.
  return squares.capped && area.zoom >= HEAT_SQUARE_ZOOM
}

async function addPrintLayers(
  map: MlMap,
  layers: PrintLayers,
  area: MapArea,
): Promise<{ symbolsNotDrawn: string[]; heatSquaresCapped: boolean }> {
  // The symbols these pins use, drawn and sized as MapView draws them.
  const symbolsNotDrawn = await addSymbolImagesForPrint(
    map,
    layers.features.features.map((f) => String(f.properties?.symbol ?? '')),
  )

  if (layers.liveFires) {
    if (layers.liveFires.perimeters) {
      map.addSource('print-live-perims', { type: 'geojson', data: layers.liveFires.perimeters })
      map.addLayer({
        id: 'print-live-perim-fill',
        type: 'fill',
        source: 'print-live-perims',
        paint: { 'fill-color': STATUS_COLOR, 'fill-opacity': 0.18 },
      })
      map.addLayer({
        id: 'print-live-perim-line',
        type: 'line',
        source: 'print-live-perims',
        paint: { 'line-color': STATUS_COLOR, 'line-width': 1.5 },
      })
    }
    map.addSource('print-live-pts', { type: 'geojson', data: layers.liveFires.points })
    map.addLayer({
      id: 'print-live-pts',
      type: 'circle',
      source: 'print-live-pts',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 10, 6],
        'circle-color': STATUS_COLOR,
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#ffffff',
      },
    })
    map.addLayer({
      id: 'print-live-pts-label',
      type: 'symbol',
      source: 'print-live-pts',
      minzoom: 8,
      layout: {
        'text-field': ['get', 'FIRE_NUMBER'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-offset': [0, 1],
        'text-anchor': 'top',
        'text-optional': true,
      },
      paint: LABEL_PAINT,
    })
  }

  const heatSquaresCapped = layers.heat ? addHeatPrintLayers(map, layers.heat, area) : false

  map.addSource('print-uf', { type: 'geojson', data: layers.features })
  map.addLayer({
    id: 'print-uf-fill',
    type: 'fill',
    source: 'print-uf',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: {
      'fill-color': ['coalesce', ['get', 'fill'], ['get', 'color']],
      'fill-opacity': ['coalesce', ['get', 'fillOpacity'], DEFAULT_FILL_OPACITY],
    },
  })
  map.addLayer({
    id: 'print-uf-line',
    type: 'line',
    source: 'print-uf',
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'LineString']]],
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['coalesce', ['get', 'width'], DEFAULT_LINE_WIDTH],
    },
  })
  map.addLayer({
    id: 'print-uf-pts',
    type: 'circle',
    source: 'print-uf',
    filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['coalesce', ['get', 'symbol'], ''], '']],
    paint: {
      'circle-radius': 7,
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#1a1a1a',
    },
  })
  map.addLayer({
    id: 'print-uf-sym',
    type: 'symbol',
    source: 'print-uf',
    filter: ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['coalesce', ['get', 'symbol'], ''], '']],
    layout: { 'icon-image': ['concat', 'sym-', ['get', 'symbol']], 'icon-size': 1, 'icon-allow-overlap': true },
  })
  map.addLayer({
    id: 'print-uf-label',
    type: 'symbol',
    source: 'print-uf',
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-offset': PIN_LABEL_OFFSET,
      'text-anchor': 'top',
      'text-optional': true,
    },
    paint: LABEL_PAINT,
  })
  return { symbolsNotDrawn, heatSquaresCapped }
}

// ---- Drawing -----------------------------------------------------------------

export class CanvasTooBigError extends Error {}

export interface RenderOptions {
  area: MapArea
  /** Device pixels per map pixel (DPI / 96). */
  pixelRatio: number
  layers: PrintLayers
  tiles: TileCheck
  format: 'jpeg' | 'flate-rgb'
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  maxCanvas?: number
}

export interface RenderResult {
  pieces: MapImagePiece[]
  /** Tiles that failed to load (missing offline, or a network error). */
  failedTiles: number
  /** Of those, how many were streets and how many terrain: one can fail while the other works. */
  failedBySource: { basemap: number; terrain: number }
  /** A piece timed out and was taken before every tile arrived. */
  incomplete: boolean
  /** Symbol keys whose picture could not be drawn: their pins are plain grey pins on this map. */
  symbolsNotDrawn: string[]
  /** Heat detections' squares were too many: only the newest were drawn. */
  heatSquaresCapped: boolean
}

/** Draw the area, halving the canvas size if the device can't give us a big enough one. */
export async function renderArea(options: RenderOptions): Promise<RenderResult> {
  let maxCanvas = options.maxCanvas ?? MAX_CANVAS_PX
  for (;;) {
    try {
      return await renderAreaOnce({ ...options, maxCanvas })
    } catch (err) {
      if (!(err instanceof CanvasTooBigError) || maxCanvas <= 1024) throw err
      maxCanvas = Math.floor(maxCanvas / 2)
    }
  }
}

async function renderAreaOnce(options: RenderOptions & { maxCanvas: number }): Promise<RenderResult> {
  const { area, pixelRatio, signal, maxCanvas } = options
  if (!options.tiles.tilesUrl) {
    throw new Error("the basemap hasn't been loaded on this device yet. Open the map once with signal, or save the area offline.")
  }
  const plan = planPieces(area, pixelRatio, maxCanvas)
  const B = RENDER_BUFFER

  const container = document.createElement('div')
  container.setAttribute('aria-hidden', 'true')
  Object.assign(container.style, {
    position: 'fixed',
    left: '-100000px',
    top: '0',
    overflow: 'hidden',
    pointerEvents: 'none',
  })
  const sizeTo = (p: RenderPiece) => {
    container.style.width = `${p.w + 2 * B}px`
    container.style.height = `${p.h + 2 * B}px`
  }
  sizeTo(plan[0])
  document.body.appendChild(container)

  const failed = new Set<string>()
  let incomplete = false
  let map: MlMap | undefined
  try {
    const centreOf = (p: RenderPiece) =>
      worldToLngLat(area.x0 + p.x + p.w / 2, area.y0 + p.y + p.h / 2, area.zoom) as [number, number]
    registerPackProtocol(maplibregl)
    registerNetProtocol(maplibregl)
    map = new maplibregl.Map({
      container,
      // Terrain's server known not to answer (the check said so, and the sheet
      // said hill shading won't be on it): leave hill shading out rather than
      // wait for each tile, and each coarser one, to give up.
      style: printStyle(options.tiles.tilesUrl, !options.tiles.terrainWhy || options.tiles.offline),
      transformRequest: mapTransformRequest,
      center: centreOf(plan[0]),
      zoom: area.zoom,
      bearing: 0,
      pitch: 0,
      interactive: false,
      attributionControl: false,
      pixelRatio,
      maxCanvasSize: [maxCanvas, maxCanvas],
      fadeDuration: 0,
      trackResize: false,
      renderWorldCopies: false,
      refreshExpiredTiles: false,
    })
    map.on('error', (e) => {
      const { tile, sourceId } = e as unknown as { tile?: { tileID?: { key?: string } }; sourceId?: string }
      if (tile) failed.add(`${sourceId}/${tile.tileID?.key}`)
      else console.warn('[send area] map error', e.error?.message ?? e)
      // MapLibre fires 'load' (and settles) only when it draws, and a failed
      // tile changes nothing on screen: without this, a terrain server that
      // never answers held the map until the 90 s limit.
      if (sourceId) map?.triggerRepaint()
    })
    await withTimeout(map.once('load') as Promise<unknown>, PIECE_TIMEOUT_MS, 'the map style never finished loading')
    const { symbolsNotDrawn, heatSquaresCapped } = await addPrintLayers(map, options.layers, area)

    const pieces: MapImagePiece[] = []
    for (let i = 0; i < plan.length; i++) {
      throwIfAborted(signal)
      const p = plan[i]
      sizeTo(p)
      map.resize()
      map.jumpTo({ center: centreOf(p), zoom: area.zoom, bearing: 0, pitch: 0 })
      const shot = await capture(map, p, pixelRatio, () => failed.size)
      incomplete ||= !shot.complete
      throwIfAborted(signal)
      pieces.push(await encodePiece(shot, p, options.format))
      options.onProgress?.(i + 1, plan.length)
      // Let the page repaint the progress before the next piece.
      await new Promise((r) => setTimeout(r, 0))
    }
    const count = (source: string) => [...failed].filter((k) => k.startsWith(`${source}/`)).length
    return {
      pieces,
      failedTiles: failed.size,
      failedBySource: { basemap: count('openmaptiles'), terrain: count('terrain') },
      incomplete,
      symbolsNotDrawn,
      heatSquaresCapped,
    }
  } finally {
    map?.remove()
    container.remove()
  }
}

interface Shot {
  canvas: HTMLCanvasElement
  /** Device pixels per map pixel actually drawn. */
  ratio: number
  complete: boolean
}

/**
 * Wait until every tile has loaded and every label is placed ('idle'), then
 * copy the piece (minus its margin) out of the WebGL canvas. The copy happens
 * inside the event, in the same frame the map was drawn, so it doesn't need
 * preserveDrawingBuffer (which costs memory iPhones don't have to spare).
 *
 * Offline, tiles that aren't saved fail. MapLibre then asks for the failed
 * tile's parent, but only at its next tile update, which a network error
 * doesn't trigger. So while tiles keep failing, nudge the map (a jump to the
 * same spot) and wait again: each round climbs one zoom level, filling gaps
 * from coarser saved tiles where there are any.
 */
function capture(map: MlMap, p: RenderPiece, pixelRatio: number, failures: () => number): Promise<Shot> {
  return new Promise((resolve, reject) => {
    let done = false
    let seen = failures()
    let rounds = 0
    const grab = (complete: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      map.off('idle', onIdle)
      try {
        const src = map.getCanvas()
        const cssW = p.w + 2 * RENDER_BUFFER
        const ratio = src.width / cssW
        const gl = (src.getContext('webgl2') ?? src.getContext('webgl')) as WebGLRenderingContext | null
        if (Math.abs(ratio - pixelRatio) > 1e-6 || (gl && gl.drawingBufferWidth < src.width)) {
          throw new CanvasTooBigError(`canvas ${src.width}×${src.height} not available`)
        }
        const sx = Math.round(RENDER_BUFFER * ratio)
        const sw = Math.round(p.w * ratio) + (p.lastCol ? 0 : Math.ceil(OVERLAP * ratio))
        const sh = Math.round(p.h * ratio) + (p.lastRow ? 0 : Math.ceil(OVERLAP * ratio))
        const canvas = document.createElement('canvas')
        canvas.width = sw
        canvas.height = sh
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new CanvasTooBigError(`couldn't get a ${sw}×${sh} canvas`)
        ctx.drawImage(src, sx, sx, sw, sh, 0, 0, sw, sh)
        resolve({ canvas, ratio, complete })
      } catch (err) {
        reject(err)
      }
    }
    const onIdle = () => {
      const now = failures()
      if (now > seen && rounds < MAX_FALLBACK + 1) {
        seen = now
        rounds++
        map.jumpTo({ center: map.getCenter(), zoom: map.getZoom() })
        return
      }
      grab(true)
    }
    map.on('idle', onIdle)
    // A tile that never answers: take what's drawn, in a render frame.
    const timer = setTimeout(() => {
      map.once('render', () => grab(false))
      map.triggerRepaint()
    }, PIECE_TIMEOUT_MS)
    map.triggerRepaint()
  })
}

async function encodePiece(shot: Shot, p: RenderPiece, format: 'jpeg' | 'flate-rgb'): Promise<MapImagePiece> {
  const { canvas, ratio } = shot
  const placed = { x: p.x, y: p.y, w: canvas.width / ratio, h: canvas.height / ratio }
  try {
    if (format === 'jpeg') {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9))
      if (!blob) throw new Error('JPEG encoding failed')
      return { ...placed, format, bytes: new Uint8Array(await blob.arrayBuffer()) }
    }
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    return {
      ...placed,
      format,
      bytes: encodeRgbFlate(data, canvas.width, canvas.height),
      width: canvas.width,
      height: canvas.height,
    }
  } finally {
    // Free it now: iOS caps a page's total canvas memory.
    canvas.width = canvas.height = 0
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    }),
  ])
}
