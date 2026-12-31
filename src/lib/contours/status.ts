import type { ContourOutcome } from './client'
import type { TileId } from './grid'
import { stepsText, type ContourSteps, type HeightUnit } from './steps'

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

export interface ContourStatusInput {
  on: boolean
  /** The base map showing; 'none' while a custom map is open on its own. */
  basemap: 'streets' | 'satellite' | 'none'
  unit: HeightUnit
  /**
   * The view: its steps (null when zoomed out too far for any), the tiles of
   * lines MapLibre draws it from, and whether the far ground of a tilted
   * view goes without (src/map/contour-layers.ts); null before there is a map.
   */
  view: { steps: ContourSteps | null; tiles: TileId[]; far: boolean } | null
  /** What became of a tile of lines at the view's steps, if it has been made (ContourClient.outcome). */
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

/**
 * The row's words for the view. A step is said only once some tile on
 * screen has been made with it: while every tile is still being made, the
 * row says so, and claims nothing.
 */
export function contourStatus({ on, basemap, unit, view, outcome, online }: ContourStatusInput): ContourStatus {
  if (!on) return { line: `Lines of equal height, in ${UNIT_WORD[unit]}`, warn: false }
  if (basemap === 'none') return { line: 'Not drawn while a map is open on its own: they belong to the base map.', warn: false }
  if (!view) return { line: `Lines of equal height, in ${UNIT_WORD[unit]}`, warn: false }
  if (!view.steps) return { line: 'Zoom in to see them: none are drawn this far out.', warn: false }
  let drawn = 0
  let none = 0
  let part = 0
  let failed = 0
  let waiting = 0
  for (const tile of view.tiles) {
    const o = outcome(tile)
    if (o === 'none') none++
    else if (o === 'part') part++
    else if (o === 'failed') failed++
    else if (o) drawn++
    else waiting++
  }
  const far = view.far ? ' None on the far ground, where they would crowd.' : ''
  const what = `${stepsText(view.steps, unit)}.`
  if (drawn + part) {
    const notes = [
      ...(none + part ? ['No terrain for part of this view: no lines there.'] : []),
      ...(failed ? ['Some of the lines here couldn’t be made.'] : []),
    ]
    return { line: [what, ...notes].join(' ') + far, warn: notes.length > 0 }
  }
  if (waiting) return { line: 'Drawing the lines for this view…', warn: false }
  if (failed && !none) return { line: 'The lines for this view couldn’t be made.', warn: true }
  if (!none) return { line: 'Drawing the lines for this view…', warn: false }
  return {
    line: online
      ? 'No lines here yet: the terrain for this view hasn’t loaded.'
      : 'No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved.',
    warn: true,
  }
}
