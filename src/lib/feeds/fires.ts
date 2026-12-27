// Live BC fires: BC Wildfire Service's two public feature services, "Fire
// Locations - Current" and "Fire Perimeters - Current" (BC Data Catalogue,
// Open Government Licence – British Columbia). The daily job and the phone
// both fetch them with this code (./source.ts).
//
// Shared by the app and the job: no DOM, no Node, imports carry .ts.

import type { Feature, FeatureCollection, MultiPolygon, Point, Polygon, Position } from 'geojson'
import { simplifyRing, type LonLat } from '../packs/area.ts'
import type { FeedSource, GetJson } from './source.ts'

export const BCWS_BASE = 'https://services6.arcgis.com/ubm4tcTYICKBpist/ArcGIS/rest/services'
export const POINTS_SERVICE = 'BCWS_ActiveFires_PublicView'
export const PERIMETERS_SERVICE = 'BCWS_FirePerimeters_PublicView'

/** What a day's copy holds: fires still burning (not "Out"), as the map draws them. */
export interface FiresData {
  points: FeatureCollection<Point>
  perimeters: FeatureCollection<Polygon | MultiPolygon>
}

/** What the phone keeps for an earlier day: the outlines only. */
export type FiresHistory = FeatureCollection<Polygon | MultiPolygon>

/** The fields the app uses: the popup, search, the size shown, "Send this area". Everything else is left at BCWS. */
export const POINT_FIELDS = [
  'FIRE_NUMBER',
  'INCIDENT_NAME',
  'FIRE_STATUS',
  'CURRENT_SIZE',
  'FIRE_CAUSE',
  'GEOGRAPHIC_DESCRIPTION',
  'IGNITION_DATE',
  'FIRE_OF_NOTE_IND',
] as const
export const PERIMETER_FIELDS = ['FIRE_NUMBER', 'FIRE_STATUS', 'FIRE_SIZE_HECTARES', 'TRACK_DATE'] as const
/** Kept for each earlier day's outline. */
const HISTORY_FIELDS = ['FIRE_NUMBER', 'FIRE_SIZE_HECTARES', 'TRACK_DATE'] as const

/**
 * Perimeters are kept within this many metres of BC Wildfire Service's own
 * line. Their lines carry a point every few metres; 2 m is under a pixel up
 * to zoom 16 and well inside a phone's GPS error, and it halves the data
 * (2026 season: 159,180 points → 66,461; docs/daily-fire-data.md §6).
 */
export const PERIMETER_TOLERANCE_M = 2

/** BC with a wide margin: a fire outside it is a broken coordinate, not a fire. */
const BOUNDS = { west: -145, south: 45, east: -110, north: 65 }
/** Both services answer at most 1,000 features a request (their maxRecordCount). */
export const PAGE = 1000
const MAX_PAGES = 20
const MAX_FEATURES = MAX_PAGES * PAGE
/** Points in all perimeters together; the 2023 season's would be ~750,000 at full detail. */
const MAX_VERTICES = 4_000_000
const MAX_TEXT = 300
const FIRE_NUMBER_RE = /^[A-Za-z0-9-]{1,16}$/

class BadData extends Error {
  constructor(what: string, why: string) {
    super(`${what}: ${why}`)
  }
}

// ---------- Fetching ----------

const WHERE = "FIRE_STATUS <> 'Out'"

function queryUrl(service: string, params: Record<string, string>): string {
  return `${BCWS_BASE}/${service}/FeatureServer/0/query?${new URLSearchParams(params)}`
}

/** ArcGIS answers some errors with 200 and `{"error": …}`. */
function arcgisError(raw: unknown, what: string): void {
  const err = (raw as { error?: { code?: unknown; message?: unknown } } | null)?.error
  if (err) throw new BadData(what, `the server answered with an error${typeof err.code === 'number' ? ` (${err.code})` : ''}`)
}

async function countOf(get: GetJson, service: string, what: string): Promise<number> {
  const raw = await get(queryUrl(service, { where: WHERE, returnCountOnly: 'true', f: 'json' }), `${what} (count)`)
  arcgisError(raw, what)
  const count = (raw as { count?: unknown } | null)?.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new BadData(what, 'no count')
  if (count > MAX_FEATURES) throw new BadData(what, `${count} features is more than this app reads (${MAX_FEATURES})`)
  return count
}

/** Every page of a layer, in OBJECTID order, each feature once. */
async function allFeatures(get: GetJson, service: string, fields: readonly string[], what: string): Promise<unknown[]> {
  const out = new Map<number, unknown>()
  // The next page starts after what came, not after a full page: a server may send fewer than it says it will.
  let offset = 0
  for (let page = 0; page < MAX_PAGES; page++) {
    const raw = await get(
      queryUrl(service, {
        where: WHERE,
        outFields: [...fields, 'OBJECTID'].join(','),
        outSR: '4326',
        geometryPrecision: '5',
        orderByFields: 'OBJECTID',
        resultOffset: String(offset),
        resultRecordCount: String(PAGE),
        f: 'geojson',
      }),
      what,
    )
    arcgisError(raw, what)
    const fc = raw as { type?: unknown; features?: unknown; properties?: { exceededTransferLimit?: unknown } }
    if (fc?.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new BadData(what, 'not a list of features')
    for (const f of fc.features as { properties?: { OBJECTID?: unknown } }[]) {
      const id = f?.properties?.OBJECTID
      out.set(typeof id === 'number' ? id : -out.size - 1, f)
    }
    const more = fc.properties?.exceededTransferLimit === true
    if (!more && fc.features.length < PAGE) return [...out.values()]
    if (!fc.features.length) throw new BadData(what, 'the server said there were more, then sent none')
    offset += fc.features.length
  }
  throw new BadData(what, `more than ${MAX_FEATURES} features`)
}

/**
 * One layer, all of it: how many features the service says it has, then
 * every page. The two must agree, which tells "no fires" (the count is 0
 * too) from an answer that came back empty or short by mistake. Asked twice
 * at most: a layer that changed between the count and the pages (BCWS
 * updates them through the day) gets a second try.
 */
async function layer(get: GetJson, service: string, fields: readonly string[], what: string): Promise<unknown[]> {
  for (let attempt = 0; ; attempt++) {
    const count = await countOf(get, service, what)
    const features = await allFeatures(get, service, fields, what)
    if (features.length === count) return features
    if (attempt >= 1) throw new BadData(what, `the server counted ${count} but sent ${features.length}`)
  }
}

export async function fetchFires(get: GetJson): Promise<unknown> {
  const [points, perimeters] = await Promise.all([
    layer(get, POINTS_SERVICE, POINT_FIELDS, 'fire locations'),
    layer(get, PERIMETERS_SERVICE, PERIMETER_FIELDS, 'fire perimeters'),
  ])
  return {
    points: { type: 'FeatureCollection', features: points },
    perimeters: { type: 'FeatureCollection', features: perimeters },
  }
}

// ---------- Reading, without trusting ----------

const inBounds = (p: unknown): p is [number, number] =>
  Array.isArray(p) &&
  p.length >= 2 &&
  typeof p[0] === 'number' &&
  typeof p[1] === 'number' &&
  p[0] >= BOUNDS.west &&
  p[0] <= BOUNDS.east &&
  p[1] >= BOUNDS.south &&
  p[1] <= BOUNDS.north

const round5 = (v: number) => Math.round(v * 1e5) / 1e5

/** Only the named fields, and only plain values: text capped, numbers finite. */
function keep(props: unknown, fields: readonly string[]): Record<string, string | number | boolean | null> {
  const p = (props && typeof props === 'object' ? props : {}) as Record<string, unknown>
  const out: Record<string, string | number | boolean | null> = {}
  for (const name of fields) {
    const v = p[name]
    if (typeof v === 'string') out[name] = v.slice(0, MAX_TEXT)
    else if (typeof v === 'number' && Number.isFinite(v)) out[name] = v
    else if (typeof v === 'boolean') out[name] = v
    else out[name] = null
  }
  return out
}

function fireNumber(props: unknown): string | null {
  const n = (props as { FIRE_NUMBER?: unknown } | null)?.FIRE_NUMBER
  return typeof n === 'string' && FIRE_NUMBER_RE.test(n) ? n : null
}

function readPoint(f: unknown): Feature<Point> | null {
  const g = (f as { geometry?: { type?: unknown; coordinates?: unknown } } | null)?.geometry
  const props = (f as { properties?: unknown } | null)?.properties
  if (g?.type !== 'Point' || !inBounds(g.coordinates) || !fireNumber(props)) return null
  const [x, y] = g.coordinates as number[]
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [round5(x), round5(y)] }, properties: keep(props, POINT_FIELDS) }
}

/** A closed ring of at least 4 positions, all inside BC, simplified to `toleranceM` (0: as it is). */
function readRing(r: unknown, toleranceM: number): Position[] | null {
  if (!Array.isArray(r) || r.length < 4 || !r.every(inBounds)) return null
  const ring = (r as number[][]).map(([x, y]) => [round5(x), round5(y)] as LonLat)
  const [a, b] = [ring[0], ring[ring.length - 1]]
  if (a[0] !== b[0] || a[1] !== b[1]) return null
  if (!toleranceM) return ring
  const open = simplifyRing(ring.slice(0, -1), toleranceM)
  return open.length >= 3 ? [...open, open[0]] : ring
}

function readPerimeter(f: unknown, fields: readonly string[], toleranceM: number, budget: { vertices: number }): Feature<Polygon | MultiPolygon> | null {
  const g = (f as { geometry?: { type?: unknown; coordinates?: unknown } } | null)?.geometry
  const props = (f as { properties?: unknown } | null)?.properties
  if (!g || !fireNumber(props) || !Array.isArray(g.coordinates)) return null
  const polygon = (rings: unknown): Position[][] | null => {
    if (!Array.isArray(rings) || !rings.length) return null
    const out: Position[][] = []
    for (const r of rings) {
      const ring = readRing(r, toleranceM)
      if (!ring) return null
      budget.vertices -= ring.length
      out.push(ring)
    }
    return out
  }
  let geometry: Polygon | MultiPolygon
  if (g.type === 'Polygon') {
    const p = polygon(g.coordinates)
    if (!p) return null
    geometry = { type: 'Polygon', coordinates: p }
  } else if (g.type === 'MultiPolygon') {
    if (!g.coordinates.length) return null
    const ps: Position[][][] = []
    for (const c of g.coordinates) {
      const p = polygon(c)
      if (!p) return null
      ps.push(p)
    }
    geometry = { type: 'MultiPolygon', coordinates: ps }
  } else return null
  if (budget.vertices < 0) throw new BadData('fire perimeters', `more than ${MAX_VERTICES} points`)
  return { type: 'Feature', geometry, properties: keep(props, fields) }
}

/**
 * Read features one by one. A few broken ones are left out; more than one
 * in twenty (and more than two) means the answer itself is broken.
 */
function readAll<T>(list: unknown, read: (f: unknown) => T | null, what: string): T[] {
  const fc = list as { type?: unknown; features?: unknown } | null
  if (fc?.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new BadData(what, 'not a list of features')
  if (fc.features.length > MAX_FEATURES) throw new BadData(what, `more than ${MAX_FEATURES} features`)
  const out: T[] = []
  for (const f of fc.features) {
    const v = read(f)
    if (v) out.push(v)
  }
  const bad = fc.features.length - out.length
  if (bad > 2 && bad > fc.features.length / 20) throw new BadData(what, `${bad} of ${fc.features.length} features are broken`)
  return out
}

/**
 * Data from BCWS, the bucket or the phone's store: checked and trimmed to
 * what the app uses. Perimeters are simplified to `toleranceM` only when
 * asked (once, as they arrive from BCWS): reading a copy again leaves its
 * lines exactly as they are.
 */
export function parseFires(raw: unknown, toleranceM = 0): FiresData {
  const d = raw as { points?: unknown; perimeters?: unknown } | null
  if (!d || typeof d !== 'object') throw new BadData('fires', 'not an object')
  const budget = { vertices: MAX_VERTICES }
  return {
    points: { type: 'FeatureCollection', features: readAll(d.points, readPoint, 'fire locations') },
    perimeters: {
      type: 'FeatureCollection',
      features: readAll(d.perimeters, (f) => readPerimeter(f, PERIMETER_FIELDS, toleranceM, budget), 'fire perimeters'),
    },
  }
}

export function parseFiresHistory(raw: unknown): FiresHistory {
  const budget = { vertices: MAX_VERTICES }
  return { type: 'FeatureCollection', features: readAll(raw, (f) => readPerimeter(f, HISTORY_FIELDS, 0, budget), 'earlier perimeters') }
}

export function firesHistory(data: FiresData): FiresHistory {
  return {
    type: 'FeatureCollection',
    features: data.perimeters.features.map((f) => ({ ...f, properties: keep(f.properties, HISTORY_FIELDS) })),
  }
}

// ---------- Believable? ----------

/** A copy older than this says nothing about what the next one should look like. */
const COMPARE_WITHIN_MS = 36 * 3600_000

/**
 * BC's fires go out over weeks; they don't vanish between two checks a day
 * apart. So, against a copy less than 36 h old:
 *  - none listed, where there were 10 or more, or no perimeters where there
 *    were 5 or more, is a mistake at the source (a view being rebuilt, say),
 *    even when its count agrees;
 *  - fewer than a quarter of what there was, where there were 20 or more,
 *    likewise.
 * In January, with the last few fires going out one by one, a list that is
 * empty is believed: the copy before it was nearly empty too.
 */
export function firesImplausible(next: FiresData, prev: { data: FiresData; fetchedAt: number } | null, now: number): string | null {
  if (!prev || now - prev.fetchedAt > COMPARE_WITHIN_MS || now < prev.fetchedAt) return null
  const hours = Math.max(1, Math.round((now - prev.fetchedAt) / 3600_000))
  const was = prev.data.points.features.length
  const is = next.points.features.length
  const wasPerims = prev.data.perimeters.features.length
  const isPerims = next.perimeters.features.length
  if (is === 0 && was >= 10) return `BC Wildfire Service listed no fires, where it listed ${was} ${hours} h before`
  if (isPerims === 0 && wasPerims >= 5) return `BC Wildfire Service listed no fire perimeters, where it listed ${wasPerims} ${hours} h before`
  if (was >= 20 && is < was / 4) return `BC Wildfire Service listed ${is} fires, where it listed ${was} ${hours} h before`
  return null
}

export const FIRES_CREDIT_TEXT =
  'Fires: BC Wildfire Service. Contains information licensed under the Open Government Licence – British Columbia.'

export const firesSource: FeedSource<FiresData, FiresHistory> = {
  id: 'fires',
  name: 'live fires',
  publisher: 'BC Wildfire Service',
  credit: FIRES_CREDIT_TEXT,
  fetchDirect: async (get) => parseFires(await fetchFires(get), PERIMETER_TOLERANCE_M),
  parse: (raw) => parseFires(raw),
  implausible: firesImplausible,
  history: firesHistory,
  parseHistory: parseFiresHistory,
  // 2023's every perimeter at once would be ~8 MB (docs/daily-fire-data.md §6).
  maxBytes: 40 * 1024 * 1024,
}
