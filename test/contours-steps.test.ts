/**
 * Which contour lines are drawn at each zoom, in metres and in feet
 * (src/lib/contours/steps.ts): round numbers in the unit chosen, a heavier
 * labelled line among them, and lines that never crowd into a solid mass.
 */
import { describe, expect, it } from 'vitest'
import { CONTOUR_MIN_ZOOM, CONTOUR_TILE_MAX, CONTOUR_TILE_MIN, CONTOUR_TILE_SIZE, METRES_PER, contourStepTable, contourSteps, knownSteps, stepsText } from '../src/lib/contours/steps'
import { M_PER_FT } from '../src/lib/units'

describe('contour steps', () => {
  it('are these, from each zoom of the map in', () => {
    expect(contourStepTable('m')).toEqual([
      { fromZoom: 10, steps: { every: 500, heavy: 1000 } },
      { fromZoom: 11, steps: { every: 200, heavy: 400 } },
      { fromZoom: 12, steps: { every: 100, heavy: 500 } },
      { fromZoom: 13, steps: { every: 50, heavy: 250 } },
      { fromZoom: 14, steps: { every: 20, heavy: 100 } },
    ])
    expect(contourStepTable('ft')).toEqual([
      { fromZoom: 10, steps: { every: 1000, heavy: 2000 } },
      { fromZoom: 11, steps: { every: 500, heavy: 1000 } },
      { fromZoom: 12, steps: { every: 500, heavy: 2500 } },
      { fromZoom: 13, steps: { every: 200, heavy: 1000 } },
      { fromZoom: 14, steps: { every: 100, heavy: 500 } },
    ])
  })

  it('follow the zoom: none zoomed out past 10, the finest from 14 in', () => {
    for (const unit of ['m', 'ft'] as const) {
      expect(contourSteps(0, unit)).toBeNull()
      expect(contourSteps(9.99, unit)).toBeNull()
      expect(contourSteps(NaN, unit)).toBeNull()
      expect(contourSteps(CONTOUR_MIN_ZOOM, unit)).not.toBeNull()
    }
    expect(contourSteps(10, 'm')).toEqual({ every: 500, heavy: 1000 })
    expect(contourSteps(10.99, 'm')).toEqual({ every: 500, heavy: 1000 })
    expect(contourSteps(11, 'm')).toEqual({ every: 200, heavy: 400 })
    expect(contourSteps(13.7, 'm')).toEqual({ every: 50, heavy: 250 })
    expect(contourSteps(14, 'm')).toEqual({ every: 20, heavy: 100 })
    expect(contourSteps(22, 'm')).toEqual({ every: 20, heavy: 100 })
    expect(contourSteps(12.5, 'ft')).toEqual({ every: 500, heavy: 2500 })
    expect(contourSteps(19, 'ft')).toEqual({ every: 100, heavy: 500 })
  })

  it('are round numbers in the unit itself (1, 2 or 5 and noughts); heavier lines are lines, every fifth from zoom 12 and every second before', () => {
    for (const unit of ['m', 'ft'] as const) {
      let last = Infinity
      for (const { fromZoom, steps } of contourStepTable(unit)) {
        expect(String(steps.every)).toMatch(/^[125]0+$/)
        // A heavier line is one of the lines, never one between them.
        expect(steps.heavy % steps.every).toBe(0)
        expect(steps.heavy).toBeGreaterThan(steps.every)
        expect(steps.heavy).toBe(steps.every * (fromZoom >= 12 ? 5 : 2))
        // Finer (or the same) as the map zooms in, never coarser.
        expect(steps.every).toBeLessThanOrEqual(last)
        last = steps.every
      }
    }
  })

  it('heavier lines at zooms 10 and 11 come every 1000 m or every 2000 ft at most: an ordinary BC mountain view has a height on it', () => {
    for (const zoom of [10, 11]) {
      expect(contourSteps(zoom, 'm')!.heavy).toBeLessThanOrEqual(1000)
      expect(contourSteps(zoom, 'ft')!.heavy).toBeLessThanOrEqual(2000)
    }
  })

  it('a tile address may name only these', () => {
    for (const unit of ['m', 'ft'] as const) for (const { steps } of contourStepTable(unit)) expect(knownSteps(unit, steps.every, steps.heavy)).toBe(true)
    expect(knownSteps('m', 1, 5)).toBe(false)
    expect(knownSteps('m', 500, 2500)).toBe(false)
    expect(knownSteps('ft', 20, 100)).toBe(false)
  })

  it('tiles of lines are 512 px, zooms 10 to 15: at the map’s own zoom when flat', () => {
    expect(CONTOUR_TILE_SIZE).toBe(512)
    expect(CONTOUR_TILE_MIN).toBe(CONTOUR_MIN_ZOOM)
    expect(CONTOUR_TILE_MAX).toBe(15)
  })

  it('a foot is the units setting’s foot', () => {
    expect(METRES_PER.ft).toBe(M_PER_FT)
    expect(METRES_PER.m).toBe(1)
  })

  it('keep lines 6 px apart or more on a 45° slope in BC, at every zoom', () => {
    // Ground metres to a screen pixel at latitude 50 (MapLibre's zoom: the world is 512 px at zoom 0).
    const metresPerPx = (zoom: number) => (40075016.686 * Math.cos((50 * Math.PI) / 180)) / (512 * 2 ** zoom)
    for (const unit of ['m', 'ft'] as const) {
      for (let zoom = CONTOUR_MIN_ZOOM; zoom <= 22; zoom += 0.25) {
        const { every } = contourSteps(zoom, unit)!
        // On a 45° slope a line is as far from the next across the ground as it is above it.
        const apart = (every * METRES_PER[unit]) / metresPerPx(zoom)
        expect(apart, `${unit} at zoom ${zoom}`).toBeGreaterThanOrEqual(6)
      }
    }
  })

  it('are said in words for the Layers row', () => {
    expect(stepsText({ every: 20, heavy: 100 }, 'm')).toBe('A line every 20 m, a heavier one every 100 m')
    expect(stepsText({ every: 1000, heavy: 2000 }, 'ft')).toBe('A line every 1,000 ft, a heavier one every 2,000 ft')
  })
})
