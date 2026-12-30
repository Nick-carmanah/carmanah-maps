/**
 * Every import lands in editable layers: KML/KMZ (kml.ts), GPX, CSV,
 * zipped shapefile and GeoJSON. Liberal in what it reads: the file
 * extension is only a hint, archives and text are sniffed. On a phone the
 * picker lets any file through (import-accept.ts), so a file that is none
 * of these gets one plain message, and a PDF is told apart by its content
 * (isPdfFile) so the caller can send it to the GeoPDF importer.
 */
import { gpx } from '@tmcw/togeojson'
import { unzipSync } from 'fflate'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { parseCsv } from './csv'
import { decodeXml, htmlToText, NOT_KML, parseKmlBytes, parseKmz, parseXml } from './kml'
import {
  attrToText,
  ImportBuilder,
  inferAttrType,
  normalizeToSchema,
  schemaFromFeatures,
  type ImportResult,
  type Layer,
  type LayerSource,
} from './layers'
import { parseCoordinate } from './coords'
import { isPdfBytes, PDF_HEADER_WINDOW } from './pdf-sniff'
import { isOwnCsvHeader, isOwnGpxCreator, symbolFromText, symbolKeyFromName } from './symbols'
import { ANSWER_WAIT_MS, fetchWithin, netFailure } from './net'
import { builtHosts, linkMayFetch } from './page-hosts'
import { EMBEDDED } from './embedded'
import type { PageHost } from './hosts'

type Ctx = { fileName: string; url?: string }

/** A layer name from a file name. Avenza's end in a space: "Name of layer .kml". */
const stripExtension = (name: string) =>
  name.replace(/\.(kml|kmz|gpx|zip|shp|csv|tsv|txt|geojson|json)$/i, '').trim()

// ---------- GeoJSON (also shapefiles, and the old read-only overlays) ----------

/** Properties that carry style or bookkeeping, not attributes. */
const RESERVED = new Set([
  'time', 'timestamp', 'timespan', 'styleUrl', 'styleHash', 'styleMapHash', 'visibility', 'coordinateProperties',
  '@geometry-type', '_gpxType', 'links', 'sym', 'icon', 'icon-color', 'icon-opacity',
  'icon-scale', 'icon-offset', 'icon-offset-units', 'icon-heading', 'label-color',
  'label-opacity', 'label-scale', 'marker-color', 'marker-symbol', 'marker-size',
  'stroke', 'stroke-width', 'stroke-opacity', 'fill', 'fill-opacity',
])

const NAME_KEYS = ['name', 'Name', 'NAME', 'title', 'Title', 'TITLE', 'label', 'Label', 'LABEL']
const NOTES_KEYS = ['description', 'Description', 'DESCRIPTION', 'desc', 'notes', 'Notes', 'cmt']

function hexColor(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^#?([0-9a-f]{6})$/i.exec(v.trim()) ?? /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v.trim())
  if (!m) return undefined
  return m.length === 2
    ? `#${m[1].toLowerCase()}`
    : `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase()
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

/** The furthest a JavaScript date reaches either side of 1970, in ms. */
const DATE_LIMIT_MS = 8.64e15

/** A time from a file, in ms; undefined when it isn't one a date can hold (exports write every time out as a date). */
const toMs = (v: unknown): number | undefined => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined
  const t = typeof v === 'number' ? v : Date.parse(v)
  return Number.isFinite(t) && Math.abs(t) <= DATE_LIMIT_MS ? t : undefined
}

/** Add GeoJSON features to a layer, keeping attributes, simplestyle styles,
 * names, descriptions and per-vertex times. Sets the layer schema from the
 * (typed) property values. `fromThisApp`: the file was written by this app
 * (a GPX of ours), so a symbol key this version doesn't know is kept. */
export function addGeoJsonFeatures(b: ImportBuilder, layer: Layer, features: Feature[], fromThisApp = false) {
  const typed = new Map<string, unknown[]>()
  const added = []
  for (const f of features) {
    const p = (f.properties ?? {}) as Record<string, unknown>
    const nameKey = NAME_KEYS.find((k) => typeof p[k] === 'string' || typeof p[k] === 'number')
    const notesKey = NOTES_KEYS.find((k) => typeof p[k] === 'string')
    if (Array.isArray(p.links)) {
      const hrefs = (p.links as { href?: string }[]).map((l) => l.href).filter(Boolean)
      if (hrefs.length) p.Link = hrefs.join(' ')
    }
    const attributes: { k: string; v: string }[] = []
    for (const [k, v] of Object.entries(p)) {
      if (RESERVED.has(k) || k === nameKey || k === notesKey) continue
      if (!typed.has(k)) typed.set(k, [])
      typed.get(k)!.push(v)
      const text = attrToText(v).trim()
      if (text) attributes.push({ k, v: text })
    }
    const rawTimes = (p.coordinateProperties as { times?: unknown } | undefined)?.times
    const times = Array.isArray(rawTimes)
      ? Array.isArray(rawTimes[0])
        ? (rawTimes as unknown[][]).map((part) => part.map((t) => toMs(t) ?? NaN))
        : (rawTimes as unknown[]).map((t) => toMs(t) ?? NaN)
      : undefined
    const timesOk = times && times.flat().every(Number.isFinite)
    const desc = notesKey ? (p[notesKey] as string) : undefined
    const created = toMs(p.time ?? p.timestamp)
    const isPoint = f.geometry?.type === 'Point' || f.geometry?.type === 'MultiPoint'
    const color = hexColor(isPoint ? (p['marker-color'] ?? p['icon-color']) : p.stroke) ?? hexColor(p.fill)
    // A GPX <sym> (or a GeoJSON "marker-symbol") names one of our symbols by
    // key or by name. A key this version doesn't know is kept only from a
    // file this app wrote; another app's own word names nothing. Neither has
    // to be text: a GeoJSON property can be a number or an object.
    const sym =
      typeof p.sym === 'string' && p.sym.trim()
        ? symbolFromText(p.sym, fromThisApp)
        : symbolKeyFromName(p['marker-symbol'])
    const parts = b.addGeometry(layer.id, f.geometry as Geometry, {
      name: nameKey ? String(p[nameKey]) : '',
      notes: desc ? htmlToText(desc) : '',
      attributes: attributes.length ? attributes : undefined,
      times: timesOk ? times : undefined,
      ...(color ? { color } : {}),
      ...(sym ? { symbol: sym } : {}),
      ...(created !== undefined ? { createdAt: created, updatedAt: created } : {}),
    })
    for (const part of parts) {
      const w = num(p['stroke-width'])
      if (part.kind !== 'pin' && w !== undefined) part.width = w
      if (part.kind === 'area') {
        const fill = hexColor(p.fill)
        if (fill) part.fill = fill
        const fo = num(p['fill-opacity'])
        if (fo !== undefined) part.fillOpacity = fo
      }
    }
    added.push(...parts)
  }
  layer.schema = schemaFromFeatures(added, typed)
  normalizeToSchema(added, layer.schema)
  const first = added.find((f) => f.kind !== 'pin') ?? added[0]
  if (first) {
    layer.style = { color: first.color }
    if (first.width !== undefined) layer.style.width = first.width
  }
}

/** `mustHaveFeatures`: a file someone opened, where nothing usable is an
 * error (saying how many items were skipped) rather than an empty layer. */
export function geojsonToImport(
  name: string,
  data: unknown,
  source: Omit<LayerSource, 'importedAt'> & { importedAt?: number },
  mustHaveFeatures = false,
): ImportResult {
  const b = new ImportBuilder(source)
  const layer = b.addLayer(name)
  addGeoJsonFeatures(b, layer, geojsonFeatures(data))
  if (mustHaveFeatures && !b.features.length) {
    const skipped = b.skippedText()
    throw new Error(`GeoJSON contains no map features${skipped ? `: ${skipped}` : ''}`)
  }
  return b.result(name)
}

function geojsonFeatures(data: unknown): Feature[] {
  const d = data as { type?: string; features?: Feature[]; geometry?: Geometry }
  if (d?.type === 'FeatureCollection') return d.features ?? []
  if (d?.type === 'Feature') return [d as Feature]
  if (d?.type && 'coordinates' in (d as object)) return [{ type: 'Feature', properties: {}, geometry: d as Geometry }]
  if (d?.type === 'GeometryCollection') return [{ type: 'Feature', properties: {}, geometry: d as Geometry }]
  throw new Error('Not a GeoJSON file')
}

// ---------- GPX ----------

export function parseGpxBytes(bytes: Uint8Array, ctx: Ctx): ImportResult {
  const dom = parseXml(decodeXml(bytes), 'GPX')
  const fc = gpx(dom) as FeatureCollection
  const meta = dom.getElementsByTagNameNS('*', 'metadata')[0]
  const metaName = meta
    ? Array.from(meta.childNodes).find((n) => (n as Element).localName === 'name')?.textContent?.trim()
    : undefined
  const name = metaName || stripExtension(ctx.fileName)
  const b = new ImportBuilder({ kind: 'import', fileName: ctx.fileName, format: 'gpx', url: ctx.url })
  const layer = b.addLayer(name)
  // GPX <type> is a free-text category; keep it as a "Type" attribute.
  for (const f of fc.features) {
    const p = f.properties ?? {}
    if (typeof p.type === 'string' && p.type) p.Type = p.type
    delete p.type
    delete p.keywords
  }
  addGeoJsonFeatures(b, layer, fc.features, isOwnGpxCreator(dom.documentElement?.getAttribute('creator')))
  const result = b.result(name)
  if (!result.features.length) throw new Error('GPX contains no map features')
  return result
}

// ---------- CSV ----------

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '')

const LAT = ['lat', 'latitude', 'y', 'latdd', 'latitudedd', 'ycoord', 'ycoordinate', 'decimallatitude', 'gpslatitude', 'latwgs84', 'latitudewgs84', 'pointy']
const LON = ['lon', 'lng', 'long', 'longitude', 'x', 'londd', 'longdd', 'longitudedd', 'xcoord', 'xcoordinate', 'decimallongitude', 'gpslongitude', 'lonwgs84', 'longitudewgs84', 'pointx']
const COORD = ['coordinates', 'coordinate', 'coords', 'position', 'location', 'latlon', 'latlong', 'latlng', 'mgrs', 'utm', 'wkt', 'geometry', 'point']
const NAME = ['name', 'title', 'label', 'placemark', 'placemarkname', 'featurename', 'nom', 'nombre']
const NOTES = ['description', 'notes', 'note', 'desc', 'comment', 'comments', 'remarks']
const LAYER = ['layer', 'folder', 'layername']
const SYMBOL = ['symbol', 'sym', 'icon']
const COLOR = ['color', 'colour']
const CREATED = ['created', 'createdat', 'datecreated', 'date', 'datetime', 'time', 'timestamp']
const ALT = ['altitude', 'elevation', 'alt', 'ele', 'elev', 'z', 'altitudem', 'elevationm']
// Our pre-layers CSV export: "kind" and "measurement" were derived, and
// "attributes" held "k=v; k=v".
const KIND = ['kind', 'measurement']
const OLD_ATTRS = 'attributes'

function findCol(headers: string[], names: string[], prefix?: RegExp): number {
  const n = headers.map(norm)
  const exact = n.findIndex((h) => names.includes(h))
  if (exact >= 0 || !prefix) return exact
  return n.findIndex((h) => prefix.test(h))
}

/** One degree value: "49.25", "49,25", "49°15'30\"N", "N 49 15.5", "-123.1 W". */
export function parseDegrees(raw: string): number | undefined {
  const s = raw.trim().replace(/^(-?\d+),(\d+)$/, '$1.$2')
  if (!s) return undefined
  const n = Number(s)
  if (Number.isFinite(n)) return n
  const m =
    /^([NSEW])?\s*(-?\d+(?:\.\d+)?)(?:[°º:\s]+(\d+(?:\.\d+)?))?(?:['′:\s]+(\d+(?:\.\d+)?))?["″]?\s*([NSEW])?$/i.exec(
      s.replace(/''/g, '"'),
    )
  if (!m) return undefined
  let v = Math.abs(Number(m[2])) + Number(m[3] ?? 0) / 60 + Number(m[4] ?? 0) / 3600
  const hemi = (m[1] ?? m[5] ?? '').toUpperCase()
  if (Number(m[2]) < 0 || hemi === 'S' || hemi === 'W') v = -v
  return v
}

function parseWktPoint(s: string): Position | undefined {
  const m = /POINT\s*Z?\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?\s*\)/i.exec(s)
  if (!m) return undefined
  return m[3] !== undefined ? [Number(m[1]), Number(m[2]), Number(m[3])] : [Number(m[1]), Number(m[2])]
}

export function parseCsvText(text: string, ctx: Ctx): ImportResult {
  const rows = parseCsv(text)
  if (rows.length < 2) throw new Error('CSV has no rows')
  const headers = rows[0].map((h) => h.trim())
  const latI = findCol(headers, LAT, /^lat/)
  const lonI = findCol(headers, LON, /^(lon|lng)/)
  const coordI = latI < 0 || lonI < 0 ? findCol(headers, COORD) : -1
  const zoneI = findCol(headers, ['zone', 'utmzone'])
  const eastI = findCol(headers, ['easting', 'utmeasting', 'e'])
  const northI = findCol(headers, ['northing', 'utmnorthing', 'n'])
  const useUtm = latI < 0 && coordI < 0 && zoneI >= 0 && eastI >= 0 && northI >= 0
  if ((latI < 0 || lonI < 0) && coordI < 0 && !useUtm) {
    throw new Error('CSV needs latitude and longitude columns (or a coordinates, MGRS or UTM column)')
  }
  const nameI = findCol(headers, NAME)
  const notesI = findCol(headers, NOTES)
  const layerI = findCol(headers, LAYER)
  const symI = findCol(headers, SYMBOL)
  // Only a CSV this app wrote can name a symbol from a newer version of it.
  const ours = isOwnCsvHeader(headers)
  const colorI = findCol(headers, COLOR)
  const createdI = findCol(headers, CREATED)
  const altI = findCol(headers, ALT)
  const used = new Set([latI, lonI, coordI, nameI, notesI, layerI, symI, colorI, createdI, altI])
  if (useUtm) [zoneI, eastI, northI].forEach((i) => used.add(i))
  const oldFormat = findCol(headers, ['kind']) >= 0 && findCol(headers, ['measurement']) >= 0
  const kindCols = oldFormat
    ? headers.map((h, i) => (KIND.includes(norm(h)) ? i : -1)).filter((i) => i >= 0)
    : []
  const kindI = oldFormat ? findCol(headers, ['kind']) : -1
  const oldAttrI = oldFormat ? findCol(headers, [OLD_ATTRS]) : -1
  // A column with no header keeps its values, under "Column 5" (its place),
  // or "Column 5 (2)" if a column is really headed "Column 5".
  const unnamed = (i: number) => {
    let name = `Column ${i + 1}`
    for (let n = 2; headers.includes(name); n++) name = `Column ${i + 1} (${n})`
    return name
  }
  const attrCols = headers
    .map((h, i) => ({ h: h.replace(/ \(attribute\)$/, '') || unnamed(i), i }))
    .filter(({ i }) => !used.has(i) && !kindCols.includes(i) && i !== oldAttrI)
  // A column name more than once (headers are trimmed, so "Crew" and "Crew "
  // too; this app writes a column per value when a pin has a name twice):
  // the later ones are "Crew (2)", "Crew (3)"…, so each value arrives in a
  // field of its own and none hides behind another of the same name.
  const taken = new Set<string>()
  for (const c of attrCols) {
    if (c.h && taken.has(c.h)) {
      let n = 2
      while (taken.has(`${c.h} (${n})`) || attrCols.some((d) => d.h === `${c.h} (${n})`)) n++
      c.h = `${c.h} (${n})`
    }
    taken.add(c.h)
  }

  const fileLayerName = stripExtension(ctx.fileName)
  const b = new ImportBuilder({ kind: 'import', fileName: ctx.fileName, format: 'csv', url: ctx.url })
  const layersByPath = new Map<string, Layer>()
  const layerFor = (path: string): Layer => {
    const key = path.trim() || `\u0000${fileLayerName}`
    if (layersByPath.has(key)) return layersByPath.get(key)!
    let parent: Layer | undefined
    const names = path.trim() ? path.split(' / ') : [fileLayerName]
    let soFar = ''
    for (const n of names) {
      soFar = soFar ? `${soFar} / ${n}` : n
      const k = path.trim() ? soFar : key
      let l = layersByPath.get(k)
      if (!l) {
        l = b.addLayer(n, parent?.id)
        layersByPath.set(k, l)
      }
      parent = l
    }
    return parent!
  }

  let swapped = 0
  let oldShapes = 0
  for (const row of rows.slice(1)) {
    const cell = (i: number) => (i >= 0 ? (row[i] ?? '').trim() : '')
    if (kindI >= 0 && /^(line|area)$/i.test(cell(kindI))) {
      oldShapes++
      continue
    }
    let pos: Position | undefined
    if (latI >= 0 && lonI >= 0) {
      const lat = parseDegrees(cell(latI))
      const lon = parseDegrees(cell(lonI))
      if (lat !== undefined && lon !== undefined) {
        pos = Math.abs(lat) > 90 && Math.abs(lon) <= 90 ? (swapped++, [lat, lon]) : [lon, lat]
      }
    } else if (coordI >= 0) {
      pos = parseWktPoint(cell(coordI)) ?? parseCoordinate(cell(coordI)) ?? undefined
    } else if (useUtm) {
      pos = parseCoordinate(`${cell(zoneI)} ${cell(eastI)} ${cell(northI)}`) ?? undefined
    }
    const alt = altI >= 0 ? Number(cell(altI)) : NaN
    if (pos && pos.length === 2 && cell(altI) !== '' && Number.isFinite(alt)) pos = [pos[0], pos[1], alt]
    const attributes = attrCols
      .map(({ h, i }) => ({ k: h, v: cell(i) }))
      .filter((a) => a.k && a.v !== '')
    for (const pair of oldAttrI >= 0 ? cell(oldAttrI).split('; ') : []) {
      const eqAt = pair.indexOf('=')
      if (eqAt > 0) attributes.push({ k: pair.slice(0, eqAt).trim(), v: pair.slice(eqAt + 1).trim() })
    }
    const created = createdI >= 0 ? Date.parse(cell(createdI)) : NaN
    const color = /^#[0-9a-f]{6}$/i.test(cell(colorI)) ? cell(colorI).toLowerCase() : undefined
    const sym = symbolFromText(cell(symI), ours)
    const layer = layerFor(cell(layerI))
    b.addGeometry(layer.id, pos ? { type: 'Point', coordinates: pos } : null, {
      name: cell(nameI),
      notes: cell(notesI),
      attributes: attributes.length ? attributes : undefined,
      ...(color ? { color } : {}),
      ...(sym ? { symbol: sym } : {}),
      ...(Number.isFinite(created) ? { createdAt: created, updatedAt: created } : {}),
    })
  }
  for (const layer of b.layers) {
    const feats = b.features.filter((f) => f.layerId === layer.id)
    layer.schema = attrCols
      .map(({ h }) => ({
        name: h,
        type: inferAttrType(feats.map((f) => f.attributes?.find((a) => a.k === h)?.v ?? '')),
      }))
      .filter((s) => feats.some((f) => f.attributes?.some((a) => a.k === s.name)))
    // Old "k=v" pairs stay per-feature fields, as they were.
    normalizeToSchema(feats, layer.schema)
    if (feats[0]) layer.style = { color: feats[0].color }
  }
  if (swapped) b.warnings.push(`${swapped} row(s) had latitude and longitude swapped; fixed`)
  if (oldShapes) b.warnings.push(`${oldShapes} line/area row(s) skipped (CSV only holds their first point)`)
  // A layer path whose rows had no usable coordinates makes no layer.
  b.dropEmptyLayers()
  const result = b.result(fileLayerName)
  if (!result.features.length) throw new Error('CSV has no rows with usable coordinates')
  return result
}

// ---------- Shapefile ----------

async function parseShapefile(buffer: ArrayBuffer, ctx: Ctx): Promise<ImportResult> {
  const { default: shp } = await import('shpjs')
  const parsed = await shp(buffer)
  const collections = (Array.isArray(parsed) ? parsed : [parsed]) as (FeatureCollection & {
    fileName?: string
  })[]
  const name = stripExtension(ctx.fileName)
  const b = new ImportBuilder({ kind: 'import', fileName: ctx.fileName, format: 'shp', url: ctx.url })
  // One shapefile → one layer; several in one zip → sublayers of the zip's layer.
  const root = b.addLayer(name)
  for (const fc of collections) {
    const layer =
      collections.length === 1 ? root : b.addLayer(fc.fileName?.split('/').pop() || 'Layer', root.id)
    addGeoJsonFeatures(b, layer, fc.features)
  }
  // A shapefile with no shapes in a zip of several makes no sublayer.
  b.dropEmptyLayers()
  const result = b.result(name)
  if (!result.features.length) throw new Error('Shapefile contains no map features')
  return result
}

// ---------- Dispatch ----------

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b

/** Said for a file that is none of the formats below (a photo, a Word file…). */
export const NOT_A_MAP_FILE =
  "This isn't a map file the app can read. It reads KML, KMZ, GPX, GeoJSON, CSV, zipped shapefiles and GeoPDF."

export { isPdfBytes }

/** A PDF by content, or by name: a GeoPDF saved or shared without ".pdf" is
 * still a map, and a ".pdf" that isn't one should get the PDF reader's error. */
export async function isPdfFile(file: File): Promise<boolean> {
  if (/\.pdf$/i.test(file.name.trim())) return true
  return isPdfBytes(new Uint8Array(await file.slice(0, PDF_HEADER_WINDOW).arrayBuffer()))
}

/** A PDF known only by its content gets the ".pdf" its name lacks: the map is
 * named after the file, and "Share original" sends it under this name. */
export function withPdfName(file: File): File {
  const name = file.name.trim()
  if (/\.pdf$/i.test(name)) return file
  return new File([file], `${name || 'map'}.pdf`, { type: 'application/pdf', lastModified: file.lastModified })
}

function zipEntryNames(bytes: Uint8Array): string[] {
  const names: string[] = []
  unzipSync(bytes, {
    filter: (f) => {
      names.push(f.name)
      return false
    },
  })
  return names
}

async function parseBytes(bytes: Uint8Array, ctx: Ctx): Promise<ImportResult> {
  const ext = ctx.fileName.trim().split('.').pop()?.toLowerCase() ?? ''
  if (isZip(bytes)) {
    const names = zipEntryNames(bytes).map((n) => n.toLowerCase())
    if (ext !== 'kmz' && names.some((n) => n.endsWith('.shp'))) {
      return parseShapefile(bytes.slice().buffer, ctx)
    }
    if (names.some((n) => n.endsWith('.kml'))) {
      return parseKmz(bytes, { fileName: ctx.fileName, url: ctx.url, format: 'kmz' })
    }
    const inner = names.find((n) => /\.(gpx|csv|geojson|json)$/.test(n))
    if (inner) {
      const files = unzipSync(bytes, { filter: (f) => f.name.toLowerCase() === inner })
      const [entry, data] = Object.entries(files)[0]
      return parseBytes(data, { ...ctx, fileName: entry.split('/').pop() ?? entry })
    }
    throw new Error('Archive has no KML, shapefile, GPX or CSV inside')
  }
  if (ext === 'shp') throw new Error('Shapefiles must be zipped with their .shx, .dbf and .prj files')
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return parseCsvText(decodeXml(bytes), ctx)
  // The start of the file as text (BOM and declared encoding honoured).
  const head = decodeXml(bytes.subarray(0, 2048)).replace(/^\uFEFF/, '').trimStart()
  if (ext === 'geojson' || ext === 'json' || head.startsWith('{')) {
    let data: unknown
    try {
      data = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      throw new Error('Not a valid GeoJSON file')
    }
    // As GPX, CSV and shapefiles: no empty layer from a file with nothing in it.
    return geojsonToImport(
      stripExtension(ctx.fileName),
      data,
      { kind: 'import', fileName: ctx.fileName, format: 'geojson', url: ctx.url },
      true,
    )
  }
  if (ext === 'gpx' || /<gpx[\s>]/.test(head)) return parseGpxBytes(bytes, ctx)
  // What is left is KML, if it is anything. A file named .kml (or .xml) gets
  // the KML reader's own errors; any other name is only tried when it is XML,
  // and a file that then turns out not to be KML is simply not a map file.
  const namedKml = ext === 'kml' || ext === 'xml'
  if (!namedKml && !head.startsWith('<')) throw new Error(NOT_A_MAP_FILE)
  try {
    return parseKmlBytes(bytes, { fileName: ctx.fileName, url: ctx.url, format: 'kml' })
  } catch (err) {
    if (!namedKml && (err as Error).message === NOT_KML) throw new Error(NOT_A_MAP_FILE)
    throw err
  }
}

/** Import any supported layer file: KML, KMZ, GPX, CSV, GeoJSON or zipped
 * shapefile. `url` is the link it was downloaded from, if any. */
export async function parseImportedFile(file: File, url?: string): Promise<ImportResult> {
  return parseBytes(new Uint8Array(await file.arrayBuffer()), { fileName: file.name, url })
}

/** How long a website may send nothing before a link's download gives up. */
export const LINK_WAIT_MS = 30_000

/** "Still waiting": said when a link's website has sent nothing for the app's usual limit. */
export function linkSlow(url: string): string {
  return `Still waiting for ${hostName(url)}. The signal may be weak, or the website slow.`
}

/**
 * Download the file behind a link (a fire's QR code, "From a link", ?kml=).
 * A website can take a while to start sending a file, so this waits longer
 * than the app's usual 8 s (src/lib/net.ts): `onSlow` is told at 8 s, so the
 * person hears something, and it gives up at LINK_WAIT_MS.
 */
export async function fetchFileFromUrl(
  url: string,
  opts: {
    onSlow?: () => void
    /** Where the page's own files are, if a link may name one (ownFileLink); by default, the website's. */
    ownFiles?: OwnFiles | null
  } = {},
): Promise<File> {
  const own = ownFileLink(url, opts.ownFiles === undefined ? ownFilesHere() : opts.ownFiles)
  if (!own) {
    const refused = linkRefusal(url)
    if (refused) throw new Error(refused)
  }
  url = own ?? new URL(url.trim()).href
  let response: Response
  try {
    response = await fetchWithin(url, {}, { ms: LINK_WAIT_MS, strict: true, slowMs: ANSWER_WAIT_MS, onSlow: opts.onSlow })
  } catch (err) {
    throw new Error(await linkProblem(url, err))
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error(linkRefused(response.status))
  }
  const pathname = new URL(url, location.href).pathname
  const fileName = safeDecode(pathname.split('/').pop() ?? '') || 'Imported map'
  let blob: Blob
  try {
    blob = await response.blob()
  } catch (err) {
    throw new Error(
      netFailure(err) === 'no-answer'
        ? `The download stopped part way: nothing more came from ${hostName(url)} for ${LINK_WAIT_MS / 1000} s. Try again with a better signal.`
        : 'The download stopped part way: the signal dropped. Try again when you have signal.',
    )
  }
  return new File([blob], fileName, { type: blob.type })
}

/**
 * Why the page won't download from this link at all, before asking anything
 * of the network; null when it may. A link comes from a QR code, a `?kml=`
 * address or someone's typing, so it can be anything: only a whole https
 * address (plain http could be changed on its way), written plainly (no user
 * name, no backslash, no spaces or control characters inside it, no encoded
 * slash in its path), and only from a host this build's list lets links use
 * (src/lib/hosts.ts: in the crew app, its own map hosts; on the website, any
 * https website). Never `javascript:`, `data:`, `blob:`, `file:` or an
 * address relative to the page.
 */
export function linkRefusal(url: string, hosts: readonly PageHost[] = builtHosts()): string | null {
  const notALink = "That isn't a web link: a map can only be downloaded from an address that starts with https://."
  const written = url.trim()
  // What a browser would quietly drop or turn round (tabs, line breaks, a backslash) is not taken at all.
  if (/[\u0000-\u0020\u007f\\]/.test(written)) return notALink
  let u: URL
  try {
    u = new URL(written)
  } catch {
    return notALink
  }
  if (u.protocol === 'http:') {
    return "That link isn't secure (it starts with http://, not https://), so the app won't download from it. Ask for an https link, or save the file and use Import."
  }
  if (u.protocol !== 'https:' || u.username || u.password || /%(2f|5c)/i.test(u.pathname)) return notALink
  if (!linkMayFetch(u.href, hosts)) {
    return `The crew app doesn't download maps from ${hostName(u.href)}. Open the link in your phone's browser, save the file, then use Import.`
  }
  return null
}

/** The page's address and the folder its own files are in. */
export interface OwnFiles {
  href: string
  base: string
}

/** On the website, the website's own folder; in the crew app's build, none. */
function ownFilesHere(): OwnFiles | null {
  return !EMBEDDED && typeof location !== 'undefined' ? { href: location.href, base: import.meta.env.BASE_URL } : null
}

/**
 * The website only: a `?kml=` link may name one of the website's own files
 * by a short address, as the README's demo does (`?kml=test-fire.kml`). It
 * can reach nothing outside the page's own folder on the page's own address.
 * The crew app's build has no such files and refuses short addresses
 * (`ownFiles` null). Returns the whole address, or null.
 */
export function ownFileLink(url: string, ownFiles: OwnFiles | null): string | null {
  if (!ownFiles) return null
  const written = url.trim()
  if (/[\u0000-\u0020\u007f\\]/.test(written) || /%(2f|5c)/i.test(written)) return null
  let u: URL
  let folder: URL
  try {
    u = new URL(written, ownFiles.href)
    folder = new URL(ownFiles.base, ownFiles.href)
  } catch {
    return null
  }
  if (u.origin !== folder.origin || u.username || u.password || !u.pathname.startsWith(folder.pathname)) return null
  return u.href
}

/** Why a link couldn't be downloaded, in words that say what to do next. */
export async function linkProblem(
  url: string,
  err: unknown,
  probe: (url: string) => Promise<boolean> = reachesServer,
): Promise<string> {
  const failure = netFailure(err)
  if (failure === 'no-answer') {
    return `Couldn't download the map: ${hostName(url)} didn't answer in ${LINK_WAIT_MS / 1000} s. The signal may be too weak, or the website busy. Try again later.`
  }
  const noSignal = "Couldn't download the map: there is no signal. Try again when you have signal."
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return noSignal
  // The phone says it's online and the download still failed: either there's
  // no internet behind the Wi-Fi, or the website doesn't let apps download
  // its files. Asking it again without reading the answer tells them apart.
  return (await probe(url))
    ? "That website doesn't let apps download its files. Open the link in your browser, save the file, then use Import."
    : noSignal
}

/** Can the server be reached at all (an answer we may not read)? */
async function reachesServer(url: string): Promise<boolean> {
  try {
    const res = await fetchWithin(url, { mode: 'no-cors', cache: 'no-store' })
    void res.body?.cancel().catch(() => {})
    return true
  } catch {
    return false
  }
}

/** What to say when the website answered a link with an error. */
export function linkRefused(status: number): string {
  if (status === 404 || status === 410) return 'Nothing is at that link any more. Ask for a new link or QR code.'
  if (status === 401 || status === 403) {
    return 'That link needs a sign-in this app can’t do. Open it in your browser, save the file, then use Import.'
  }
  if (status >= 500) return "The website with the map isn't working right now. Try again later."
  return "The website wouldn't give the map to the app. Open the link in your browser, save the file, then use Import."
}

/** Fetch a layer file from a link (e.g. decoded from a fire's QR code). */
export async function fetchImportFromUrl(url: string): Promise<ImportResult> {
  return parseImportedFile(await fetchFileFromUrl(url), url)
}

/** The website's name, as people read it: "example.org". */
function hostName(url: string): string {
  try {
    return new URL(url, location.href).hostname.replace(/^www\./, '') || 'the website'
  } catch {
    return 'the website'
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
