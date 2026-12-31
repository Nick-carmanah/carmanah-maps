/**
 * The layer model shared by drawn and imported data ("My Data").
 *
 * A layer has a name, an optional parent (sublayers), a saved visibility, a
 * default style for new features, and a typed attribute schema — the same
 * shape as an Avenza Maps layer, so KML/KMZ round-trips with Avenza keep
 * their structure. Features point at their layer by id (UserFeature.layerId).
 *
 * Pure: no DOM and no storage, so importers, exporters, the map and the
 * GeoPDF writer can all share it (and tests can run it anywhere).
 */
import type { Geometry, Position } from 'geojson'
import { displaySymbol } from './avenza-icons'
import {
  DEFAULT_FILL_OPACITY,
  DEFAULT_LAYERS,
  DEFAULT_LINE_WIDTH,
  FEATURE_COLORS,
  featureGeometry,
  type UserFeature,
} from './features'
import { NWCG_SYMBOLS } from './nwcg'
import { FIELD_SYMBOLS, ICON_PREFIX, isImportedIcon, SYMBOL_GROUPS } from './symbol-set'
import { TRACK_TYPES } from './naming'
import type { FeaturePhoto, IconAsset } from './store'
import { startsOfParts } from './track'
import { newId } from './compat'

/** Avenza's four attribute types ("String, Boolean, Real, Integer"). A
 * picklist is an optional list of suggested values on any of them. */
export type AttrType = 'string' | 'boolean' | 'integer' | 'real'

export const ATTR_TYPES: { type: AttrType; label: string }[] = [
  { type: 'string', label: 'Text' },
  { type: 'integer', label: 'Whole number' },
  { type: 'real', label: 'Decimal number' },
  { type: 'boolean', label: 'Yes / no' },
]

export interface AttrField {
  name: string
  type: AttrType
  /** Suggested values. Like Avenza, a value outside the list is allowed. */
  picklist?: string[]
}

/** Default style for features created in (or imported into) a layer. */
export interface LayerStyle {
  color: string
  width?: number
  fill?: string
  fillOpacity?: number
  /** Default pin symbol (see UserFeature.symbol). */
  symbol?: string
  /** The picture that came with a default `symbol` this version of the app
   * doesn't know (see UserFeature.symbolIcon). */
  symbolIcon?: string
}

export interface LayerSource {
  kind: 'import' | 'migrated'
  /** File the layer came from, e.g. "Hazard trees.kmz". */
  fileName?: string
  /** Download link it came from (QR code / ?kml= deep link). */
  url?: string
  format?: string
  importedAt: number
}

export interface Layer {
  id: string
  name: string
  /** Parent layer id; undefined = top level. */
  parentId?: string
  /** Position among its siblings (ascending). */
  order: number
  /** Saved show/hide state. A layer is drawn only if it and every parent are visible. */
  visible: boolean
  style: LayerStyle
  schema: AttrField[]
  source?: LayerSource
  createdAt: number
  updatedAt: number
}

export const DEFAULT_LAYER_COLOR = FEATURE_COLORS[0]

export function newLayer(
  name: string,
  opts: Partial<Omit<Layer, 'id' | 'name'>> = {},
): Layer {
  const now = Date.now()
  return {
    id: newId(),
    name,
    order: 0,
    visible: true,
    style: { color: DEFAULT_LAYER_COLOR },
    schema: [],
    createdAt: now,
    updatedAt: now,
    ...opts,
  }
}

// ---- Tree helpers ----

export function childLayers(layers: Layer[], parentId: string | undefined): Layer[] {
  return layers
    .filter((l) => (l.parentId ?? undefined) === parentId)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
}

/** Depth-first, in display order. Layers whose parent is missing are shown at
 * the top level so nothing becomes unreachable. Cycle-safe. */
export function layerTree(layers: Layer[]): { layer: Layer; depth: number }[] {
  const ids = new Set(layers.map((l) => l.id))
  const roots = layers
    .filter((l) => !l.parentId || !ids.has(l.parentId) || l.parentId === l.id)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
  const out: { layer: Layer; depth: number }[] = []
  const seen = new Set<string>()
  const visit = (layer: Layer, depth: number) => {
    if (seen.has(layer.id)) return
    seen.add(layer.id)
    out.push({ layer, depth })
    for (const child of childLayers(layers, layer.id)) visit(child, depth + 1)
  }
  roots.forEach((r) => visit(r, 0))
  // Anything left is in a parent cycle: show it at the top level.
  for (const l of layers) if (!seen.has(l.id)) visit(l, 0)
  return out
}

/** The layer and all its sublayers. */
export function subtreeIds(layers: Layer[], id: string): Set<string> {
  const out = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const l of layers) {
      if (l.parentId && out.has(l.parentId) && !out.has(l.id)) {
        out.add(l.id)
        grew = true
      }
    }
  }
  return out
}

/** Avenza's built-in schema fields: the placemark's notes and its photos.
 * Every layer a KML from this app carries has them, and the reader takes
 * them as notes and photos, never as fields of the layer (kml.ts). */
export const NOTES_FIELD = 'Description'
export const PHOTOS_FIELD = 'pdfmaps_photos'

/**
 * Why a field can't be given this name, or null if it can. In a KML or KMZ
 * file the two built-ins are the pin's notes and photos, and readers (Avenza,
 * this app) take a value under either name, in any case, as just that: a
 * "Description" value arrives as the notes of a pin with none, a
 * "pdfmaps_photos" value doesn't arrive at all. A field that already has one
 * of these names keeps it, and its values (this is for a name being typed).
 */
export function fieldNameProblem(name: string): string | null {
  const n = name.trim().toLowerCase()
  if (n === NOTES_FIELD.toLowerCase()) {
    return `A field can’t be called “${name.trim()}”: in a KML or KMZ file that name holds the notes, so its value would arrive as the notes. Pick another name.`
  }
  if (n === PHOTOS_FIELD.toLowerCase()) {
    return `A field can’t be called “${name.trim()}”: in a KML or KMZ file that name holds the photos, so its value would be lost on the way. Pick another name.`
  }
  return null
}

/** The values that would end up in the one field `to` if `from` were renamed
 * to it: every entry under `from`, and every one whose name is `to` with or
 * without spaces around it. Blank ones (nothing but spaces) left out. */
function valuesInto(attributes: { k: string; v: string }[], from: string, to: string): string[] {
  return attributes.filter((a) => (a.k === from || a.k.trim() === to) && a.v.trim() !== '').map((a) => a.v)
}

/**
 * A feature's fields after the layer field `from` is renamed to `to` (given
 * without spaces around it). Every entry that ends up under `to` (more than
 * one `from`, a field of the feature's own called `to`, spaces around it not
 * counting) becomes one: in the first place any of them had, holding the
 * value that isn't blank, the renamed field's first. The layer sheet refuses
 * a rename that would leave two different values for it (renameClashes).
 */
export function renameAttribute(
  attributes: { k: string; v: string }[],
  from: string,
  to: string,
): { k: string; v: string }[] {
  const into = (a: { k: string }) => a.k === from || a.k.trim() === to
  const first = attributes.findIndex(into)
  if (first < 0) return attributes
  const value =
    attributes.find((a) => a.k === from && a.v.trim() !== '')?.v ??
    attributes.find((a) => into(a) && a.v.trim() !== '')?.v ??
    attributes[first].v
  return attributes.flatMap((a, j) => (!into(a) ? [a] : j === first ? [{ k: to, v: value }] : []))
}

/** How many of these features hold more than one value (not blank, not the
 * same) that a rename of `from` to `to` would put in the one field: one of
 * them would be lost. A feature without `from` isn't changed by the rename,
 * so it doesn't count. */
export function renameClashes(features: { attributes?: { k: string; v: string }[] }[], from: string, to: string): number {
  return features.filter((f) => {
    const attrs = f.attributes ?? []
    return attrs.some((a) => a.k === from) && new Set(valuesInto(attrs, from, to)).size > 1
  }).length
}

/**
 * Does a field with this name make a layer a form, wherever the layer is?
 * Not one of the two built-ins above (no file carries them as a field), nor
 * one of Avenza's seven photo fields (Avenza puts them in every layer, so on
 * a layer from a file they say nothing). Asked the same way of a layer made
 * here and of one from a file: a layer an export sends as a form is a form
 * on the phone that opens the file too, never sent and then dropped there.
 */
export function isFormField(name: string): boolean {
  return name.trim() !== '' && name !== NOTES_FIELD && name !== PHOTOS_FIELD && !AVENZA_PHOTO_FIELDS.has(name)
}

/**
 * The layers that hold something: features of their own, attribute fields
 * someone set up (a form to fill in, which is what Avenza's "schema only"
 * export sends, so it counts even with nothing in it yet: isFormField), or
 * a sublayer that holds something. The rest are empty, and are left out of
 * a file going to someone else and out of a file coming in: they would only
 * arrive as "Placemarks · 0". Parents are looked up among `layers` only.
 */
export function layersThatHold(layers: Layer[], features: Iterable<{ layerId: string }>): Set<string> {
  const holding = new Set<string>()
  for (const f of features) holding.add(f.layerId)
  for (const l of layers) if (l.schema.some((f) => isFormField(f.name))) holding.add(l.id)
  const byId = new Map(layers.map((l) => [l.id, l]))
  const out = new Set<string>()
  for (const id of holding) {
    // Up through the parents; `out` also ends a parent cycle.
    let l = byId.get(id)
    while (l && !out.has(l.id)) {
      out.add(l.id)
      l = l.parentId ? byId.get(l.parentId) : undefined
    }
  }
  return out
}

/** Ids of layers that are not drawn: hidden themselves or under a hidden parent. */
export function hiddenLayerIds(layers: Layer[]): Set<string> {
  const byId = new Map(layers.map((l) => [l.id, l]))
  const hidden = new Set<string>()
  for (const l of layers) {
    let cur: Layer | undefined = l
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      if (!cur.visible) {
        hidden.add(l.id)
        break
      }
      seen.add(cur.id)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
  }
  return hidden
}

/** "Parent / Child" */
export function layerPath(layers: Layer[], id: string): string {
  const byId = new Map(layers.map((l) => [l.id, l]))
  const names: string[] = []
  const seen = new Set<string>()
  let cur = byId.get(id)
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    names.unshift(cur.name)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return names.join(' / ')
}

/** Layer names the app files features into automatically (by kind, symbol or
 * track type). A feature sitting in one of these at the top level moves when
 * you pick a symbol; a feature in any other layer (an imported Avenza layer,
 * say) stays put. */
export const AUTO_LAYER_NAMES = new Set<string>([
  ...Object.values(DEFAULT_LAYERS),
  'Tracks',
  ...SYMBOL_GROUPS.map((g) => g.layer),
  ...FIELD_SYMBOLS.map((s) => s.layer),
  ...NWCG_SYMBOLS.map((s) => s.layer),
  ...TRACK_TYPES.map((t) => t.layer),
])

export function isAutoLayer(layer: Layer | undefined): boolean {
  return !layer || (!layer.parentId && !layer.source && AUTO_LAYER_NAMES.has(layer.name))
}

// ---- Styles ----

export interface ResolvedStyle {
  color: string
  width: number
  fill: string
  fillOpacity: number
  /** Pin symbol key; undefined = plain dot in `color`. */
  symbol?: string
}

export function resolveStyle(f: UserFeature): ResolvedStyle {
  return {
    color: f.color,
    width: f.width ?? DEFAULT_LINE_WIDTH,
    fill: f.fill ?? f.color,
    fillOpacity: f.fillOpacity ?? DEFAULT_FILL_OPACITY,
    symbol: displaySymbol(f),
  }
}

export interface StyledFeature {
  feature: UserFeature
  layer: Layer
  /** GeoJSON geometry: areas closed, holes included. */
  geometry: Geometry
  style: ResolvedStyle
}

/**
 * Read API for anything that draws My Data elsewhere (e.g. the
 * send-area-as-GeoPDF writer): every feature whose layer and parents are
 * visible, in layer-tree order then creation order, with its style.
 */
export function visibleStyledFeatures(layers: Layer[], features: UserFeature[]): StyledFeature[] {
  const hidden = hiddenLayerIds(layers)
  const order = new Map(layerTree(layers).map(({ layer }, i) => [layer.id, i]))
  const byId = new Map(layers.map((l) => [l.id, l]))
  return features
    .filter((f) => byId.has(f.layerId) && !hidden.has(f.layerId))
    .sort(
      (a, b) =>
        (order.get(a.layerId) ?? 0) - (order.get(b.layerId) ?? 0) || a.createdAt - b.createdAt,
    )
    .map((f) => ({
      feature: f,
      layer: byId.get(f.layerId)!,
      geometry: featureGeometry(f) as Geometry,
      style: resolveStyle(f),
    }))
}

// ---- Attribute typing ----

/** KML SimpleField / any GIS type name → our type. Liberal. */
export function attrTypeFromName(name: string | null | undefined): AttrType {
  const t = (name ?? '').trim().toLowerCase()
  if (['bool', 'boolean', 'logical', 'yesno'].includes(t)) return 'boolean'
  if (['int', 'uint', 'short', 'ushort', 'integer', 'long', 'int32', 'int64', 'smallint'].includes(t))
    return 'integer'
  if (['float', 'double', 'real', 'number', 'numeric', 'decimal'].includes(t)) return 'real'
  return 'string'
}

/** Our type → KML 2.2 SimpleField type (Avenza writes these: string, bool,
 * int, double). */
export const KML_TYPE: Record<AttrType, string> = {
  string: 'string',
  boolean: 'bool',
  integer: 'int',
  real: 'double',
}

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'on', 't'])
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', 'f'])

export function parseBool(v: string): boolean | undefined {
  const t = v.trim().toLowerCase()
  if (TRUE_WORDS.has(t)) return true
  if (FALSE_WORDS.has(t)) return false
  return undefined
}

/** Store values as text. Booleans become 'true'/'false'; everything else is
 * trimmed and kept as written, even if it doesn't match the type, so an odd
 * value is never dropped. */
export function normalizeAttrValue(type: AttrType, raw: string): string {
  const v = raw.trim()
  if (type === 'boolean') {
    const b = parseBool(v)
    return b === undefined ? v : String(b)
  }
  return v
}

/** Does this text fit the type? (For the edit form; import never rejects.) */
export function attrValueValid(type: AttrType, v: string): boolean {
  if (!v.trim()) return true
  if (type === 'integer') return /^[+-]?\d+$/.test(v.trim())
  if (type === 'real') return v.trim() !== '' && Number.isFinite(Number(v.trim()))
  if (type === 'boolean') return parseBool(v) !== undefined
  return true
}

/** Guess a type from imported values (DBF/GeoJSON numbers and booleans, CSV
 * text). Mixed or empty → string. */
export function inferAttrType(values: unknown[]): AttrType {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '')
  if (!present.length) return 'string'
  if (present.every((v) => typeof v === 'boolean')) return 'boolean'
  if (present.every((v) => typeof v === 'number' && Number.isFinite(v)))
    return present.every((v) => Number.isInteger(v)) ? 'integer' : 'real'
  if (present.every((v) => typeof v === 'string')) {
    const s = present as string[]
    if (s.every((v) => /^[+-]?(0|[1-9]\d*)$/.test(v.trim()))) return 'integer'
    if (s.every((v) => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v.trim()))) return 'real'
    if (s.every((v) => /^(true|false|yes|no)$/i.test(v.trim()))) return 'boolean'
  }
  return 'string'
}

export function attrToText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v instanceof Date) return v.toISOString()
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

/** "My data: 92 features in 5 layers" for My Maps' base map row; empty while
 * there is nothing in My Data. */
export function myDataSummary(featureCount: number, layerCount: number): string {
  if (!featureCount && !layerCount) return ''
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
  return `My data: ${n(featureCount, 'feature')} in ${n(layerCount, 'layer')}`
}

// ---- Avenza's photo bookkeeping fields ----

/** Fields Avenza Maps puts in every layer's schema to describe a pin's
 * photos. They stay in the schema (an export writes the same <Schema> back),
 * but on a pin with no photo they are seven empty boxes, so imported layers
 * don't list them unless they hold a value. */
export const AVENZA_PHOTO_FIELDS: ReadonlySet<string> = new Set([
  'Photo Name',
  'Photo Date',
  'Photo Timestamp',
  'Photo Location',
  'Photo Altitude',
  'Photo Orientation',
  'Device Type',
])

/** Is this one of Avenza's photo fields on an imported layer? A field of the
 * same name that someone added to their own layer is theirs, and is shown. */
export function isAvenzaPhotoField(layer: Layer | undefined, name: string): boolean {
  return !!layer?.source && AVENZA_PHOTO_FIELDS.has(name)
}

/** The schema fields the Layers panel counts: all but Avenza's photo fields. */
export function listedSchema(layer: Layer): AttrField[] {
  return layer.schema.filter((f) => !isAvenzaPhotoField(layer, f.name))
}

/** The schema fields a feature's sheet shows: all but Avenza's photo fields
 * this feature has no value for. */
export function sheetSchema(layer: Layer | undefined, feature: UserFeature): AttrField[] {
  return (layer?.schema ?? []).filter(
    (f) =>
      !isAvenzaPhotoField(layer, f.name) || !!feature.attributes?.some((a) => a.k === f.name && a.v !== ''),
  )
}

// ---- Avenza's place-search fields ----

/** The field Avenza Maps' place search keeps its own id for a place in. */
const PLACE_SEARCH_ID = 'PlaceId'

/**
 * Avenza Maps' place search fills three fields on a pin it places: `Type`
 * (the search's category for the place, often wrong: "bus_stop" on a
 * hospital), `Address`, and `PlaceId` (the search's id for it). The address
 * is worth reading. The other two are noise to someone reading the pin, so
 * the read view leaves them out.
 *
 * A pin is one of these if it has a `PlaceId` value. A `Type` on any other
 * pin (typed in by a person, or a GPX waypoint's <type>) is theirs and is
 * shown. Nothing is removed from the pin: the edit form lists both fields
 * and an export writes them back.
 */
const PLACE_SEARCH_NOISE: ReadonlySet<string> = new Set([PLACE_SEARCH_ID, 'Type'])

function fromPlaceSearch(feature: UserFeature): boolean {
  return !!feature.attributes?.some((a) => a.k === PLACE_SEARCH_ID && a.v.trim() !== '')
}

/**
 * The attributes the read view lists for a feature, in order: the layer's
 * fields first (as its schema orders them), then any the feature has of its
 * own. Only those with a value, a yes/no field as "Yes" or "No", and without
 * the place-search noise above. A feature with no layer (a built-in pin)
 * gets the same treatment. (Avenza's photo fields need no special case
 * here: they show when filled, like any other.)
 */
export function readAttributes(
  layer: Layer | undefined,
  feature: UserFeature,
): { name: string; value: string }[] {
  const values = feature.attributes ?? []
  const schema = layer?.schema ?? []
  const inSchema = new Set(schema.map((f) => f.name))
  const placed = fromPlaceSearch(feature)
  const hidden = (name: string) => placed && PLACE_SEARCH_NOISE.has(name)
  const out: { name: string; value: string }[] = []
  for (const field of schema) {
    if (hidden(field.name)) continue
    const v = values.find((a) => a.k === field.name)?.v.trim() ?? ''
    if (v === '') continue
    const yes = field.type === 'boolean' ? parseBool(v) : undefined
    out.push({ name: field.name, value: yes === undefined ? v : yes ? 'Yes' : 'No' })
  }
  for (const a of values) {
    if (inSchema.has(a.k) || a.v.trim() === '' || hidden(a.k)) continue
    out.push({ name: a.k, value: a.v.trim() })
  }
  return out
}

// ---- Imports ----

export interface ImportedPhoto {
  featureId: string
  blob: Blob
  /** File name inside the source archive, for messages. */
  name: string
}

/** Everything one imported file adds to My Data. Ids are fresh. */
export interface ImportResult {
  /** Display name (document or file name). */
  name: string
  layers: Layer[]
  features: UserFeature[]
  photos: ImportedPhoto[]
  icons: IconAsset[]
  warnings: string[]
  /**
   * Features whose geofence alerts were on in the file. Every fence arrives
   * with its alerts off (lib/kml.ts); these are the ones the import's note
   * offers to turn on, with the tap that asks for location.
   */
  fencesSwitchedOff?: string[]
}

export function photoRecords(result: ImportResult): FeaturePhoto[] {
  const now = Date.now()
  return result.photos.map((p, i) => ({
    id: newId(),
    featureId: p.featureId,
    blob: p.blob,
    // Keep the archive's order when the edit sheet sorts by createdAt.
    createdAt: now + i,
  }))
}

/** Feature fields an importer supplies (geometry comes separately). */
export type FeatureInit = Partial<
  Omit<UserFeature, 'id' | 'kind' | 'coordinates' | 'holes' | 'layerId' | 'times'>
> & {
  /** Per-vertex times (ms) for a line, or per part for multi-part lines. */
  times?: number[] | number[][]
}

const samePos = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1]

/** Unclose a ring and drop repeated closing vertices. */
function openRing(ring: Position[]): Position[] {
  const r = [...ring]
  while (r.length > 1 && samePos(r[0], r[r.length - 1])) r.pop()
  return r
}

const validPos = (p: unknown): p is Position =>
  Array.isArray(p) &&
  p.length >= 2 &&
  Number.isFinite(p[0]) &&
  Number.isFinite(p[1]) &&
  Math.abs(p[1] as number) <= 90 &&
  Math.abs(p[0] as number) <= 540

/**
 * Collects layers and features for one import. Any GeoJSON geometry is split
 * into editable pins, lines and areas (multi-parts become separate features
 * with the same name and attributes; polygon holes are kept).
 */
export class ImportBuilder {
  layers: Layer[] = []
  features: UserFeature[] = []
  /** Ids of features whose fence the file had switched on (ImportResult.fencesSwitchedOff). */
  fencesSwitchedOff: string[] = []
  photos: ImportedPhoto[] = []
  icons: IconAsset[] = []
  warnings: string[] = []
  private dropped = 0
  private readonly now = Date.now()
  private readonly source: LayerSource

  constructor(source: Omit<LayerSource, 'importedAt'> & { importedAt?: number }) {
    this.source = { importedAt: this.now, ...source }
  }

  addLayer(name: string, parentId?: string, patch: Partial<Layer> = {}): Layer {
    const siblings = this.layers.filter((l) => l.parentId === parentId).length
    const layer = newLayer(name.trim() || 'Layer', {
      parentId,
      order: siblings,
      source: this.source,
      createdAt: this.now,
      updatedAt: this.now,
      ...patch,
    })
    this.layers.push(layer)
    return layer
  }

  layer(id: string): Layer | undefined {
    return this.layers.find((l) => l.id === id)
  }

  /** Add one geometry (any GeoJSON type) as one or more features. */
  addGeometry(layerId: string, geometry: Geometry | null | undefined, init: FeatureInit): UserFeature[] {
    if (!geometry) {
      this.dropped++
      return []
    }
    const out: UserFeature[] = []
    const layer = this.layer(layerId)
    const base = (kind: UserFeature['kind']): Omit<UserFeature, 'coordinates'> => {
      const { times: _times, ...rest } = init
      void _times
      return {
        createdAt: this.now,
        updatedAt: this.now,
        ...rest,
        id: newId(),
        kind,
        layerId,
        name: init.name?.trim() || '',
        notes: init.notes ?? '',
        color: init.color ?? layer?.style.color ?? DEFAULT_LAYER_COLOR,
      }
    }
    const pin = (p: Position) => {
      if (!validPos(p)) return this.dropped++
      out.push({ ...base('pin'), coordinates: p })
    }
    const line = (coords: Position[], times?: number[]) => {
      const pts = coords.filter(validPos)
      if (pts.length < 2) return this.dropped++
      const f: UserFeature = { ...base('line'), coordinates: pts }
      if (times && times.length === coords.length && pts.length === coords.length) f.times = times
      out.push(f)
    }
    const area = (rings: Position[][]) => {
      const [outer, ...holes] = rings.map((r) => openRing(r.filter(validPos)))
      if (!outer || outer.length < 3) return this.dropped++
      const f: UserFeature = { ...base('area'), coordinates: outer }
      const keep = holes.filter((h) => h.length >= 3)
      if (keep.length) f.holes = keep
      out.push(f)
    }
    // A timed multi-part line (KML gx:MultiTrack, a GPX <trk> with several
    // <trkseg>) is one track with gaps, as a paused recording saves it.
    const track = (parts: Position[][], times: number[][]): boolean => {
      if (
        parts.length < 2 ||
        times.length !== parts.length ||
        parts.some((c, i) => c.length < 2 || times[i]?.length !== c.length || !c.every(validPos))
      ) {
        return false
      }
      out.push({
        ...base('line'),
        coordinates: parts.flat(),
        times: times.flat(),
        segmentStarts: startsOfParts(parts),
      })
      return true
    }
    const partTimes = (i: number): number[] | undefined => {
      const t = init.times
      if (!t?.length) return undefined
      return Array.isArray(t[0]) ? (t as number[][])[i] : i === 0 ? (t as number[]) : undefined
    }
    const visit = (g: Geometry) => {
      switch (g.type) {
        case 'Point':
          return pin(g.coordinates)
        case 'MultiPoint':
          return g.coordinates.forEach(pin)
        case 'LineString':
          return line(g.coordinates, partTimes(0))
        case 'MultiLineString':
          if (Array.isArray(init.times?.[0]) && track(g.coordinates, init.times as number[][])) return
          return g.coordinates.forEach((c, i) => line(c, partTimes(i)))
        case 'Polygon':
          return area(g.coordinates)
        case 'MultiPolygon':
          return g.coordinates.forEach(area)
        case 'GeometryCollection':
          return g.geometries.forEach(visit)
      }
    }
    visit(geometry)
    for (const f of out) stripFlatAltitude(f)
    this.features.push(...out)
    return out
  }

  /**
   * Leave out the file's empty layers (layersThatHold): a folder with no
   * features, no attribute fields and nothing beneath it would only arrive
   * as an empty layer. An icon only an empty layer used goes with it.
   */
  dropEmptyLayers() {
    const keep = layersThatHold(this.layers, this.features)
    if (keep.size === this.layers.length) return
    this.layers = this.layers.filter((l) => keep.has(l.id))
    // Siblings numbered 0, 1, 2… again.
    const next = new Map<string | undefined, number>()
    for (const l of [...this.layers].sort((a, b) => a.order - b.order)) {
      const n = next.get(l.parentId) ?? 0
      l.order = n
      next.set(l.parentId, n + 1)
    }
    const used = new Set<string>()
    for (const x of [...this.layers.map((l) => l.style), ...this.features]) {
      for (const s of [x.symbol, x.symbolIcon]) if (isImportedIcon(s)) used.add(s!.slice(ICON_PREFIX.length))
    }
    this.icons = this.icons.filter((i) => used.has(i.id))
  }

  /** Give unnamed features "<Kind> <n>" names, per layer. */
  private nameUnnamed() {
    const counts = new Map<string, number>()
    for (const f of this.features) {
      if (f.name) continue
      const label = { pin: 'Placemark', line: 'Line', area: 'Area' }[f.kind]
      const key = `${f.layerId}:${label}`
      const n = (counts.get(key) ?? 0) + 1
      counts.set(key, n)
      f.name = `${label} ${n}`
    }
  }

  /** "3 items without usable coordinates skipped", or nothing if none were. */
  skippedText(): string | undefined {
    if (!this.dropped) return undefined
    return `${this.dropped} item${this.dropped === 1 ? '' : 's'} without usable coordinates skipped`
  }

  result(name: string): ImportResult {
    this.nameUnnamed()
    const skipped = this.skippedText()
    if (skipped) this.warnings.push(skipped)
    const kept = new Set(this.features.map((f) => f.id))
    const fencesSwitchedOff = this.fencesSwitchedOff.filter((id) => kept.has(id))
    return {
      // File names from Avenza end in a space ("Name of layer .kml").
      name: name.trim() || this.layers[0]?.name || 'Imported file',
      layers: this.layers,
      features: this.features,
      photos: this.photos,
      icons: this.icons,
      warnings: this.warnings,
      ...(fencesSwitchedOff.length ? { fencesSwitchedOff } : {}),
    }
  }
}

/** Many tools write altitude 0 when they have none. If every vertex of a
 * feature is at exactly 0, drop the altitude so the feature stays 2-D. */
function stripFlatAltitude(f: UserFeature) {
  const all: Position[] =
    f.kind === 'pin'
      ? [f.coordinates as Position]
      : [...(f.coordinates as Position[]), ...(f.holes ?? []).flat()]
  if (!all.some((p) => p.length > 2)) return
  if (!all.every((p) => p.length < 3 || p[2] === 0)) return
  const flat = (p: Position): Position => [p[0], p[1]]
  if (f.kind === 'pin') f.coordinates = flat(f.coordinates as Position)
  else {
    f.coordinates = (f.coordinates as Position[]).map(flat)
    if (f.holes) f.holes = f.holes.map((h) => h.map(flat))
  }
}

/** Layer schema from the attribute values of its features: fields in first-
 * seen order, types inferred. `typed` supplies original typed values (DBF,
 * GeoJSON) where the text alone would be ambiguous. */
export function schemaFromFeatures(
  features: UserFeature[],
  typed?: Map<string, unknown[]>,
): AttrField[] {
  const values = new Map<string, unknown[]>()
  for (const f of features) {
    for (const a of f.attributes ?? []) {
      if (!values.has(a.k)) values.set(a.k, [])
      values.get(a.k)!.push(a.v)
    }
  }
  return [...values.entries()].map(([name, vals]) => ({
    name,
    type: inferAttrType(typed?.get(name) ?? vals),
  }))
}

/** Normalise booleans in features' values to match their layer schema. */
export function normalizeToSchema(features: UserFeature[], schema: AttrField[]) {
  const types = new Map(schema.map((s) => [s.name, s.type]))
  for (const f of features) {
    if (!f.attributes) continue
    f.attributes = f.attributes.map((a) => {
      const t = types.get(a.k)
      return t ? { k: a.k, v: normalizeAttrValue(t, a.v) } : a
    })
  }
}
