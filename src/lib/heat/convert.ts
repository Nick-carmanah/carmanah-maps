/**
 * The converter: a source's own heat detection files in, the small file the
 * phone reads out (format.ts). Pure functions; scripts/heat/convert.ts runs
 * them on files by hand, and the daily job can run the same.
 *
 * Reads:
 *   NASA FIRMS  the regional active fire CSVs ("…_Canada_7d.csv" and the
 *               like) for VIIRS (NOAA-20, NOAA-21, Suomi NPP) and MODIS
 *               (Aqua, Terra), and the area API's CSV, which has the same
 *               columns.
 *   NRCan CWFIS the daily hotspot CSVs (downloads/hotspots/YYYYMMDD.csv) and
 *               the yearly archive's, which has more columns.
 *
 * What it reads is untrusted: the caller caps the size (MAX_INPUT_BYTES), the
 * header has to be one of these, and a row that doesn't make sense is
 * skipped and counted, never fatal.
 */
import {
  BC_WITH_MARGIN,
  MAX_AGE_HOURS,
  MAX_DETECTIONS,
  type Bbox,
  type Confidence,
  type HeatDetection,
  type HeatSet,
  type HeatSourceId,
  type Sensor,
  type Thinned,
} from './format.ts'

/** A source file bigger than this isn't read. FIRMS's 7-day Canada file on a bad week is tens of MB. */
export const MAX_INPUT_BYTES = 256 * 1024 * 1024

/** What a header says the file is. */
export type InputKind = 'firms-viirs' | 'firms-modis' | 'cwfis'

export const SOURCE_OF: Record<InputKind, HeatSourceId> = {
  'firms-viirs': 'nasa-firms',
  'firms-modis': 'nasa-firms',
  cwfis: 'nrcan-cwfis',
}

/** Why rows were left out, counted. */
export interface ConvertCounts {
  rows: number
  /** Not readable: a missing or impossible value. */
  bad: number
  outside: number
  /** Older than the window, or later than the file was made (a clock gone wrong). */
  tooOld: number
  tooNew: number
  /** The same detection in two files (FIRMS's Canada and USA files overlap). */
  repeated: number
  /** Not VIIRS or MODIS (CWFIS's older AVHRR rows). */
  otherSensor: number
}

export const emptyCounts = (): ConvertCounts => ({
  rows: 0,
  bad: 0,
  outside: 0,
  tooOld: 0,
  tooNew: 0,
  repeated: 0,
  otherSensor: 0,
})

// ---- CSV --------------------------------------------------------------------------

/**
 * Split one CSV line. These sources don't quote, but a quoted field is read
 * properly anyway; a quote that never closes ends the field at the line's end.
 */
export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',')
  const out: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      out.push(field)
      field = ''
    } else field += c
  }
  out.push(field)
  return out
}

/** The kind of file a header line belongs to, or null. Names are trimmed and lower-cased (CWFIS writes "lat, lon, …"). */
export function inputKind(header: string[]): InputKind | null {
  const h = new Set(header.map((c) => c.trim().toLowerCase()))
  const has = (...names: string[]) => names.every((n) => h.has(n))
  if (has('latitude', 'longitude', 'acq_date', 'acq_time')) {
    if (h.has('bright_ti4')) return 'firms-viirs'
    if (h.has('brightness') || h.has('bright_t31')) return 'firms-modis'
    return null
  }
  if (has('lat', 'lon', 'rep_date', 'sensor')) return 'cwfis'
  return null
}

// ---- Rows -------------------------------------------------------------------------

/**
 * FIRMS's satellite codes, and CWFIS's names, as the screen says them. A Map,
 * so a code from a file ("constructor") finds a name or nothing.
 */
const SATELLITES = new Map<string, string>(Object.entries({
  n: 'Suomi NPP',
  npp: 'Suomi NPP',
  'suomi npp': 'Suomi NPP',
  's-npp': 'Suomi NPP',
  snpp: 'Suomi NPP',
  n20: 'NOAA-20',
  '1': 'NOAA-20',
  j1: 'NOAA-20',
  'noaa-20': 'NOAA-20',
  'noaa 20': 'NOAA-20',
  n21: 'NOAA-21',
  '2': 'NOAA-21',
  j2: 'NOAA-21',
  'noaa-21': 'NOAA-21',
  'noaa 21': 'NOAA-21',
  a: 'Aqua',
  aqua: 'Aqua',
  t: 'Terra',
  terra: 'Terra',
}))

export function satelliteName(code: string): string | null {
  return SATELLITES.get(code.trim().toLowerCase()) ?? null
}

/**
 * Confidence as low, nominal or high. VIIRS writes it as a word or a letter;
 * MODIS as a percent, which its user guide puts in the same three classes:
 * below 30 low, 30 to 79 nominal, 80 and up high.
 */
export function confidenceOf(raw: string): Confidence | null {
  const v = raw.trim().toLowerCase()
  if (v === 'l' || v === 'low') return 'low'
  if (v === 'n' || v === 'nominal') return 'nominal'
  if (v === 'h' || v === 'high') return 'high'
  if (/^\d{1,3}(\.\d+)?$/.test(v)) {
    const pct = Number(v)
    if (pct > 100) return null
    return pct < 30 ? 'low' : pct < 80 ? 'nominal' : 'high'
  }
  return null
}

const num = (raw: string | undefined): number | null => {
  if (raw == null) return null
  const v = raw.trim()
  if (!v || !/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v)) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** "2026-07-15" + "0748" (or "748") as UTC ms. */
export function firmsTime(date: string, time: string): number | null {
  const d = date.trim()
  const t = time.trim().padStart(4, '0')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{4}$/.test(t)) return null
  const hh = Number(t.slice(0, 2))
  const mm = Number(t.slice(2))
  if (hh > 23 || mm > 59) return null
  const ms = Date.parse(`${d}T${t.slice(0, 2)}:${t.slice(2)}:00Z`)
  return Number.isFinite(ms) ? ms : null
}

/** CWFIS's "2026-07-15 09:23:00" (UTC; seconds optional). */
export function cwfisTime(raw: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw.trim())
  if (!m) return null
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}Z`)
  return Number.isFinite(ms) ? ms : null
}

const pixel = (raw: string | undefined): number | null => {
  const n = num(raw)
  return n != null && n > 0 && n <= 10 ? n : null
}

type Row = (cells: string[]) => HeatDetection | 'bad' | 'other-sensor'

/** How to read each row of a file with this header. */
export function rowReader(kind: InputKind, header: string[]): Row {
  const col = new Map(header.map((c, i) => [c.trim().toLowerCase(), i]))
  const get = (cells: string[], name: string) => {
    const i = col.get(name)
    return i == null ? undefined : cells[i]
  }
  const position = (cells: string[], latName: string, lonName: string) => {
    const lat = num(get(cells, latName))
    const lon = num(get(cells, lonName))
    if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
    return { lat, lon }
  }
  if (kind === 'cwfis') {
    return (cells) => {
      const at = position(cells, 'lat', 'lon')
      const t = cwfisTime(get(cells, 'rep_date') ?? '')
      if (!at || t == null) return 'bad'
      const sensorRaw = (get(cells, 'sensor') ?? '').trim().toUpperCase()
      const sensor: Sensor | null = sensorRaw.startsWith('VIIRS') ? 'viirs' : sensorRaw.startsWith('MODIS') ? 'modis' : null
      if (!sensor) return 'other-sensor'
      const frp = num(get(cells, 'frp'))
      return {
        ...at,
        t,
        sensor,
        sat: satelliteName(get(cells, 'satellite') ?? ''),
        conf: null,
        frp: frp != null && frp >= 0 ? frp : null,
        scanKm: null,
        trackKm: null,
      }
    }
  }
  const sensor: Sensor = kind === 'firms-viirs' ? 'viirs' : 'modis'
  return (cells) => {
    const at = position(cells, 'latitude', 'longitude')
    const t = firmsTime(get(cells, 'acq_date') ?? '', get(cells, 'acq_time') ?? '')
    if (!at || t == null) return 'bad'
    const frp = num(get(cells, 'frp'))
    return {
      ...at,
      t,
      sensor,
      sat: satelliteName(get(cells, 'satellite') ?? ''),
      conf: confidenceOf(get(cells, 'confidence') ?? ''),
      frp: frp != null && frp >= 0 ? frp : null,
      scanKm: pixel(get(cells, 'scan')),
      trackKm: pixel(get(cells, 'track')),
    }
  }
}

// ---- Putting it together -------------------------------------------------------------

export interface ConvertOptions {
  /** When the source's files were read: the window ends here. */
  madeAt: number
  /** How far back the window reaches, hours (MAX_AGE_HOURS unless said)… */
  hours?: number
  /** …or exactly where it starts, ms (a daily feed's file: feed.ts). */
  from?: number
  bbox?: Bbox
  max?: number
}

/** The window's length in hours, as the file records it. */
export const windowHours = (opts: ConvertOptions): number =>
  opts.from != null ? Math.max(1, Math.ceil((opts.madeAt - opts.from) / 3_600_000)) : (opts.hours ?? MAX_AGE_HOURS)

/** The detections of one file that fall in the window, and what was left out. */
export function readSourceFile(text: string, opts: ConvertOptions, counts: ConvertCounts = emptyCounts()) {
  if (text.length > MAX_INPUT_BYTES) throw new Error('This file is too big to read.')
  const [w, s, e, n] = opts.bbox ?? BC_WITH_MARGIN
  const from = opts.from ?? opts.madeAt - windowHours(opts) * 3_600_000
  // A detection a little after the file's time is a clock difference, not an error.
  const until = opts.madeAt + 3_600_000
  // Lines without the line breaks, and without a byte-order mark.
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const header = splitCsvLine(lines[0] ?? '')
  const kind = inputKind(header)
  if (!kind) throw new Error("This isn't a NASA FIRMS or NRCan CWFIS hotspot file (its first line doesn't match).")
  const read = rowReader(kind, header)
  const detections: HeatDetection[] = []
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    counts.rows++
    const d = read(splitCsvLine(line))
    if (d === 'bad') counts.bad++
    else if (d === 'other-sensor') counts.otherSensor++
    else if (d.lon < w || d.lon > e || d.lat < s || d.lat > n) counts.outside++
    else if (d.t < from) counts.tooOld++
    else if (d.t > until) counts.tooNew++
    else detections.push(d)
  }
  return { kind, source: SOURCE_OF[kind], detections, counts }
}

const sameKey = (d: HeatDetection) => `${d.sensor}|${d.sat ?? ''}|${d.t}|${d.lon.toFixed(4)}|${d.lat.toFixed(4)}`

/** Newest first; the same time by place, so the file is the same for the same input. */
export function newestFirst(a: HeatDetection, b: HeatDetection): number {
  return b.t - a.t || a.lat - b.lat || a.lon - b.lon
}

/** About 400 m: where one spot was detected more than once, the newest stays (when there are too many). */
const CELL_DEG = 0.0036

/**
 * Keep at most `max`, newest first. First, where a spot was detected more
 * than once, only the newest; then, if that is still too many, the newest.
 */
export function thin(sorted: HeatDetection[], max: number): { kept: HeatDetection[]; thinned: Thinned } {
  if (sorted.length <= max) return { kept: sorted, thinned: 'none' }
  const seen = new Set<string>()
  const kept: HeatDetection[] = []
  for (const d of sorted) {
    const cosLat = Math.max(0.2, Math.cos((d.lat * Math.PI) / 180))
    const key = `${Math.round(d.lat / CELL_DEG)}|${Math.round((d.lon * cosLat) / CELL_DEG)}`
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(d)
  }
  if (kept.length <= max) return { kept, thinned: 'repeats' }
  return { kept: kept.slice(0, max), thinned: 'oldest' }
}

/**
 * The set for the phone, from one or more files of one source (FIRMS's
 * NOAA-20, NOAA-21 and Aqua files, say). Throws when the files are from two
 * sources: the map credits one.
 */
export function convertFiles(texts: string[], opts: ConvertOptions): { set: HeatSet; counts: ConvertCounts; perFile: ConvertCounts[] } {
  const counts = emptyCounts()
  const perFile: ConvertCounts[] = []
  let source: HeatSourceId | null = null
  const all: HeatDetection[] = []
  const seen = new Set<string>()
  for (const text of texts) {
    const file = readSourceFile(text, opts)
    perFile.push(file.counts)
    for (const k of Object.keys(counts) as (keyof ConvertCounts)[]) counts[k] += file.counts[k]
    if (source && file.source !== source) throw new Error('These files are from two different sources. Convert each on its own.')
    source = file.source
    for (const d of file.detections) {
      const key = sameKey(d)
      if (seen.has(key)) {
        counts.repeated++
        continue
      }
      seen.add(key)
      all.push(d)
    }
  }
  // Each file's own rows (`repeated` counts in the totals only: a repeat is the later file's).
  if (!source) throw new Error('No files to convert.')
  all.sort(newestFirst)
  const { kept, thinned } = thin(all, opts.max ?? MAX_DETECTIONS)
  return {
    set: {
      source,
      madeAt: opts.madeAt,
      hours: windowHours(opts),
      bbox: opts.bbox ?? BC_WITH_MARGIN,
      found: all.length,
      thinned,
      detections: kept,
    },
    counts,
    perFile,
  }
}
