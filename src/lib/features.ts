import type { Feature, FeatureCollection, Position } from 'geojson'
import { displaySymbol } from './avenza-icons'
import { FIELD_SYMBOLS, symbolGroup } from './symbol-set'
import { formatCoord } from './coords'
import { pathLengthMeters, ringAreaSqMeters } from './measure'
import { segmentedDurationMs, segmentedLengthM, splitSegments } from './track'
import {
  formatArea,
  formatDistance,
  formatPace,
  formatSpeed,
  getUnitSettings,
} from './units'

/** A map object in My Data: dropped pin, drawn line or area, recorded
 * track, or anything imported (KML/KMZ, GPX, shapefile, CSV). Every feature
 * belongs to one layer (see layers.ts), which owns its schema and default
 * style. Style fields left undefined fall back to the defaults below. */
export interface UserFeature {
  id: string
  kind: 'pin' | 'line' | 'area'
  name: string
  notes: string
  /** Pin colour, or the line/outline colour of a line or area. */
  color: string
  /** Pin: single position. Line/area: vertex list (area ring is unclosed). */
  coordinates: Position | Position[]
  /** Areas only: inner rings (holes, e.g. unburned islands), each unclosed. */
  holes?: Position[][]
  /** Pin symbol: a field symbol key (symbol-set), an NWCG key ('nwcg-…'), an
   * icon imported from a KMZ ('icon-<id>', stored in the icons store), or a
   * key this version of the app doesn't know (from a newer version: kept so
   * it is drawn again after an update and goes out again in a file).
   * Empty/undefined = plain pin. What is drawn: displaySymbol (avenza-icons.ts). */
  symbol?: string
  /** The picture that came in the file with a `symbol` this version doesn't
   * know ('icon-<id>'): what the pin is drawn with until the app knows the
   * key. Not set for a symbol the app can draw. */
  symbolIcon?: string
  /** Remote icon URL kept from an import (e.g. Avenza's own pin icons) so a
   * re-export shows the same icon there. Never fetched by us. A few of
   * Avenza's built-in icons are drawn as one of our symbols while `symbol`
   * is empty (avenza-icons.ts, displaySymbol). */
  iconHref?: string
  /** Owning layer id (layers.ts). */
  layerId: string
  /** @deprecated Layer *name* from before layers existed. Only the one-time
   * migration (mydata.ts) reads it; it is removed from migrated records. */
  layer?: string
  /** Line/outline width in px (default DEFAULT_LINE_WIDTH). */
  width?: number
  /** Area fill colour (default: the line colour). */
  fill?: string
  /** Area fill opacity 0–1 (default DEFAULT_FILL_OPACITY). */
  fillOpacity?: number
  /** Per-vertex timestamps for recorded tracks (parallel to coordinates). */
  times?: number[]
  /** Lines only: a track that was paused and resumed. Index of the first
   * vertex of each later segment; nothing is drawn or measured across the
   * gap before it (see track.ts). */
  segmentStarts?: number[]
  /** Attribute values, in display order. Values are text; the layer schema
   * (layers.ts) says which are typed fields. Keys not in the schema are
   * per-feature fields. */
  attributes?: { k: string; v: string }[]
  /** Entry/exit alerting. Radius applies to pin and line fences. */
  geofence?: { enabled: boolean; radiusM?: number }
  /** When it came onto this phone from outside its Mark and drawing tools:
   * a file (opened, dropped or handed over by another app), a link or QR
   * code, plotted photos, or a copy of a built-in pin (arrived.ts). Kept
   * through edits and moves. A mark with it is never shared with the crew by
   * itself, whatever kind is kept shared (src/lib/crew/kinds.ts). */
  importedAt?: number
  createdAt: number
  updatedAt: number
}

export const DEFAULT_LINE_WIDTH = 3
export const DEFAULT_FILL_OPACITY = 0.25

/**
 * @deprecated The field symbols as the app first listed them (label, badge
 * colour and automatic layer by key). The list itself, the search words and
 * the drawings are in symbol-set; draw a symbol with SymbolIcon / FeatureIcon
 * or symbol-set/draw.ts.
 */
export const FIRE_SYMBOLS: Record<string, { label: string; color: string; layer: string }> = Object.assign(
  // No prototype: FIRE_SYMBOLS[text from a file] finds a symbol or nothing,
  // never "constructor" or "__proto__" (see own.ts).
  Object.create(null) as Record<string, { label: string; color: string; layer: string }>,
  Object.fromEntries(
    FIELD_SYMBOLS.map((s) => [s.key, { label: s.label, color: s.fill ?? symbolGroup(s.group).fill, layer: s.layer }]),
  ),
)

/** Layer that new features of each kind land in when nothing else applies. */
export const DEFAULT_LAYERS: Record<UserFeature['kind'], string> = {
  pin: 'Placemarks',
  line: 'Lines',
  area: 'Areas',
}

export const FEATURE_COLORS = [
  '#e11d1d', // red — fire edge
  '#111111', // black — machine guard
  '#f97316', // orange — general track
  '#facc15', // yellow
  '#22c55e', // green
  '#3b82f6', // blue
  '#a855f7', // purple
  '#ffffff', // white
]

export const KIND_ICONS: Record<UserFeature['kind'], string> = {
  pin: '📍',
  line: '─',
  area: '▰',
}

export function featureGeometry(f: UserFeature): Feature['geometry'] {
  if (f.kind === 'pin') {
    return { type: 'Point', coordinates: f.coordinates as Position }
  }
  if (f.kind === 'line') {
    const coords = f.coordinates as Position[]
    const parts = splitSegments(coords, f.segmentStarts).filter((p) => p.length >= 2)
    return parts.length > 1
      ? { type: 'MultiLineString', coordinates: parts }
      : { type: 'LineString', coordinates: parts[0] ?? coords }
  }
  const close = (ring: Position[]) => [...ring, ring[0]]
  return {
    type: 'Polygon',
    coordinates: [close(f.coordinates as Position[]), ...(f.holes ?? []).map(close)],
  }
}

/**
 * The most of a name the map draws as a label. A name from a file can be any
 * length; a label of tens of thousands of characters breaks MapLibre's label
 * layout (a crafted 50,000-character name stopped "Send this area as a map"
 * for good), and nobody reads a label that long. The whole name stays in the
 * lists and the pin sheet.
 */
export const MAP_LABEL_MAX = 120

export function mapLabel(name: string): string {
  if (name.length <= MAP_LABEL_MAX) return name
  const chars = Array.from(name)
  return chars.length <= MAP_LABEL_MAX ? name : `${chars.slice(0, MAP_LABEL_MAX - 1).join('')}…`
}

export function featuresToGeoJSON(features: UserFeature[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => ({
      type: 'Feature',
      properties: {
        id: f.id,
        kind: f.kind,
        name: mapLabel(f.name),
        notes: f.notes,
        color: f.color,
        symbol: displaySymbol(f) ?? '',
        width: f.width ?? DEFAULT_LINE_WIDTH,
        fill: f.fill ?? f.color,
        fillOpacity: f.fillOpacity ?? DEFAULT_FILL_OPACITY,
      },
      geometry: featureGeometry(f),
    })),
  }
}

/**
 * A pin's elevation as its file or GPS fix recorded it (the third
 * coordinate), in metres; null when it has none. A 0 counts: an import drops
 * the 0 that tools write for "no elevation" (layers.ts, stripFlatAltitude),
 * so a 0 still here was given. Not the terrain's elevation at the pin, which
 * the sheet reads from the map's terrain tiles (elevation.ts).
 */
export function recordedElevation(f: UserFeature): number | null {
  if (f.kind !== 'pin') return null
  const z = (f.coordinates as Position)[2]
  return typeof z === 'number' && Number.isFinite(z) ? z : null
}

/** "1.24 km" for lines, "515 ha" for areas, coordinates for pins — in the chosen units. */
export function featureStat(f: UserFeature): string {
  if (f.kind === 'pin') return formatCoord(f.coordinates as Position, getUnitSettings().coords)
  const pts = f.coordinates as Position[]
  if (f.kind === 'line') return formatDistance(segmentedLengthM(pts, f.segmentStarts))
  const holes = (f.holes ?? []).reduce((sum, h) => sum + ringAreaSqMeters(h), 0)
  return formatArea(Math.max(0, ringAreaSqMeters(pts) - holes))
}

/** The feature sheet's numbers: featureStat plus perimeter, or a track's time, speed and pace. */
export function featureDetails(f: UserFeature): string[] {
  const out = [featureStat(f)]
  if (f.kind === 'area') {
    const ring = f.coordinates as Position[]
    out.push(`perimeter ${formatDistance(pathLengthMeters([...ring, ring[0]]))}`)
  }
  const times = f.times
  if (f.kind === 'line' && times && times.length >= 2) {
    // Time and distance while recording: pauses (segment gaps) left out.
    const durationMs = segmentedDurationMs(times, f.segmentStarts)
    const meters = segmentedLengthM(f.coordinates as Position[], f.segmentStarts)
    if (durationMs > 0) {
      out.push(`avg ${formatSpeed(meters / (durationMs / 1000))}`)
      const pace = formatPace(durationMs, meters)
      if (pace) out.push(pace)
    }
  }
  const pauses = f.kind === 'line' ? splitSegments(f.coordinates as Position[], f.segmentStarts).length - 1 : 0
  if (pauses > 0) out.push(`paused ${pauses}×`)
  return out
}
