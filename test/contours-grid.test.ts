/**
 * From terrain tiles to the heights a tile of contour lines is traced over
 * (src/lib/contours/grid.ts): which terrain tiles it reads at each zoom the
 * map may have loaded, that the heights come out right, that two tiles
 * sharing an edge work out exactly the same heights along it (across terrain
 * tiles and across the antimeridian), and that missing terrain is left out,
 * never made up. All ground here is made up.
 */
import { describe, expect, it } from 'vitest'
import { DEM_MAX_ZOOM, GRID_CELLS, demPlan, demZooms, sampleGrid, tileKey, type TileId } from '../src/lib/contours/grid'
import { DEM_SIZE } from '../src/lib/contours/png'
import { madeUpTerrain as terrain, noise } from './fixtures/terrain-png'

const SIDE = GRID_CELLS + 1

/** Rough ground: a different height at every pixel of every tile, the same every run. */
const rough = () => terrain((t, px, py) => 200 + 1500 * noise(t.z, t.x, t.y, px, py))

const column = (grid: Float32Array, i: number) => Array.from({ length: SIDE }, (_, j) => grid[j * SIDE + i])
const row = (grid: Float32Array, j: number) => Array.from(grid.subarray(j * SIDE, (j + 1) * SIDE))
const keys = (tiles: TileId[]) => tiles.map(tileKey).sort()

/** A tile of lines near Whistler at each zoom, and its neighbours. */
const at = (z: number): TileId => ({ z, x: Math.floor(323.4 * 2 ** (z - 10)), y: Math.floor(700.6 * 2 ** (z - 10)) })

describe('demZooms', () => {
  it('are the tile’s own zoom (12 at most), one and two deeper while there is terrain that deep, and one and two shallower', () => {
    expect(DEM_MAX_ZOOM).toBe(12)
    expect(demZooms({ z: 10, x: 0, y: 0 })).toEqual([10, 11, 12, 9, 8])
    expect(demZooms({ z: 11, x: 0, y: 0 })).toEqual([11, 12, 10, 9])
    expect(demZooms({ z: 12, x: 0, y: 0 })).toEqual([12, 11, 10])
    expect(demZooms({ z: 15, x: 0, y: 0 })).toEqual([12, 11, 10])
  })
})

describe('demPlan', () => {
  it('at its own zoom: the one terrain tile under it, and the eight round it for its edges', () => {
    const t = { z: 11, x: 646, y: 1401 }
    const plan = demPlan(t, 11)
    expect(keys(plan.cover)).toEqual(['11/646/1401'])
    expect(plan.margin).toHaveLength(8)
    expect(keys(plan.margin)).toContain('11/645/1400')
    expect(keys(plan.margin)).toContain('11/647/1402')
  })

  it('one zoom deeper: the four under it and twelve round them; two deeper: sixteen and twenty', () => {
    const t = { z: 10, x: 323, y: 700 }
    const one = demPlan(t, 11)
    expect(keys(one.cover)).toEqual(['11/646/1400', '11/646/1401', '11/647/1400', '11/647/1401'])
    expect(one.margin).toHaveLength(12)
    const two = demPlan(t, 12)
    expect(two.cover).toHaveLength(16)
    expect(two.margin).toHaveLength(20)
    expect(two.cover.every((c) => c.x >= 1292 && c.x < 1296 && c.y >= 2800 && c.y < 2804)).toBe(true)
  })

  it('shallower than the tile: a part of one terrain tile, with neighbours only where its edge meets that tile’s', () => {
    // Zoom 14 from zoom 12: sixteen tiles of lines to a terrain tile.
    expect(demPlan({ z: 14, x: 4 * 646 + 1, y: 4 * 1400 + 2 }, 12)).toEqual({ zoom: 12, cover: [{ z: 12, x: 646, y: 1400 }], margin: [] })
    expect(keys(demPlan({ z: 14, x: 4 * 646, y: 4 * 1400 + 2 }, 12).margin)).toEqual(['12/645/1400'])
    expect(keys(demPlan({ z: 14, x: 4 * 646 + 3, y: 4 * 1400 }, 12).margin)).toEqual(['12/646/1399', '12/647/1399', '12/647/1400'])
  })

  it('wraps east and west round the world, and has nothing past the top or the bottom', () => {
    const west = demPlan({ z: 12, x: 0, y: 1400 }, 12)
    expect(keys(west.margin)).toContain('12/4095/1400')
    const east = demPlan({ z: 12, x: 4095, y: 1400 }, 12)
    expect(keys(east.margin)).toContain('12/0/1400')
    // The top row of the world: no terrain north of it.
    expect(demPlan({ z: 12, x: 646, y: 0 }, 12).margin.every((t) => t.y >= 0)).toBe(true)
    expect(demPlan({ z: 12, x: 646, y: 0 }, 12).margin).toHaveLength(5)
    expect(demPlan({ z: 12, x: 646, y: 4095 }, 12).margin).toHaveLength(5)
  })
})

describe('sampleGrid', () => {
  // A plane over the whole world, in terrain pixels at each zoom: a pixel holds the height at its middle.
  const plane = (z: number) => terrain((t, px, py) => {
    const scale = 2 ** (z - t.z) // the same ground at every zoom
    return 1000 + 0.3 * ((t.x * DEM_SIZE + px + 0.5) * scale) - 0.2 * ((t.y * DEM_SIZE + py + 0.5) * scale)
  })

  it('gives the true height at every point of an even slope, read from any zoom of terrain', () => {
    for (const z of [10, 11, 12, 13, 15]) {
      const tile = at(z)
      for (const zoom of demZooms(tile)) {
        const sampled = sampleGrid(tile, zoom, plane(15))!
        expect(sampled.part || sampled.edge, `${z} from ${zoom}`).toBe(false)
        // Where each sample is, in zoom 15 terrain pixels.
        const span = DEM_SIZE * 2 ** (15 - z)
        let worst = 0
        for (let j = 0; j < SIDE; j += 8) {
          for (let i = 0; i < SIDE; i += 8) {
            const gx = tile.x * span + (i * span) / GRID_CELLS
            const gy = tile.y * span + (j * span) / GRID_CELLS
            worst = Math.max(worst, Math.abs(sampled.grid[j * SIDE + i] - (1000 + 0.3 * gx - 0.2 * gy)))
          }
        }
        expect(worst, `tile ${z} from terrain ${zoom}`).toBeLessThan(0.05)
      }
    }
  })

  it('works out the same heights along an edge from both tiles that share it, from every zoom of terrain', () => {
    const ground = rough()
    for (const z of [10, 11, 12, 14]) {
      const t = at(z)
      for (const zoom of demZooms(t)) {
        const here = sampleGrid(t, zoom, ground)!.grid
        const east = sampleGrid({ ...t, x: t.x + 1 }, zoom, ground)!.grid
        const south = sampleGrid({ ...t, y: t.y + 1 }, zoom, ground)!.grid
        expect(column(here, GRID_CELLS), `east edge, ${z} from ${zoom}`).toEqual(column(east, 0))
        expect(row(here, GRID_CELLS), `south edge, ${z} from ${zoom}`).toEqual(row(south, 0))
      }
    }
  })

  it('joins across the antimeridian: the eastmost tile’s east edge is the westmost tile’s west edge', () => {
    const ground = rough()
    for (const [z, zoom] of [[11, 11], [11, 12], [10, 12], [13, 12]]) {
      const n = 2 ** z
      const eastmost = sampleGrid({ z, x: n - 1, y: 3 }, zoom, ground)!.grid
      const westmost = sampleGrid({ z, x: 0, y: 3 }, zoom, ground)!.grid
      expect(column(eastmost, GRID_CELLS), `${z} from ${zoom}`).toEqual(column(westmost, 0))
    }
  })

  it('has no heights at all without any of the tile’s own terrain', () => {
    const t = { z: 11, x: 646, y: 1401 }
    expect(sampleGrid(t, 11, terrain(() => 500, ['11/646/1401']))).toBeNull()
    expect(sampleGrid(t, 12, terrain(() => 500, ['12/1292/2802', '12/1293/2802', '12/1292/2803', '12/1293/2803']))).toBeNull()
  })

  it('leaves out a quarter it has no terrain for: NaN there and only there, and says so', () => {
    const t = { z: 11, x: 646, y: 1401 }
    const sampled = sampleGrid(t, 12, terrain(() => 500, ['12/1293/2803']))!
    expect(sampled.part).toBe(true)
    const half = GRID_CELLS / 2
    // The missing south-east quarter: NaN well inside it, real heights everywhere else.
    expect(sampled.grid[(half + 10) * SIDE + half + 10]).toBeNaN()
    expect(sampled.grid[(GRID_CELLS - 2) * SIDE + GRID_CELLS - 2]).toBeNaN()
    // Its very corner reaches into the neighbours past the tile, which are there.
    expect(sampled.grid[SIDE * SIDE - 1]).toBe(500)
    expect(sampled.grid[0]).toBe(500)
    expect(sampled.grid[10 * SIDE + GRID_CELLS - 1]).toBe(500)
    expect(sampled.grid[(GRID_CELLS - 1) * SIDE + 10]).toBe(500)
  })

  it('stands in the mean of its own side’s pixels for a missing neighbour, and says so', () => {
    const t = { z: 12, x: 646, y: 1400 }
    const ground = rough()
    const whole = sampleGrid(t, 12, ground)!
    const without = sampleGrid(t, 12, terrain((tile, px, py) => 200 + 1500 * noise(tile.z, tile.x, tile.y, px, py), ['12/647/1400']))!
    expect(whole.edge).toBe(false)
    expect(without.edge).toBe(true)
    expect(without.part).toBe(false)
    // The east edge (away from the corners): the mean of the two pixels on this side of it.
    const own = ground({ z: 12, x: 646, y: 1400 })!
    for (const j of [10, 64, 120]) {
      const py = j * 2 // two pixels to a cell at a tile's own zoom
      const expected = (own[(py - 1) * DEM_SIZE + 255] + own[py * DEM_SIZE + 255]) / 2
      expect(without.grid[j * SIDE + GRID_CELLS]).toBeCloseTo(expected, 3)
    }
    // Inside, nothing changes.
    expect(without.grid[64 * SIDE + 64]).toBe(whole.grid[64 * SIDE + 64])
  })

  it('stands in for what is past the top of the world without calling it missing', () => {
    const sampled = sampleGrid({ z: 12, x: 646, y: 0 }, 12, rough())!
    expect(sampled.edge).toBe(false)
    expect(row(sampled.grid, 0).every((h) => h === h)).toBe(true)
  })

  it('leaves Terrarium’s "no height here" pixels out of every mean', () => {
    const t = { z: 12, x: 646, y: 1400 }
    // One pixel with no height, in ground 400 m high: the samples around it are still 400.
    const sampled = sampleGrid(t, 12, terrain((_, px, py) => (px === 100 && py === 100 ? NaN : 400)))!
    expect(sampled.grid[50 * SIDE + 50]).toBe(400)
    expect(Array.from(sampled.grid).every((h) => h === 400)).toBe(true)
    // Ground with no heights at all is NaN, not 0.
    expect(Array.from(sampleGrid(t, 12, terrain(() => NaN))!.grid).every((h) => h !== h)).toBe(true)
  })

  it('gives feet when asked: the same ground, each height divided by 0.3048', () => {
    const t = at(12)
    const ground = rough()
    const metres = sampleGrid(t, 12, ground)!.grid
    const feet = sampleGrid(t, 12, ground, 1 / 0.3048)!.grid
    for (const p of [0, 500, 8000, SIDE * SIDE - 1]) expect(feet[p]).toBeCloseTo(metres[p] / 0.3048, 2)
  })

  it('reads only the terrain tiles of its plan', () => {
    const ground = rough()
    const t = at(11)
    sampleGrid(t, 12, ground)
    const plan = demPlan(t, 12)
    expect(new Set(ground.asked)).toEqual(new Set([...plan.cover, ...plan.margin].map(tileKey)))
  })
})
