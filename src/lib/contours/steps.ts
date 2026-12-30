/**
 * Which contour lines are drawn at each zoom, in metres or in feet
 * (docs/contour-lines.md).
 *
 * The step follows the zoom so the lines stay apart: on a 45° slope in BC
 * they are 6 px apart or more at every zoom (test/contours-steps.test.ts
 * works it out). Every fifth line is heavier and carries its height. Steps
 * are round numbers in the unit the person chose (Profile and settings →
 * Altitude), never a metre step written in feet.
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

/** No lines when zoomed out past this: at zoom 9 even 1000 m lines crowd, and say little. */
export const CONTOUR_MIN_ZOOM = 10
/** The closest zoom lines are made for; closer in, the map stretches these. */
export const CONTOUR_MAX_ZOOM = 15
/** Every fifth line is heavier, and labelled. */
export const HEAVY_EVERY = 5

/** The step between lines from each zoom in, coarsest first. */
const STEPS: Record<HeightUnit, readonly (readonly [fromZoom: number, every: number])[]> = {
  m: [
    [10, 500],
    [11, 200],
    [12, 100],
    [13, 50],
    [14, 20],
  ],
  ft: [
    [10, 2000],
    [11, 1000],
    [12, 500],
    [13, 200],
    [14, 100],
  ],
}

export interface ContourSteps {
  /** A line at every multiple of this, in the unit. */
  every: number
  /** A heavier, labelled line at every multiple of this. */
  heavy: number
}

/** The lines for a zoom (the map's, or a tile's), or null when zoomed out too far for any. */
export function contourSteps(zoom: number, unit: HeightUnit): ContourSteps | null {
  if (!(zoom >= CONTOUR_MIN_ZOOM)) return null
  let every = STEPS[unit][0][1]
  for (const [from, step] of STEPS[unit]) if (zoom >= from) every = step
  return { every, heavy: every * HEAVY_EVERY }
}

/** Every zoom from which the step changes, with its steps: for the docs and the tests. */
export function contourStepTable(unit: HeightUnit): { fromZoom: number; steps: ContourSteps }[] {
  return STEPS[unit].map(([fromZoom, every]) => ({ fromZoom, steps: { every, heavy: every * HEAVY_EVERY } }))
}

/** "Every 20 m, heavier every 100 m": what the Layers row says is on the map. */
export function stepsText(steps: ContourSteps, unit: HeightUnit): string {
  const n = (v: number) => v.toLocaleString('en-CA')
  return `A line every ${n(steps.every)} ${unit}, a heavier one every ${n(steps.heavy)} ${unit}`
}
