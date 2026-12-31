/**
 * Which contour lines are drawn at each zoom, in metres or in feet
 * (docs/contour-lines.md).
 *
 * The step follows the map's zoom so the lines stay apart: on a 45° slope
 * in BC they are 6 px apart or more at every zoom (test/contours-steps.test.ts
 * works it out). One step for the whole view, flat or tilted: the Layers
 * row says it, and the screen shows it everywhere it shows lines. A heavier
 * line carries its height: every fifth from zoom 12, and every second at
 * zooms 10 and 11, where every fifth would leave an ordinary mountain view
 * with no height written on it. Steps are round numbers in the unit the
 * person chose (Profile and settings → Altitude), never a metre step written
 * in feet.
 *
 * 20 m (100 ft) is as fine as it goes. The heights are one number for each
 * 25 m or so of ground, good to about 10 m in steep country
 * (src/lib/elevation.ts): finer lines would claim detail the data doesn't have.
 *
 * Nothing here touches the page: the worker reads it too.
 */

/** The unit heights are shown in: the Altitude setting (src/lib/units.ts). */
export type HeightUnit = 'm' | 'ft'

/** Metres in one unit (0.3048 is the foot's exact definition, as in units.ts). */
export const METRES_PER: Record<HeightUnit, number> = { m: 1, ft: 0.3048 }

/** No lines when the map is zoomed out past this: at zoom 9 even 1000 m lines crowd, and say little. */
export const CONTOUR_MIN_ZOOM = 10

/**
 * Tiles of lines are 512 px, as MapLibre wants a vector tile: flat, a tile's
 * zoom is the map's zoom, whole. A tile of lines at zoom z covers the same
 * ground as the 256 px terrain tile at zoom z (src/lib/contours/grid.ts).
 */
export const CONTOUR_TILE_SIZE = 512
/** The shallowest tiles of lines. */
export const CONTOUR_TILE_MIN = CONTOUR_MIN_ZOOM
/** The deepest tiles of lines; closer in, the map stretches these. */
export const CONTOUR_TILE_MAX = 15

/** The step between lines, and between heavier lines, from each zoom of the map in, coarsest first. */
const STEPS: Record<HeightUnit, readonly (readonly [fromZoom: number, every: number, heavy: number])[]> = {
  m: [
    [10, 500, 1000],
    [11, 200, 400],
    [12, 100, 500],
    [13, 50, 250],
    [14, 20, 100],
  ],
  ft: [
    [10, 1000, 2000],
    [11, 500, 1000],
    [12, 500, 2500],
    [13, 200, 1000],
    [14, 100, 500],
  ],
}

export interface ContourSteps {
  /** A line at every multiple of this, in the unit. */
  every: number
  /** A heavier, labelled line at every multiple of this. */
  heavy: number
}

/** The lines for the map's zoom, or null when zoomed out too far for any. */
export function contourSteps(zoom: number, unit: HeightUnit): ContourSteps | null {
  if (!(zoom >= CONTOUR_MIN_ZOOM)) return null
  let steps: ContourSteps = { every: STEPS[unit][0][1], heavy: STEPS[unit][0][2] }
  for (const [from, every, heavy] of STEPS[unit]) if (zoom >= from) steps = { every, heavy }
  return steps
}

/** Every zoom from which the step changes, with its steps: for the docs and the tests. */
export function contourStepTable(unit: HeightUnit): { fromZoom: number; steps: ContourSteps }[] {
  return STEPS[unit].map(([fromZoom, every, heavy]) => ({ fromZoom, steps: { every, heavy } }))
}

/** Are these steps one of the table's, for that unit (a tile address names them: nothing else is made)? */
export function knownSteps(unit: HeightUnit, every: number, heavy: number): boolean {
  return STEPS[unit]?.some(([, e, h]) => e === every && h === heavy) ?? false
}

/** "Every 20 m, heavier every 100 m": what the Layers row says is on the map. */
export function stepsText(steps: ContourSteps, unit: HeightUnit): string {
  const n = (v: number) => v.toLocaleString('en-CA')
  return `A line every ${n(steps.every)} ${unit}, a heavier one every ${n(steps.heavy)} ${unit}`
}
