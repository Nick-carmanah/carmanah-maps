import type { ContourOutcome } from './client'
import type { TileId } from './grid'
import { CONTOUR_MAX_ZOOM, contourSteps, stepsText, type HeightUnit } from './steps'

/**
 * What the Contour lines row in Layers says. The switch being on never
 * stands for lines being on the map: the row says what is drawn in this
 * view, and why when nothing is (zoomed out too far, no terrain here, a
 * custom map open on its own).
 */

export const CONTOUR_KEY = 'carmanah-contours'

/** Is the switch on (remembered on this phone, like the other layer switches)? Off until someone turns it on. */
export function readContoursOn(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): boolean {
  try {
    return storage?.getItem(CONTOUR_KEY) === '1'
  } catch {
    return false // storage blocked: off
  }
}

export function writeContoursOn(on: boolean, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): void {
  try {
    storage?.setItem(CONTOUR_KEY, on ? '1' : '0')
  } catch {
    // Full or blocked: the choice holds for this visit.
  }
}

/** The view's box: west, south, east, north. */
export type ViewBox = [number, number, number, number]

/** At most this many tiles are looked at for a view (a tilted 3D view covers many). */
const TILES_MAX = 64

const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat))
const tileX = (lng: number, z: number) => ((lng + 180) / 360) * 2 ** z
function tileY(lat: number, z: number): number {
  const r = (clampLat(lat) * Math.PI) / 180
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z
}

/** The tiles of lines the map draws a view from, at its zoom (the middle ones, when there are very many). */
export function viewTiles([west, south, east, north]: ViewBox, zoom: number): TileId[] {
  const z = Math.min(CONTOUR_MAX_ZOOM, Math.floor(zoom))
  const n = 2 ** z
  let x0 = Math.floor(tileX(west, z))
  let x1 = Math.floor(tileX(east, z))
  let y0 = Math.max(0, Math.floor(tileY(north, z)))
  let y1 = Math.min(n - 1, Math.floor(tileY(south, z)))
  const side = Math.floor(Math.sqrt(TILES_MAX))
  if (x1 - x0 + 1 > side) {
    x0 = Math.floor((x0 + x1) / 2) - side / 2 + 1
    x1 = x0 + side - 1
  }
  if (y1 - y0 + 1 > side) {
    y0 = Math.floor((y0 + y1) / 2) - side / 2 + 1
    y1 = y0 + side - 1
  }
  const out: TileId[] = []
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ z, x: ((x % n) + n) % n, y })
  return out
}

export interface ContourStatusInput {
  on: boolean
  /** The base map showing; 'none' while a custom map is open on its own. */
  basemap: 'streets' | 'satellite' | 'none'
  unit: HeightUnit
  /** The map's zoom and box; null before there is a map. */
  view: { zoom: number; box: ViewBox } | null
  /** What became of a tile of lines, if it has been made (ContourClient.outcome). */
  outcome: (tile: TileId) => ContourOutcome | undefined
  /** Does the phone say it has signal? */
  online: boolean
}

export interface ContourStatus {
  line: string
  /** Lines the person may be expecting aren't on the map. */
  warn: boolean
}

const UNIT_WORD: Record<HeightUnit, string> = { m: 'metres', ft: 'feet' }

export function contourStatus({ on, basemap, unit, view, outcome, online }: ContourStatusInput): ContourStatus {
  if (!on) return { line: `Lines of equal height, in ${UNIT_WORD[unit]}`, warn: false }
  if (basemap === 'none') return { line: 'Not drawn while a map is open on its own: they belong to the base map.', warn: false }
  if (!view) return { line: `Lines of equal height, in ${UNIT_WORD[unit]}`, warn: false }
  const steps = contourSteps(view.zoom, unit)
  if (!steps) return { line: 'Zoom in to see them: none are drawn this far out.', warn: false }
  let drawn = 0
  let none = 0
  for (const tile of viewTiles(view.box, view.zoom)) {
    const o = outcome(tile)
    if (o === 'none') none++
    else if (o) drawn++
  }
  const what = `${stepsText(steps, unit)}.`
  if (!none) return { line: what, warn: false }
  if (drawn) return { line: `${what} No terrain for part of this view: no lines there.`, warn: true }
  return {
    line: online
      ? 'No lines here yet: the terrain for this view hasn’t loaded.'
      : 'No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved.',
    warn: true,
  }
}
