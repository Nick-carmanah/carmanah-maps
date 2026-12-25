import type { Position } from 'geojson'
import * as mgrs from 'mgrs'
import { fromBcAlbers, inBcAlbersArea } from './albers'
import { distanceM } from './geodesic'
import { formatCoord, fromUtm, identifyCoordinate, parseCoordinate, toUtm, type CoordFormat } from './coords'

/**
 * Typing a position one part at a time (CoordSheet): which boxes each format
 * has, when a box is full and the next one takes over, what is wrong with
 * what was typed, and reading a whole position pasted from Avenza, Google
 * Maps or a radio log. No symbols are ever typed: 49 02 536 is enough.
 *
 * Latitude and longitude start as North and West (BC), and a longitude
 * written with no W and no minus sign is read as West.
 */

export interface EntryField {
  key: string
  /** Said in errors and to screen readers: "Latitude minutes". */
  label: string
  /** Most characters the box takes. */
  max: number
  /** Nothing more is expected, so the next box takes over. */
  full: (value: string) => boolean
  /** May be left empty (the decimals). */
  optional?: boolean
  /** Letters and digits (MGRS), not digits only. */
  letters?: boolean
  /** Printed before and after the box, so nobody types it. */
  before?: string
  after?: string
  /** Shown in the empty box. */
  hint: string
}

export interface EntryRow {
  caption: string
  /** N/S or E/W button at the end of the row, kept in this value. */
  hemisphere?: { key: 'ns' | 'ew'; options: readonly ['N', 'S'] | readonly ['W', 'E'] }
  fields: EntryField[]
}

/** What has been typed: field key → text, plus `ns` and `ew`. */
export type EntryValues = Record<string, string>

const length = (n: number) => (value: string) => value.length >= n
/** Minutes and seconds: "7" can only be 07. */
const sixty = (value: string) => value.length >= 2 || Number(value) > 5
/** Longitude: only 100 to 180 has a third digit. */
const lonDegrees = (value: string) => value.length >= (Number(value[0]) > 1 ? 2 : 3)
/** BC Albers metres: seven digits only from a million up. */
const albers = (value: string) => value.length >= (Number(value[0]) > 1 ? 6 : 7)
/** "10U", or "9U". */
const gridZone = (value: string) => /^\d{1,2}[A-Z]$/.test(value)

const NS = { key: 'ns', options: ['N', 'S'] } as const
const EW = { key: 'ew', options: ['W', 'E'] } as const

function angleRow(axis: 'lat' | 'lon', parts: 'dd' | 'ddm' | 'dms'): EntryRow {
  const lat = axis === 'lat'
  const caption = lat ? 'Latitude' : 'Longitude'
  const decimals = (after: string, full: number, max: number): EntryField => ({
    key: `${axis}F`,
    label: `${caption} decimals`,
    max,
    full: length(full),
    optional: true,
    before: '.',
    after,
    hint: 'dec',
  })
  const deg: EntryField = {
    key: `${axis}D`,
    label: `${caption} degrees`,
    max: lat ? 2 : 3,
    full: lat ? length(2) : lonDegrees,
    after: parts === 'dd' ? undefined : '°',
    hint: 'deg',
  }
  const min: EntryField = {
    key: `${axis}M`,
    label: `${caption} minutes`,
    max: 2,
    full: sixty,
    after: parts === 'ddm' ? undefined : "'",
    hint: 'min',
  }
  const sec: EntryField = {
    key: `${axis}S`,
    label: `${caption} seconds`,
    max: 2,
    full: sixty,
    hint: 'sec',
  }
  const fields =
    parts === 'dd'
      ? [deg, decimals('°', 5, 8)]
      : parts === 'ddm'
        ? [deg, min, decimals("'", 3, 5)]
        : [deg, min, sec, decimals('"', 1, 3)]
  return { caption, hemisphere: lat ? NS : EW, fields }
}

export const ENTRY_ROWS: Record<CoordFormat, EntryRow[]> = {
  dd: [angleRow('lat', 'dd'), angleRow('lon', 'dd')],
  ddm: [angleRow('lat', 'ddm'), angleRow('lon', 'ddm')],
  dms: [angleRow('lat', 'dms'), angleRow('lon', 'dms')],
  utm: [
    {
      caption: 'Zone and easting',
      fields: [
        { key: 'zone', label: 'Zone', max: 2, full: length(2), hint: 'zone' },
        { key: 'e', label: 'Easting', max: 6, full: length(6), after: 'm E', hint: '6 digits' },
      ],
    },
    {
      caption: 'Northing',
      fields: [{ key: 'n', label: 'Northing', max: 7, full: length(7), after: 'm N', hint: '7 digits' }],
    },
  ],
  mgrs: [
    {
      caption: 'Grid zone and square',
      fields: [
        { key: 'gzd', label: 'Grid zone', max: 3, full: gridZone, letters: true, hint: 'zone' },
        { key: 'sq', label: 'Square', max: 2, full: length(2), letters: true, hint: 'square' },
      ],
    },
    {
      caption: 'Easting and northing',
      fields: [
        { key: 'e', label: 'Easting', max: 5, full: length(5), hint: '5 digits' },
        { key: 'n', label: 'Northing', max: 5, full: length(5), hint: '5 digits' },
      ],
    },
  ],
  bcalbers: [
    {
      caption: 'Easting',
      fields: [{ key: 'e', label: 'Easting', max: 7, full: albers, after: 'm E', hint: '6 or 7 digits' }],
    },
    {
      caption: 'Northing',
      fields: [{ key: 'n', label: 'Northing', max: 7, full: albers, after: 'm N', hint: '6 or 7 digits' }],
    },
  ],
}

export const entryFields = (format: CoordFormat): EntryField[] => ENTRY_ROWS[format].flatMap((r) => r.fields)

/** Keep what the box takes: digits, or capitals and digits for MGRS. */
export function cleanField(field: EntryField, text: string): string {
  const kept = field.letters ? text.toUpperCase().replace(/[^A-Z0-9]/g, '') : text.replace(/\D/g, '')
  return kept.slice(0, field.max)
}

/**
 * A point or space was typed: on to the next box? Not from an empty one,
 * because the box before may have just handed over by itself ("49" then a
 * space). A space does skip empty decimals.
 */
export function separatorMoves(field: EntryField, value: string, separator: string): boolean {
  return value !== '' || (!!field.optional && separator !== '.' && separator !== ',')
}

/** Empty boxes, with what is almost always the same filled in: N, W, and the grid zone of `near`. */
export function blankEntry(format: CoordFormat, near: Position | null): EntryValues {
  const values: EntryValues = { ns: 'N', ew: 'W' }
  const zone = near && (format === 'utm' || format === 'mgrs') ? toUtm(near[1], near[0]) : null
  if (zone && format === 'utm') values.zone = String(zone.zone)
  if (zone && format === 'mgrs') values.gzd = `${zone.zone}${zone.band}`
  return values
}

/** The boxes for a known position, rounded as the app shows it everywhere else. */
export function fillEntry(format: CoordFormat, position: Position): EntryValues {
  const text = formatCoord(position, format)
  const values: EntryValues = { ns: position[1] < 0 ? 'S' : 'N', ew: position[0] > 0 ? 'E' : 'W' }
  const n: string[] = text.match(/\d+/g) ?? []
  switch (format) {
    case 'dd':
      return { ...values, latD: n[0], latF: n[1], lonD: n[2], lonF: n[3] }
    case 'ddm':
      return { ...values, latD: n[0], latM: n[1], latF: n[2], lonD: n[3], lonM: n[4], lonF: n[5] }
    case 'dms':
      return {
        ...values,
        ...{ latD: n[0], latM: n[1], latS: n[2], latF: n[3] },
        ...{ lonD: n[4], lonM: n[5], lonS: n[6], lonF: n[7] },
      }
    case 'utm': {
      // The boxes are for the northern half of the world.
      const m = position[1] < 0 ? null : /^(\d+)[A-Z] (\d+)E (\d+)N$/.exec(text)
      return m ? { ...values, zone: m[1], e: m[2], n: m[3] } : values
    }
    case 'mgrs': {
      const m = /^(\d+[A-Z])([A-Z]{2})(\d{5})(\d{5})$/.exec(text)
      return m ? { ...values, gzd: m[1], sq: m[2], e: m[3], n: m[4] } : values
    }
    case 'bcalbers':
      return { ...values, e: n[0], n: n[1] }
  }
}

export interface EntryReading {
  /** The position, once every needed box is filled and right. */
  position: Position | null
  /** Boxes whose contents can't be right, and why. */
  errors: Record<string, string>
  /** The first box still to fill in, and what it needs. */
  missing: { key: string; message: string } | null
}

/** What the boxes say so far. */
export function readEntry(format: CoordFormat, values: EntryValues): EntryReading {
  const errors: Record<string, string> = {}
  const v = (key: string) => values[key] ?? ''
  const num = (key: string) => Number(v(key) || 0)
  let missing: EntryReading['missing'] = null
  const need = (key: string, message: string) => {
    missing ??= { key, message }
  }
  for (const f of entryFields(format)) if (!f.optional && !v(f.key)) need(f.key, `${f.label} is empty`)

  const angle = (axis: 'lat' | 'lon', limit: number) => {
    const name = axis === 'lat' ? 'Latitude' : 'Longitude'
    if (num(`${axis}M`) >= 60) errors[`${axis}M`] = 'Minutes go from 0 to 59'
    if (num(`${axis}S`) >= 60) errors[`${axis}S`] = 'Seconds go from 0 to 59'
    const f = v(`${axis}F`) ? Number(`0.${v(`${axis}F`)}`) : 0
    const deg =
      format === 'dd'
        ? num(`${axis}D`) + f
        : format === 'ddm'
          ? num(`${axis}D`) + (num(`${axis}M`) + f) / 60
          : num(`${axis}D`) + num(`${axis}M`) / 60 + (num(`${axis}S`) + f) / 3600
    if (deg > limit) errors[`${axis}D`] = `${name} goes up to ${limit}°`
    return deg
  }

  let position: Position | null = null
  switch (format) {
    case 'dd':
    case 'ddm':
    case 'dms': {
      const lat = angle('lat', 90)
      const lon = angle('lon', 180)
      position = [v('ew') === 'E' ? lon : -lon, v('ns') === 'S' ? -lat : lat]
      break
    }
    case 'utm': {
      if (v('zone') && (num('zone') < 1 || num('zone') > 60)) errors.zone = 'Zones go from 1 to 60. BC is 7 to 11.'
      if (v('e') && v('e').length < 6) need('e', 'Easting needs 6 digits')
      else if (v('e') && (num('e') < 100_000 || num('e') > 900_000)) errors.e = 'Easting goes from 100000 to 900000'
      if (v('n') && v('n').length < 7) need('n', 'Northing needs 7 digits')
      else if (num('n') > 9_350_000) errors.n = 'Northing is too big'
      // Zone and hemisphere fix the place; the band letter only names it.
      if (!missing && !Object.keys(errors).length)
        position = fromUtm({ zone: num('zone'), band: 'N', easting: num('e'), northing: num('n') })
      break
    }
    case 'mgrs': {
      if (v('gzd').length > 1 && !/^\d{1,2}[C-HJ-NP-X]$/.test(v('gzd'))) {
        if (/^\d{1,2}$/.test(v('gzd'))) need('gzd', 'Grid zone needs its letter, like 10U')
        else errors.gzd = 'Grid zone is a number and a letter, like 10U'
      }
      if (v('sq') && !/^[A-HJ-NP-Z]{1,2}$/.test(v('sq'))) errors.sq = 'Square is two letters, like EV'
      else if (v('sq').length === 1) need('sq', 'Square needs two letters')
      if (v('e') && v('n') && v('e').length !== v('n').length) need('n', 'Easting and northing need the same number of digits')
      if (!missing && !Object.keys(errors).length) {
        position = parseCoordinate(`${v('gzd')}${v('sq')}${v('e')}${v('n')}`)
        if (!position || !sameSquare(position, v('gzd'), v('sq'))) {
          errors.sq = `Zone ${v('gzd')} has no square ${v('sq')}`
          position = null
        }
      }
      break
    }
    case 'bcalbers': {
      if (v('e') && v('e').length < 6) need('e', 'Easting needs 6 or 7 digits')
      if (v('n') && v('n').length < 6) need('n', 'Northing needs 6 or 7 digits')
      if (!missing) {
        position = fromBcAlbers(num('e'), num('n'))
        if (!position || !inBcAlbersArea(position)) {
          errors.e = 'Those BC Albers metres are outside BC'
          position = null
        }
      }
      break
    }
  }
  return { position: missing || Object.keys(errors).length ? null : position, errors, missing }
}

function sameSquare([lng, lat]: Position, gzd: string, sq: string): boolean {
  try {
    const m = /^0?(\d+[A-Z])([A-Z]{2})/.exec(mgrs.forward([lng, lat], 5))
    return m?.[1] === gzd.replace(/^0/, '') && m?.[2] === sq
  } catch {
    return false
  }
}

/** The box holding the grid zone. blankEntry fills it from the map, so it can be wrong without being typed. */
export const ZONE_KEY: Partial<Record<CoordFormat, string>> = { utm: 'zone', mgrs: 'gzd' }

/**
 * Farther than this from everything we know of, the zone gets a second look.
 * The same numbers one zone over are 330 km (north BC) to 440 km away.
 */
const FAR_M = 150_000
const BANDS = 'CDEFGHJKLMNPQRSTUVWX'

export interface ZoneDoubt {
  /** How far away the position is; null when this zone has no such place (MGRS). */
  farM: number | null
  /** The zone beside it where the same numbers are close by. */
  better: { zone: string; distanceM: number } | null
}

/**
 * Is the grid zone right? Null when nothing speaks against it. `near`: the
 * places the position should be near one of (the map, the last GPS position).
 */
export function doubtZone(format: CoordFormat, values: EntryValues, near: Position[]): ZoneDoubt | null {
  const key = ZONE_KEY[format]
  if (!key || !near.length) return null
  const zone = values[key] ?? ''
  const away = (z: string): number | null => {
    const { position } = readEntry(format, { ...values, [key]: z })
    return position && Math.min(...near.map((p) => distanceM(p, position)))
  }
  const farM = away(zone)
  if (farM != null && farM < FAR_M) return null
  let better: ZoneDoubt['better'] = null
  for (const z of zonesBeside(zone)) {
    const d = away(z)
    if (d != null && d < FAR_M && (!better || d < better.distanceM)) better = { zone: z, distanceM: d }
  }
  return farM != null || better ? { farM, better } : null
}

/** "10" → 9, 11. "10U" → 9U, 11U and the bands south and north of it, 10T and 10V. */
function zonesBeside(zone: string): string[] {
  const m = /^(\d{1,2})([A-Z]?)$/.exec(zone)
  if (!m) return []
  const n = Number(m[1])
  const sides = [n - 1, n + 1].filter((z) => z >= 1 && z <= 60).map((z) => `${z}${m[2]}`)
  const band = m[2] ? BANDS.indexOf(m[2]) : -1
  const bands = band < 0 ? [] : [BANDS[band - 1], BANDS[band + 1]].filter(Boolean).map((b) => `${n}${b}`)
  return [...sides, ...bands]
}

/** Roughly BC with its edges: anything else is worth a second look, not an error. */
export function inBc([lng, lat]: Position): boolean {
  return lat >= 48.2 && lat <= 60.1 && lng >= -139.1 && lng <= -114
}

export interface PastedPosition {
  position: Position
  format: CoordFormat
  /** The longitude had no W or minus sign, and was read as West. */
  assumedWest: boolean
}

/** A number as map links write it. */
const N = String.raw`(-?\d+(?:\.\d+)?)`
/** Where map links keep the place, best first: a dropped pin, a search, the view. */
const LINK_PATTERNS = [
  new RegExp(`!3d${N}!4d${N}`),
  new RegExp(String.raw`[?&](?:q|query|ll|sll|destination|daddr|center|mlat)=(?:loc:)?${N}(?:,|&mlon=)\s*${N}`),
  new RegExp(String.raw`^geo:${N},${N}`, 'i'),
  new RegExp(String.raw`/(?:place|search|dir)/${N},\+?${N}`),
  new RegExp(`@${N},${N}`),
]

function fromLink(text: string): PastedPosition | null {
  if (!/(?:https?:|geo:|maps\.)/i.test(text)) return null
  let link = text
  try {
    link = decodeURIComponent(text)
  } catch {
    // not encoded properly: read it as it is
  }
  for (const p of LINK_PATTERNS) {
    const m = p.exec(link)
    if (!m) continue
    const [lat, lng] = [Number(m[1]), Number(m[2])]
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { position: [lng, lat], format: 'dd', assumedWest: false }
  }
  return null
}

/** Words people and other apps write around the numbers, as symbols or nothing. */
function plain(text: string): string {
  return text
    .toUpperCase()
    .replace(/[−–—]/g, '-')
    .replace(/[()[\]]/g, ' ')
    .replace(/\b(?:LATITUDE|LONGITUDE|LAT|LONG|LON|LNG|WGS\s?-?84|COORDINATES?|POSITION|LOCATION)\b\.?\s*[:=]?/g, ' ')
    .replace(/\s*\b(?:POINT|DECIMAL|DOT)\b\s*/g, '.')
    .replace(/\s*\b(?:DEGREES?|DEG)\b\.?/g, '° ')
    .replace(/\s*\b(?:MINUTES?|MINS?)\b\.?/g, "' ")
    .replace(/\s*\b(?:SECONDS?|SECS?)\b\.?/g, '" ')
    .replace(/\bNORTH\b/g, 'N')
    .replace(/\bSOUTH\b/g, 'S')
    .replace(/\bEAST\b/g, 'E')
    .replace(/\bWEST\b/g, 'W')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+,/g, ',')
    .replace(/^[\s,;:]+|[\s,;:.]+$/g, '')
}

function readPlain(s: string): PastedPosition | null {
  const hit = identifyCoordinate(s)
  if (!hit) return null
  const [lng, lat] = hit.position
  const angles = hit.format === 'dd' || hit.format === 'ddm' || hit.format === 'dms'
  // No W, E or minus sign: crews leave the W off, so it's this side of the world.
  const assumedWest = angles && lng >= 52 && lat > 0 && !/[EW-]/.test(s)
  return { ...hit, position: assumedWest ? [-lng, lat] : hit.position, assumedWest }
}

/**
 * A whole position from pasted or typed text: any format the app shows, a
 * Google or Apple Maps link, or a message with one position in it ("Smoke at
 * 49 02.536N, 122 17.908W, 2 ha"). Null when it isn't one.
 */
export function parseEntry(text: string): PastedPosition | null {
  const link = fromLink(text.trim())
  if (link) return link
  const s = plain(text)
  if (!s) return null
  const whole = readPlain(s)
  if (whole) return whole
  // Drop words from both ends until a position is left. A name with numbers
  // in it ("WP 12 14") mustn't become a place, so the result has to be in BC.
  const words = s.split(' ')
  if (words.length < 2 || words.length > 40) return null
  for (let size = Math.min(words.length - 1, 12); size >= 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const part = words.slice(i, i + size).join(' ').replace(/^[\s,;:]+|[\s,;:.]+$/g, '')
      const hit = /\d/.test(part) ? readPlain(part) : null
      if (hit && inBc(hit.position)) return hit
    }
  }
  return null
}
