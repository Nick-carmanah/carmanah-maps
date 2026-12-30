import type { NetFailure } from './net'

/**
 * "No map saved here": what the map says when it has no base map to draw.
 *
 * Without signal, the base map is only there where an area was saved
 * (src/lib/packs/), and only from the zoom the area was saved at. Elsewhere
 * the map used to be plain beige with nothing said. MapView now watches which
 * base map tiles load and which fail (BasemapWatch), and once the map has
 * settled with none drawn in view, says so on the map (mapNotice), with a way
 * to the nearest saved area and to Offline maps. Pins, tracks, imported maps
 * and the blue dot carry on underneath.
 *
 * While there is still signal, a quiet line says when the view isn't saved
 * (unsavedHint), so a crew can save it before they lose signal.
 *
 * All of it is plain logic, with no map, so it can be tested.
 */

/** Is the base map drawn in the view? 'loading' until its tiles have answered. */
export type MapCover = 'drawn' | 'blank' | 'loading'

/** Base map tiles MapLibre draws the view from. */
export interface ViewTiles {
  z: number
  tiles: [number, number][]
}

/** The base map's vector tiles: 512 px, so MapLibre asks for floor(zoom), up to z14 and enlarged past it. */
export const BASEMAP_MAX_ZOOM = 14
/**
 * How many zoom levels coarser a drawn tile still counts as a map here.
 * MapLibre draws a coarser tile in place of a missing one, and a saved area
 * holds whole zoom-6 tiles hundreds of km wide: one of those under a zoom-11
 * view is a near-empty screen, which a person would call no map.
 */
export const COARSER_LEVELS = 2
/** Tiles remembered: enough for a long day of moving about, not unbounded. */
const REMEMBERED = 6000
/** A pitched view can reach the horizon: past this many tiles, look at the middle only. */
const MAX_VIEW_TILES = 400

const key = (z: number, x: number, y: number) => `${z}/${x}/${y}`

/** Tile x, y at zoom z for a point (Web Mercator, as MapLibre). */
export function tileAt(lng: number, lat: number, z: number): [number, number] {
  const n = 2 ** z
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat))
  const rad = (clamped * Math.PI) / 180
  const x = Math.floor(((lng + 180) / 360) * n)
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n)
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))]
}

/** The base map tiles under a view. */
export function viewTiles(
  view: { west: number; south: number; east: number; north: number; center: [number, number] },
  zoom: number,
  maxZoom = BASEMAP_MAX_ZOOM,
): ViewTiles {
  const z = Math.max(0, Math.min(maxZoom, Math.floor(zoom)))
  const [x0, y0] = tileAt(view.west, view.north, z)
  const [x1, y1] = tileAt(view.east, view.south, z)
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_VIEW_TILES || x1 < x0 || y1 < y0) {
    const [cx, cy] = tileAt(view.center[0], view.center[1], z)
    return { z, tiles: [[cx, cy]] }
  }
  const tiles: [number, number][] = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([x, y])
  return { z, tiles }
}

/** Which base map tiles loaded and which failed, from the map's own events. */
export class BasemapWatch {
  private loaded = new Set<string>()
  private failed = new Set<string>()
  private down = false
  private lastFailure: NetFailure | null = null

  tileLoaded(z: number, x: number, y: number): void {
    const k = key(z, x, y)
    this.failed.delete(k)
    this.loaded.delete(k) // newest last, so the oldest go first
    this.loaded.add(k)
    this.down = false
    trim(this.loaded)
  }

  /** A tile failed; `failure` says why, when known (src/lib/net.ts). */
  tileFailed(z: number, x: number, y: number, failure: NetFailure | null = null): void {
    const k = key(z, x, y)
    this.loaded.delete(k)
    this.failed.add(k)
    if (failure) this.lastFailure = failure
    trim(this.failed)
  }

  /** The base map couldn't start at all (no signal, nothing ever saved). */
  sourceFailed(failure: NetFailure | null = null): void {
    this.down = true
    if (failure) this.lastFailure = failure
  }

  /** The base map has started after all (its description came): its tiles are on their way. */
  sourceStarted(): void {
    this.down = false
  }

  /** Has the base map failed to start at all? */
  isDown(): boolean {
    return this.down
  }

  /** Why tiles last failed, when known. */
  why(): NetFailure | null {
    return this.lastFailure
  }

  /** The tiles that failed and haven't loaded since: what "Try again" asks for. */
  failedTiles(): Tile[] {
    return [...this.failed].map((k) => {
      const [z, x, y] = k.split('/').map(Number)
      return { z, x, y }
    })
  }

  /**
   * Is the base map drawn in this view? `drawn` is what MapLibre is drawing
   * right now (its renderable tiles), when it can say; else the tiles this
   * watcher saw load, which can include some MapLibre has since let go.
   * `failed`: the view's own tiles MapLibre holds as failed, at any zoom (in
   * 3D the view's tiles are at several, and none need be at the view's own),
   * when it can say; else only those this watcher saw fail at the view's zoom.
   */
  cover(view: ViewTiles, drawn: (Tile & { hasLoaded?: boolean })[] | null = null, failed: Tile[] | null = null): MapCover {
    if (this.down) return 'blank'
    if (drawn) {
      // MapLibre also draws a tile it is loading again ('expired',
      // 'reloading'), a failed one with nothing in it included. Where it is
      // known whether the tile has loaded, that alone decides: past zoom 14,
      // the one drawn for 14 stays a map while Try again loads it again, and
      // an empty copy is no map even once another copy of the same server
      // tile has loaded. Else, one whose server tile failed isn't a map.
      const real = (t: Tile & { hasLoaded?: boolean }) => t.hasLoaded ?? !this.failed.has(key(t.z, t.x, t.y))
      if (drawn.some((t) => t.z >= view.z - COARSER_LEVELS && tileInView(t, view) && real(t))) return 'drawn'
    } else {
      for (const [x, y] of view.tiles) {
        for (let up = 0; up <= COARSER_LEVELS && view.z - up >= 0; up++) {
          if (this.loaded.has(key(view.z - up, x >> up, y >> up))) return 'drawn'
        }
      }
    }
    const failedHere = view.tiles.some(([x, y]) => this.failed.has(key(view.z, x, y))) || !!failed?.some((t) => tileInView(t, view))
    return failedHere ? 'blank' : 'loading'
  }
}

/** A tile: zoom, column, row. */
export interface Tile {
  z: number
  x: number
  y: number
}

/** Does a tile, at any zoom, cover part of the view? */
export function tileInView(t: Tile, view: ViewTiles): boolean {
  if (t.z <= view.z) {
    const d = view.z - t.z
    return view.tiles.some(([x, y]) => x >> d === t.x && y >> d === t.y)
  }
  const d = t.z - view.z
  return view.tiles.some(([x, y]) => t.x >> d === x && t.y >> d === y)
}

/** Pixels the map would have to move before it is looking at a different place. */
const MOVED_PX = 32

/**
 * Has the map moved enough to be looking somewhere else? MapLibre says it
 * has settled every time it draws (a new GPS point on a track, the blue
 * dot), so the "not saved" line waits for a real move, not a redraw.
 */
export function movedEnough(
  before: { center: [number, number]; zoom: number },
  after: { center: [number, number]; zoom: number },
): boolean {
  if (Math.abs(before.zoom - after.zoom) >= 0.05) return true
  const scale = 512 * 2 ** after.zoom
  const x = (lng: number) => ((lng + 180) / 360) * scale
  const y = (lat: number) => {
    const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * scale
  }
  return Math.hypot(x(after.center[0]) - x(before.center[0]), y(after.center[1]) - y(before.center[1])) >= MOVED_PX
}

function trim(set: Set<string>) {
  if (set.size <= REMEMBERED) return
  const extra = set.size - REMEMBERED
  let i = 0
  for (const k of set) {
    if (i++ >= extra) break
    set.delete(k)
  }
}

// ---- What to say ----------------------------------------------------------

/** A saved area, as the notice needs it. */
export interface SavedArea {
  id: string
  name: string
  /** West, south, east, north. */
  bbox: [number, number, number, number]
  /** The base map's zooms in it. */
  minzoom: number
  maxzoom: number
}

export interface NoticeInput {
  /** What the map is drawing under everything: 'none' while an imported map is open on its own. */
  basemap: 'streets' | 'satellite' | 'none'
  cover: MapCover
  center: [number, number]
  zoom: number
  /** An imported map (a GeoPDF) is open over the middle of the view. */
  importedCovers: boolean
  saved: SavedArea[]
  why: NetFailure | null
  /** A read from the saved areas on the phone has been under way a while (hooks/useBasemapStatus.ts). */
  opening?: StillOpening
}

/**
 * A read of the streets map from the saved areas on the phone under way a
 * while: 'list' while it waits for the list of saved areas (nobody can know
 * yet whether one covers the place), 'map' once it is reading a saved area's
 * map. Null: none.
 */
export type StillOpening = 'list' | 'map' | null

export type MapNotice =
  | {
      kind: 'no-map'
      title: string
      text: string
      /** The closest saved area and how far its edge is, in metres (0: the view is inside its box). */
      nearest: { area: SavedArea; metres: number } | null
    }
  | { kind: 'zoom-in'; title: string; text: string; area: SavedArea }
  /** `short`: the title, when the note has room for one line only. */
  | { kind: 'opening'; title: string; text: string; short: string }

const inside = ([lng, lat]: [number, number], [w, s, e, n]: SavedArea['bbox']) =>
  lng >= w && lng <= e && lat >= s && lat <= n

/** Metres from a point to the nearest edge of a box (0 inside it). */
export function metresToBox([lng, lat]: [number, number], [w, s, e, n]: SavedArea['bbox']): number {
  const toLng = Math.max(w, Math.min(e, lng))
  const toLat = Math.max(s, Math.min(n, lat))
  const rad = Math.PI / 180
  const dLat = (toLat - lat) * rad
  const dLng = (toLng - lng) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat * rad) * Math.cos(toLat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)))
}

/** A distance as it is worth saying: whole km past 10 km, tenths past 1 km. */
export function roundDistance(metres: number): number {
  if (metres >= 10_000) return Math.round(metres / 1000) * 1000
  if (metres >= 1000) return Math.round(metres / 100) * 100
  return Math.round(metres / 10) * 10
}

/** A formatted distance without the decimals not worth saying: "104 km", "2.3 km". */
export function roughDistance(formatted: string): string {
  return formatted.replace(/^(\d+(?:\.\d+)?) (km|mi|NM|ch)$/, (_, n: string, unit: string) => {
    const v = Number(n)
    return `${v >= 10 ? Math.round(v).toLocaleString('en-CA') : v.toFixed(1)} ${unit}`
  })
}

function reason(why: NetFailure | null): string {
  if (why === 'no-answer') return 'The signal is too weak to load the map. '
  if (why === 'server') return "The map server isn't working right now. "
  if (why === 'offline') return 'No signal. '
  return ''
}

/** What the map should say about its base map, or null for nothing. */
export function mapNotice(input: NoticeInput): MapNotice | null {
  if (input.basemap !== 'streets' || input.importedCovers || input.cover === 'drawn') return null
  // The list of saved areas not read yet: whether one covers this place can't be known, so nothing is promised.
  if (input.opening === 'list') {
    return {
      kind: 'opening',
      title: 'Still looking through the saved maps',
      text: "The phone is slow to read its saved maps, so it can't say yet whether one covers this place. If one does, it will show here.",
      short: 'Still looking through saved maps.',
    }
  }
  // Saved, but slow to read: not "no map", and nothing to save. It shows when it opens.
  if (input.opening) {
    return {
      kind: 'opening',
      title: 'The saved map is still opening',
      text: 'The phone is slow to read its saved maps. The map will show here as soon as they open.',
      short: 'Saved map still opening.',
    }
  }
  if (input.cover !== 'blank') return null
  const here = input.saved.filter((a) => inside(input.center, a.bbox))
  const z = Math.floor(input.zoom)
  const tooFar = here.filter((a) => z < a.minzoom)
  if (here.length && tooFar.length === here.length) {
    const area = tooFar.reduce((best, a) => (a.minzoom < best.minzoom ? a : best))
    return {
      kind: 'zoom-in',
      title: 'Zoomed out past the saved map',
      text: `${area.name} is saved from a closer zoom. Zoom in to see it.`,
      area,
    }
  }
  if (!input.saved.length) {
    return {
      kind: 'no-map',
      title: 'No map saved here',
      text: `${reason(input.why)}Nothing is saved on this phone yet. Save an area in Offline maps when you have signal.`,
      nearest: null,
    }
  }
  let nearest: { area: SavedArea; metres: number } | null = null
  for (const area of input.saved) {
    const metres = metresToBox(input.center, area.bbox)
    if (!nearest || metres < nearest.metres) nearest = { area, metres }
  }
  return {
    kind: 'no-map',
    title: 'No map saved here',
    text: `${reason(input.why)}Save an area when you have signal.`,
    nearest,
  }
}

/** Closer than this, a crew is looking at a place to work in, not finding their way about. */
export const HINT_MIN_ZOOM = 10

/** Is this view saved, at this zoom? (Past a saved area's last zoom it is enlarged, so still saved.) */
export function savedHere(center: [number, number], zoom: number, saved: SavedArea[]): boolean {
  const z = Math.floor(zoom)
  return saved.some((a) => inside(center, a.bbox) && z >= a.minzoom)
}

/**
 * The quiet line while there is still signal: "This view isn't saved for
 * offline use". Only close in, with the base map drawn from the network,
 * over no imported map, and not once the person has closed it.
 */
export function unsavedHint(input: {
  basemap: 'streets' | 'satellite' | 'none'
  cover: MapCover
  center: [number, number]
  zoom: number
  importedCovers: boolean
  saved: SavedArea[]
  online: boolean
  dismissed: boolean
}): boolean {
  return (
    !input.dismissed &&
    input.online &&
    input.basemap !== 'none' &&
    !input.importedCovers &&
    input.zoom >= HINT_MIN_ZOOM &&
    (input.basemap === 'satellite' || input.cover === 'drawn') &&
    !savedHere(input.center, input.zoom, input.saved)
  )
}
