import type { GeoJSONSource, LayerSpecification, Map as MlMap, ExpressionSpecification, FilterSpecification } from 'maplibre-gl'
import type { Feature, FeatureCollection, Point, Polygon, Position } from 'geojson'
import { NOMINAL_KM, type HeatDetection, type HeatSet } from '../lib/heat/format'
import { AGE_STEPS, ageStep, agoText, HEAT_CREDIT, HEAT_MAX_SQUARES_DRAWN, shownCount } from '../lib/heat/layer'

/**
 * Heat detections on the map (docs/heat-detections.md).
 *
 * Zoomed out, each detection is a mark: a round dot whose colour, size and
 * middle say how old it is. From HEAT_SQUARE_ZOOM in, it is what the
 * satellite saw: the square pixel (about 375 m for VIIRS, 1 km for MODIS,
 * the source's own size where it gives one), with the fire somewhere inside
 * it. Squares are made only for what is in view, so a quarter of a million
 * detections never become a quarter of a million shapes on a phone.
 *
 * Age is worked out by the map's style from each detection's time and the
 * clock, so as the clock moves only the style changes: the points go to the
 * map once per set, never again every few minutes (100,000 of them take a
 * noticeable moment).
 *
 * Where they sit: above live fire perimeters, under live fire points and
 * everything of the person's own. Which of them a tap opens is tap-target.ts's
 * call. Colours are src/theme.css's (--heat-*), read when the layers are made.
 */

export const HEAT_POINTS_SOURCE = 'heat-points'
export const HEAT_SQUARES_SOURCE = 'heat-squares'
/** From here in, each detection is its square. At 11 a 375 m pixel is about 15 px across in BC. */
export const HEAT_SQUARE_ZOOM = 11
/** Age in words on each square from here in. */
export const HEAT_LABEL_ZOOM = 13
/** What a tap can land on. */
export const HEAT_TAP_LAYERS = ['heat-pt', 'heat-sq-fill'] as const
/** A tap this close to a mark (px) opens it: the marks are small, and fingers in gloves are not. */
export const HEAT_TAP_SLOP_PX = 14
/** At most this many squares at once (the newest in view). */
export const HEAT_MAX_SQUARES = HEAT_MAX_SQUARES_DRAWN
/** Where heat goes in the stack: under the live fire points. */
export const HEAT_BEFORE = 'live-pts'

export interface HeatColours {
  /** One per age step, newest first. */
  steps: string[]
  edge: string
  halo: string
}

/** src/theme.css's values: used where there is no page to read them from (tests, a worker). */
export const HEAT_COLOURS_DEFAULT: HeatColours = {
  steps: ['#ef4444', '#f97316', '#facc15', '#a8a29e'],
  edge: '#111',
  halo: '#fff',
}

/** The colours from src/theme.css. */
export function heatColours(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): HeatColours {
  if (!doc?.documentElement || typeof getComputedStyle === 'undefined') return HEAT_COLOURS_DEFAULT
  const css = getComputedStyle(doc.documentElement)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    steps: AGE_STEPS.map((s, i) => read(`--heat-${s.key}`, HEAT_COLOURS_DEFAULT.steps[i])),
    edge: read('--heat-edge', HEAT_COLOURS_DEFAULT.edge),
    halo: read('--heat-halo', HEAT_COLOURS_DEFAULT.halo),
  }
}

// ---- Data ---------------------------------------------------------------------------

const minutes = (ms: number) => Math.floor(ms / 60_000)

/**
 * One point per detection, the oldest first so the newest are drawn on top.
 * `i` is its place in the set (for a tap), `t` when it was seen, in minutes
 * since 1970: the style works out its age from that (heatLayerSpecs).
 */
export function heatPointData(set: HeatSet | null): FeatureCollection<Point> {
  const features: Feature<Point>[] = []
  if (set) {
    for (let i = set.detections.length - 1; i >= 0; i--) {
      const d = set.detections[i]
      features.push({ type: 'Feature', properties: { i, t: minutes(d.t) }, geometry: { type: 'Point', coordinates: [d.lon, d.lat] } })
    }
  }
  return { type: 'FeatureCollection', features }
}

const KM_PER_DEG_LAT = 111.32

/** The square the satellite saw: scan wide east–west, track tall north–south, around the reported middle. */
export function squareRing(d: Pick<HeatDetection, 'lon' | 'lat' | 'sensor' | 'scanKm' | 'trackKm'>): Position[] {
  const halfNs = (d.trackKm ?? NOMINAL_KM[d.sensor]) / 2 / KM_PER_DEG_LAT
  const cos = Math.max(0.05, Math.cos((d.lat * Math.PI) / 180))
  const halfEw = (d.scanKm ?? NOMINAL_KM[d.sensor]) / 2 / (KM_PER_DEG_LAT * cos)
  const [w, e, s, n] = [d.lon - halfEw, d.lon + halfEw, d.lat - halfNs, d.lat + halfNs]
  return [[w, s], [e, s], [e, n], [w, n], [w, s]]
}

/**
 * The squares of the detections shown inside `bounds` ([w, s, e, n]), newest
 * last (on top), at most `max` (the newest). Each says its age in words for
 * the label up close.
 */
export function heatSquareData(
  set: HeatSet | null,
  now: number,
  bounds: [number, number, number, number],
  max = HEAT_MAX_SQUARES,
): FeatureCollection<Polygon> {
  return heatSquares(set, now, bounds, max).data
}

/** The same, and whether there were more than `max` (the oldest of them left out). */
export function heatSquares(
  set: HeatSet | null,
  now: number,
  bounds: [number, number, number, number],
  max = HEAT_MAX_SQUARES,
): { data: FeatureCollection<Polygon>; capped: boolean } {
  const features: Feature<Polygon>[] = []
  let capped = false
  if (set) {
    const [w, s, e, n] = bounds
    // Newest first in the set: walk it until there are enough, then draw them oldest first.
    for (let i = 0; i < set.detections.length; i++) {
      const d = set.detections[i]
      if (d.lon < w || d.lon > e || d.lat < s || d.lat > n) continue
      if (ageStep(d.t, now) < 0) break // newest first: the rest are older still
      if (features.length >= max) {
        capped = true
        break
      }
      features.push({
        type: 'Feature',
        properties: { i, t: minutes(d.t), ago: agoText(d.t, now).replace(' ago', '') },
        geometry: { type: 'Polygon', coordinates: [squareRing(d)] },
      })
    }
    features.reverse()
  }
  return { data: { type: 'FeatureCollection', features }, capped }
}

/** The view, and as much again around it, so a small pan still has its squares. */
export function squareBounds(map: Pick<MlMap, 'getBounds'>): [number, number, number, number] {
  const b = map.getBounds()
  const dx = b.getEast() - b.getWest()
  const dy = b.getNorth() - b.getSouth()
  return [b.getWest() - dx / 2, b.getSouth() - dy / 2, b.getEast() + dx / 2, b.getNorth() + dy / 2]
}

// ---- Layers -------------------------------------------------------------------------

type Expr = ExpressionSpecification

/**
 * The layers, in drawing order, for the clock at `now`. `p` prefixes the ids
 * and sources (the printed map's are "print-").
 */
export function heatLayerSpecs(colours: HeatColours, now: number, p = ''): LayerSpecification[] {
  const pts = `${p}${HEAT_POINTS_SOURCE}`
  const sqs = `${p}${HEAT_SQUARES_SOURCE}`
  // How many minutes old, by the clock at `now`.
  const age = ['-', minutes(now), ['get', 't']] as unknown as Expr
  const bounds = AGE_STEPS.map((s) => s.upToH * 60)
  /** The value for each age step: a detection ahead of the clock is new. */
  const byAge = <T,>(values: T[]) => ['step', age, values[0], ...values.slice(1).flatMap((v, i) => [bounds[i], v])] as unknown as Expr
  const shown = ['<', age, bounds[bounds.length - 1]] as unknown as FilterSpecification
  const both = (f: unknown) => ['all', shown, f] as unknown as FilterSpecification
  const colour = byAge(colours.steps)
  const radius = byAge(AGE_STEPS.map((s) => s.radius))
  // Smaller with the whole province in view.
  const zoomed = (expr: Expr, plus = 0) =>
    ['interpolate', ['linear'], ['zoom'], 4, ['+', ['*', 0.5, expr], plus], 9, ['+', expr, plus]] as unknown as Expr
  const newestOnTop = ['get', 't'] as unknown as Expr
  const oldest = bounds[bounds.length - 2]
  return [
    {
      id: `${p}heat-sq-fill`,
      type: 'fill',
      source: sqs,
      minzoom: HEAT_SQUARE_ZOOM,
      filter: shown,
      paint: { 'fill-color': colour, 'fill-opacity': byAge(AGE_STEPS.map((s) => s.fillOpacity)) },
    },
    // A white line under the dark one: the edge shows on any map.
    {
      id: `${p}heat-sq-halo`,
      type: 'line',
      source: sqs,
      minzoom: HEAT_SQUARE_ZOOM,
      filter: shown,
      paint: { 'line-color': colours.halo, 'line-width': 4, 'line-opacity': 0.85 },
    },
    {
      id: `${p}heat-sq-line`,
      type: 'line',
      source: sqs,
      minzoom: HEAT_SQUARE_ZOOM,
      filter: both(['<', age, oldest]),
      paint: { 'line-color': colours.edge, 'line-width': byAge([2.5, 2, 1.5, 1.5]) },
    },
    // The oldest: a dashed edge.
    {
      id: `${p}heat-sq-line-old`,
      type: 'line',
      source: sqs,
      minzoom: HEAT_SQUARE_ZOOM,
      filter: both(['>=', age, oldest]),
      paint: { 'line-color': colours.edge, 'line-width': 1.5, 'line-dasharray': [2, 2] },
    },
    {
      id: `${p}heat-sq-label`,
      type: 'symbol',
      source: sqs,
      minzoom: HEAT_LABEL_ZOOM,
      filter: shown,
      layout: {
        'text-field': ['get', 'ago'],
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
        'text-optional': true,
        'symbol-sort-key': ['-', 0, ['get', 't']],
      },
      paint: { 'text-color': colours.edge, 'text-halo-color': colours.halo, 'text-halo-width': 2 },
    },
    // Zoomed out: a white ring, the mark, and a white middle for the newest.
    {
      id: `${p}heat-pt-halo`,
      type: 'circle',
      source: pts,
      maxzoom: HEAT_SQUARE_ZOOM,
      filter: shown,
      layout: { 'circle-sort-key': newestOnTop },
      paint: { 'circle-radius': zoomed(radius, 1.5), 'circle-color': colours.halo, 'circle-opacity': 0.9 },
    },
    {
      id: `${p}heat-pt`,
      type: 'circle',
      source: pts,
      maxzoom: HEAT_SQUARE_ZOOM,
      filter: shown,
      layout: { 'circle-sort-key': newestOnTop },
      paint: {
        'circle-radius': zoomed(radius),
        'circle-color': colour,
        'circle-stroke-width': 1.5,
        'circle-stroke-color': colours.edge,
      },
    },
    {
      id: `${p}heat-pt-core`,
      type: 'circle',
      source: pts,
      maxzoom: HEAT_SQUARE_ZOOM,
      filter: ['<', age, bounds[0]] as unknown as FilterSpecification,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 1, 9, 1.6] as unknown as Expr,
        'circle-color': colours.halo,
      },
    },
  ]
}

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

export const HEAT_LAYER_IDS = heatLayerSpecs(HEAT_COLOURS_DEFAULT, 0).map((l) => l.id)

/** What each map is showing: its credit (set when the sources are added), the set, and the minute its style was aged to. */
const shownOn = new WeakMap<MlMap, { credit: string; set: HeatSet | null; minute: number }>()

/** Add the sources and layers, crediting the set's source; again with the new credit if the set's source changed. */
function ensureHeatLayers(map: MlMap, set: HeatSet | null, now: number): void {
  const credit = set ? HEAT_CREDIT[set.source] : HEAT_CREDIT['nasa-firms']
  if (map.getSource(HEAT_POINTS_SOURCE) && shownOn.get(map)?.credit === credit) return
  for (const id of HEAT_LAYER_IDS) if (map.getLayer(id)) map.removeLayer(id)
  for (const id of [HEAT_POINTS_SOURCE, HEAT_SQUARES_SOURCE]) if (map.getSource(id)) map.removeSource(id)
  map.addSource(HEAT_POINTS_SOURCE, { type: 'geojson', data: EMPTY, attribution: credit })
  map.addSource(HEAT_SQUARES_SOURCE, { type: 'geojson', data: EMPTY, attribution: credit })
  const before = map.getLayer(HEAT_BEFORE) ? HEAT_BEFORE : undefined
  for (const spec of heatLayerSpecs(heatColours(), now)) map.addLayer(spec, before)
  shownOn.set(map, { credit, set: null, minute: minutes(now) })
}

/** Make the layers (hidden until there is a set). */
export function addHeatLayers(map: MlMap, now = Date.now()): void {
  shownOn.delete(map)
  ensureHeatLayers(map, null, now)
  setHeatVisible(map, false)
}

function setHeatVisible(map: MlMap, visible: boolean): void {
  for (const id of HEAT_LAYER_IDS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
}

/** Age the marks to the clock at `now`: only the style changes. */
function restyle(map: MlMap, now: number): void {
  for (const spec of heatLayerSpecs(heatColours(), now)) {
    if (!map.getLayer(spec.id)) continue
    if ('filter' in spec && spec.filter) map.setFilter(spec.id, spec.filter)
    for (const [name, value] of Object.entries(spec.paint ?? {})) map.setPaintProperty(spec.id, name, value)
  }
}

/**
 * Show a set at the clock's `now` (null: the layer is off). The points go to
 * the map only when the set changes; a later clock only re-ages them. Hidden
 * with nothing to show, so the source isn't credited for nothing.
 */
export function setHeatData(map: MlMap, set: HeatSet | null, now: number): void {
  ensureHeatLayers(map, set, now)
  const was = shownOn.get(map)!
  if (was.set !== set) {
    ;(map.getSource(HEAT_POINTS_SOURCE) as GeoJSONSource | undefined)?.setData(heatPointData(set))
    was.set = set
  }
  if (was.minute !== minutes(now)) {
    restyle(map, now)
    was.minute = minutes(now)
  }
  updateHeatSquares(map, set, now)
  setHeatVisible(map, shownCount(set, now) > 0)
}

/** The squares for what is in view now; nothing while zoomed out (the marks show then). */
export function updateHeatSquares(map: MlMap, set: HeatSet | null, now: number): void {
  const squares = map.getSource(HEAT_SQUARES_SOURCE) as GeoJSONSource | undefined
  if (!squares) return
  const close = map.getZoom() >= HEAT_SQUARE_ZOOM - 0.5
  squares.setData(set && close ? heatSquareData(set, now, squareBounds(map)) : EMPTY)
}
