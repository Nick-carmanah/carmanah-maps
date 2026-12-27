/**
 * Heat detections: the small file the phone reads (docs/heat-detections.md).
 *
 * A satellite sees heat from orbit and flags a pixel: a square about 375 m
 * across (VIIRS) or 1 km (MODIS). The point it reports is the middle of that
 * square, not the fire: the fire is somewhere inside it. This file is what
 * the converter (convert.ts, scripts/heat/convert.ts) writes from NASA FIRMS's
 * or NRCan CWFIS's own files, cut to BC plus a margin and to the last 5 days,
 * and what the app reads. Shared by both, so it imports nothing but .ts files
 * (the converter runs under plain node).
 *
 * The file is JSON, one row per detection, newest first:
 *
 *   {
 *     "format": "carmanah-heat-detections", "version": 1,
 *     "source": "nasa-firms",                 which credit the map shows
 *     "madeAt": "2026-12-27T05:00:00.000Z",   when the source's files were read
 *     "hours": 120, "bbox": [w, s, e, n],     the window it was cut to
 *     "found": 1234,                          detections in the window
 *     "thinned": "none",                      what was left out to keep it small
 *     "t0": 29963400,                         minutes since 1970 (UTC); rows count from it
 *     "sats": ["NOAA-20", "NOAA-21", "Aqua"],
 *     "rows": [[lon, lat, minutes, sensor, sat, conf, frp, scan, track], …]
 *   }
 *
 *   sensor  0 VIIRS (375 m), 1 MODIS (1 km)
 *   sat     index into "sats", or -1 when the source doesn't say
 *   conf    0 low, 1 nominal, 2 high, or -1 when the source doesn't say
 *   frp     fire radiative power in megawatts, or null
 *   scan    the pixel's east–west size in km, or null
 *   track   the pixel's north–south size in km, or null
 *
 * Whatever reads it treats it as untrusted: decodeHeatFile checks the shape,
 * caps the count and skips rows that don't make sense.
 */

export const HEAT_FORMAT = 'carmanah-heat-detections'
export const HEAT_VERSION = 1

/** [west, south, east, north], degrees. */
export type Bbox = [number, number, number, number]

/**
 * BC plus a margin: fires cross into Alberta, Yukon, the NWT, the Alaska
 * panhandle and Washington, Idaho and Montana. BC runs from 48.3°N to 60°N
 * and from 139.1°W to 114.1°W; this reaches about 150 km past the north and
 * south borders, to the Alaska border in the west, and about 150 km into
 * Alberta in the south (more of northern Alberta, where the border bends west).
 */
export const BC_WITH_MARGIN: Bbox = [-141, 47.5, -112, 61.5]

/** Nick's rule for old fire data: "I don't think it would be longer than 4 or 5 days". */
export const MAX_AGE_HOURS = 120

/**
 * The most detections a file keeps. The worst day of 2023 had 139,629 in BC
 * plus the margin and the worst 5 days 211,865 (NRCan's 2023 archive, four
 * satellites). The newest are kept (see `thinned`), so a phone isn't asked to
 * draw a quarter of a million squares.
 */
export const MAX_DETECTIONS = 100_000

/** A file bigger than this isn't read (a full file is about 5 MB). */
export const MAX_FILE_BYTES = 16 * 1024 * 1024

export type HeatSourceId = 'nasa-firms' | 'nrcan-cwfis'
export const HEAT_SOURCES: readonly HeatSourceId[] = ['nasa-firms', 'nrcan-cwfis']

export type Sensor = 'viirs' | 'modis'
export const SENSORS: readonly Sensor[] = ['viirs', 'modis']

export type Confidence = 'low' | 'nominal' | 'high'
export const CONFIDENCES: readonly Confidence[] = ['low', 'nominal', 'high']

/**
 * What was left out to keep the file small:
 *   none     nothing
 *   repeats  where one spot was detected more than once, only the newest
 *   oldest   that, and then the oldest detections
 */
export type Thinned = 'none' | 'repeats' | 'oldest'
const THINNED: readonly Thinned[] = ['none', 'repeats', 'oldest']

export interface HeatDetection {
  lon: number
  lat: number
  /** When the satellite saw it, ms since 1970 (UTC). Minute precision. */
  t: number
  sensor: Sensor
  /** "NOAA-20", "Aqua"…; null when the source doesn't say. */
  sat: string | null
  conf: Confidence | null
  /** Fire radiative power, MW. */
  frp: number | null
  /** The pixel's east–west and north–south size, km. */
  scanKm: number | null
  trackKm: number | null
}

export interface HeatSet {
  source: HeatSourceId
  /** When the source's files were read, ms since 1970. */
  madeAt: number
  hours: number
  bbox: Bbox
  /** Detections in the window, before any were left out. */
  found: number
  thinned: Thinned
  /** Newest first. */
  detections: HeatDetection[]
}

/** Nominal pixel size, km, when the source doesn't give one. */
export const NOMINAL_KM: Record<Sensor, number> = { viirs: 0.375, modis: 1 }

// ---- Writing --------------------------------------------------------------------

const round = (n: number, places: number) => {
  const f = 10 ** places
  return Math.round(n * f) / f
}

/** The file's JSON as an object: what a daily feed's day file holds as its `data` (feed.ts). */
export interface HeatFileJson {
  format: typeof HEAT_FORMAT
  version: typeof HEAT_VERSION
  source: HeatSourceId
  madeAt: string
  hours: number
  bbox: Bbox
  found: number
  thinned: Thinned
  t0: number
  sats: string[]
  rows: (number | null)[][]
}

/** The file for a set, as an object (detections already newest first). */
export function heatFileJson(set: HeatSet): HeatFileJson {
  const { head, rows } = encodeParts(set)
  return { ...head, rows }
}

/** The file for a set (detections already newest first): one row to a line. */
export function encodeHeatFile(set: HeatSet): string {
  const { head, rows } = encodeParts(set)
  // One row to a line: still JSON, and a person can read it.
  const body = rows.map((r) => JSON.stringify(r)).join(',\n')
  return `${JSON.stringify(head).slice(0, -1)},"rows":[\n${body}\n]}\n`
}

function encodeParts(set: HeatSet): { head: Omit<HeatFileJson, 'rows'>; rows: (number | null)[][] } {
  const sats: string[] = []
  const satIndex = new Map<string, number>()
  let t0 = Infinity
  for (const d of set.detections) t0 = Math.min(t0, Math.floor(d.t / 60_000))
  if (!Number.isFinite(t0)) t0 = Math.floor(set.madeAt / 60_000)
  const rows = set.detections.map((d) => {
    let sat = -1
    if (d.sat) {
      sat = satIndex.get(d.sat) ?? -1
      if (sat < 0) {
        sat = sats.length
        sats.push(d.sat)
        satIndex.set(d.sat, sat)
      }
    }
    return [
      round(d.lon, 4),
      round(d.lat, 4),
      Math.round(d.t / 60_000) - t0,
      SENSORS.indexOf(d.sensor),
      sat,
      d.conf ? CONFIDENCES.indexOf(d.conf) : -1,
      d.frp == null ? null : round(d.frp, 1),
      d.scanKm == null ? null : round(d.scanKm, 2),
      d.trackKm == null ? null : round(d.trackKm, 2),
    ]
  })
  const head = {
    format: HEAT_FORMAT,
    version: HEAT_VERSION,
    source: set.source,
    madeAt: new Date(set.madeAt).toISOString(),
    hours: set.hours,
    bbox: set.bbox,
    found: set.found,
    thinned: set.thinned,
    t0,
    sats,
  } satisfies Omit<HeatFileJson, 'rows'>
  return { head, rows }
}

// ---- Reading --------------------------------------------------------------------

/** Why a file couldn't be read, in words for the screen. */
export class HeatFileError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const optional = (v: unknown, min: number, max: number): number | null | undefined =>
  v == null ? null : finite(v) && v >= min && v <= max ? v : undefined

/** Longest a pixel can be: MODIS at the edge of its swath is 4.8 km by 2 km. */
const MAX_PIXEL_KM = 10
/** Hotter than any wildfire pixel: something is wrong with the row. */
const MAX_FRP_MW = 100_000
/** A row this far from the file's own window (minutes) is not trusted. */
const SLACK_MIN = 24 * 60

export interface DecodeResult {
  set: HeatSet
  /** Rows that didn't make sense and were skipped. */
  skipped: number
}

/**
 * Read a heat detections file (text or parsed JSON). Throws HeatFileError when
 * it isn't one, or is from a newer version of the app. Bad rows are skipped,
 * and more than MAX_DETECTIONS are cut to the newest.
 */
export function decodeHeatFile(input: string | unknown): DecodeResult {
  let raw: unknown = input
  if (typeof input === 'string') {
    if (input.length > MAX_FILE_BYTES) throw new HeatFileError('The heat detections file is too big to read.')
    try {
      raw = JSON.parse(input)
    } catch {
      throw new HeatFileError("The heat detections file isn't readable.")
    }
  }
  if (!isObj(raw) || raw.format !== HEAT_FORMAT) throw new HeatFileError("That isn't a heat detections file.")
  if (raw.version !== HEAT_VERSION) {
    throw new HeatFileError(
      finite(raw.version) && raw.version > HEAT_VERSION
        ? 'The heat detections file is from a newer version of the app. Update the app to read it.'
        : "The heat detections file isn't readable.",
    )
  }
  const source = raw.source as HeatSourceId
  if (!HEAT_SOURCES.includes(source)) throw new HeatFileError("The heat detections file doesn't say where it came from.")
  const madeAt = typeof raw.madeAt === 'string' ? Date.parse(raw.madeAt) : NaN
  if (!Number.isFinite(madeAt)) throw new HeatFileError("The heat detections file doesn't say when it was made.")
  const hours = finite(raw.hours) && raw.hours > 0 && raw.hours <= 24 * 30 ? raw.hours : MAX_AGE_HOURS
  const bb = raw.bbox
  const bbox: Bbox =
    Array.isArray(bb) &&
    bb.length === 4 &&
    bb.every(finite) &&
    bb[0] >= -180 && bb[2] <= 180 && bb[1] >= -90 && bb[3] <= 90 && bb[0] < bb[2] && bb[1] < bb[3]
      ? [bb[0], bb[1], bb[2], bb[3]]
      : BC_WITH_MARGIN
  const t0 = raw.t0
  if (!finite(t0) || !Number.isInteger(t0)) throw new HeatFileError("The heat detections file isn't readable.")
  const sats = Array.isArray(raw.sats)
    ? raw.sats.slice(0, 64).map((s) => (typeof s === 'string' && /^[\w .()-]{1,32}$/.test(s) ? s : null))
    : []
  const rows = raw.rows
  if (!Array.isArray(rows)) throw new HeatFileError("The heat detections file isn't readable.")

  // Rows older than the window, or far newer than the file, aren't trusted.
  const madeMin = madeAt / 60_000
  const earliest = madeMin - hours * 60 - SLACK_MIN
  const latest = madeMin + SLACK_MIN
  const detections: HeatDetection[] = []
  let skipped = 0
  for (const row of rows) {
    if (detections.length >= MAX_DETECTIONS) break
    const d = readRow(row, t0, sats, earliest, latest)
    if (d) detections.push(d)
    else skipped++
  }
  // Newest first, whatever order the file was in.
  detections.sort((a, b) => b.t - a.t)
  const found = finite(raw.found) && raw.found >= detections.length ? Math.round(raw.found) : detections.length
  const thinned = THINNED.includes(raw.thinned as Thinned) ? (raw.thinned as Thinned) : 'none'
  const cut = rows.length > MAX_DETECTIONS
  return {
    set: { source, madeAt, hours, bbox, found, thinned: cut && thinned === 'none' ? 'oldest' : thinned, detections },
    skipped,
  }
}

function readRow(
  row: unknown,
  t0: number,
  sats: (string | null)[],
  earliest: number,
  latest: number,
): HeatDetection | null {
  if (!Array.isArray(row) || row.length < 6 || row.length > 16) return null
  const [lon, lat, min, sensorIx, satIx, confIx, frpRaw, scanRaw, trackRaw] = row
  if (!finite(lon) || !finite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) return null
  if (!finite(min) || !Number.isInteger(min)) return null
  const minute = t0 + min
  if (minute < earliest || minute > latest) return null
  if (sensorIx !== 0 && sensorIx !== 1) return null
  let sat: string | null = null
  if (satIx !== -1 && satIx != null) {
    if (!Number.isInteger(satIx) || typeof satIx !== 'number' || satIx < 0 || satIx >= sats.length) return null
    sat = sats[satIx]
  }
  let conf: Confidence | null = null
  if (confIx !== -1 && confIx != null) {
    if (confIx !== 0 && confIx !== 1 && confIx !== 2) return null
    conf = CONFIDENCES[confIx]
  }
  const frp = optional(frpRaw, 0, MAX_FRP_MW)
  const scanKm = optional(scanRaw, 0.01, MAX_PIXEL_KM)
  const trackKm = optional(trackRaw, 0.01, MAX_PIXEL_KM)
  if (frp === undefined || scanKm === undefined || trackKm === undefined) return null
  return { lon, lat, t: minute * 60_000, sensor: SENSORS[sensorIx], sat, conf, frp, scanKm, trackKm }
}
