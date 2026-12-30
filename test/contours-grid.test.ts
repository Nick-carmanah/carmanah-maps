/**
 * From terrain tiles to the heights a tile of contour lines is traced over
 * (src/lib/contours/grid.ts): which terrain tiles it reads, that the heights
 * between pixels are the right ones, and that two tiles sharing an edge work
 * out exactly the same heights along it, across terrain tiles and across the
 * antimeridian. All ground here is made up.
 */
import { describe, expect, it } from 'vitest'
import { DEM_MAX_ZOOM, GRID_CELLS, demTilesFor, demWindow, sampleGrid, tileKey, type TileId } from '../src/lib/contours/grid'
import { madeUpTerrain as terrain, noise } from './fixtures/terrain-png'

const SIDE = GRID_CELLS + 1

/** Rough ground: a different height at every pixel of every tile, the same every run. */
const rough = () => terrain((t, px, py) => 200 + 1500 * noise(t.z, t.x, t.y, px, py))

const column = (grid: Float32Array, i: number) => Array.from({ length: SIDE }, (_, j) => grid[j * SIDE + i])
const row = (grid: Float32Array, j: number) => Array.from(grid.subarray(j * SIDE, (j + 1) * SIDE))

describe('demWindow', () => {
  it('reads a tile of lines from the terrain tile one zoom out, a quarter of it', () => {
    expect(demWindow({ z: 11, x: 323, y: 700 })).toEqual({ dem: { z: 10, x: 161, y: 350 }, ox: 128, oy: 0, size: 128 })
    expect(demWindow({ z: 13, x: 1292, y: 2801 })).toEqual({ dem: { z: 12, x: 646, y: 1400 }, ox: 0, oy: 128, size: 128 })
    expect(demWindow({ z: 10, x: 0, y: 0 })).toEqual({ dem: { z: 9, x: 0, y: 0 }, ox: 0, oy: 0, size: 128 })
  })

  it('never reads terrain deeper than zoom 12: a smaller part of the same tile instead', () => {
    expect(DEM_MAX_ZOOM).toBe(12)
    expect(demWindow({ z: 14, x: 2587, y: 5602 })).toEqual({ dem: { z: 12, x: 646, y: 1400 }, ox: 192, oy: 128, size: 64 })
    expect(demWindow({ z: 15, x: 5175, y: 11207 })).toEqual({ dem: { z: 12, x: 646, y: 1400 }, ox: 224, oy: 224, size: 32 })
  })
})

describe('demTilesFor', () => {
  const keys = (tile: TileId) => demTilesFor(tile).neighbours.map((n) => `${n.dx},${n.dy}:${tileKey(n.tile)}`)

  it('asks for no neighbour in the middle of a terrain tile, one on an edge, three in a corner', () => {
    // Zoom 14: sixteen tiles of lines to a terrain tile.
    expect(demTilesFor({ z: 14, x: 4 * 646 + 1, y: 4 * 1400 + 2 })).toEqual({ own: { z: 12, x: 646, y: 1400 }, neighbours: [] })
    expect(keys({ z: 14, x: 4 * 646, y: 4 * 1400 + 2 })).toEqual(['-1,0:12/645/1400'])
    expect(keys({ z: 14, x: 4 * 646 + 2, y: 4 * 1400 + 3 })).toEqual(['0,1:12/646/1401'])
    expect(keys({ z: 14, x: 4 * 646 + 3, y: 4 * 1400 }).sort()).toEqual(['0,-1:12/646/1399', '1,-1:12/647/1399', '1,0:12/647/1400'])
    // Zoom 13 and out: four to a terrain tile, so every one is in a corner.
    expect(keys({ z: 13, x: 1292, y: 2800 }).sort()).toEqual(['-1,-1:12/645/1399', '-1,0:12/645/1400', '0,-1:12/646/1399'])
  })

  it('wraps east and west round the world, and has nothing past the top or the bottom', () => {
    // The westmost tile's western neighbour is the eastmost terrain tile.
    expect(keys({ z: 13, x: 0, y: 2801 }).sort()).toEqual(['-1,0:12/4095/1400', '-1,1:12/4095/1401', '0,1:12/0/1401'])
    expect(keys({ z: 13, x: 8191, y: 2801 }).sort()).toEqual(['0,1:12/4095/1401', '1,0:12/0/1400', '1,1:12/0/1401'])
    // The top row of the world: no terrain north of it.
    expect(keys({ z: 13, x: 1292, y: 0 })).toEqual(['-1,0:12/645/0'])
    expect(keys({ z: 13, x: 1293, y: 8191 })).toEqual(['1,0:12/647/4095'])
  })
})

describe('sampleGrid', () => {
  it('gives the true height at every point of an even slope, pixel middles or not', () => {
    // A plane over the whole world, in terrain pixels: a pixel holds the height at its middle.
    const a = 0.75
    const b = -0.5
    const plane = terrain((t, px, py) => 100 + a * (t.x * 256 + px + 0.5) + b * (t.y * 256 + py + 0.5))
    for (const tile of [
      { z: 13, x: 4, y: 6 },
      { z: 13, x: 5, y: 7 },
      { z: 14, x: 9, y: 13 },
      { z: 15, x: 23, y: 16 },
      { z: 11, x: 3, y: 2 },
    ]) {
      const { dem, ox, oy, size } = demWindow(tile)
      const { grid, clamped } = sampleGrid(tile, plane)!
      expect(clamped).toBe(false)
      expect(grid).toHaveLength(SIDE * SIDE)
      let worst = 0
      for (let j = 0; j < SIDE; j++) {
        for (let i = 0; i < SIDE; i++) {
          const want = 100 + a * (dem.x * 256 + ox + (i * size) / GRID_CELLS) + b * (dem.y * 256 + oy + (j * size) / GRID_CELLS)
          worst = Math.max(worst, Math.abs(grid[j * SIDE + i] - want))
        }
      }
      expect(worst, tileKey(tile)).toBeLessThan(0.001)
    }
  })

  it('works out the same heights along an edge from both tiles that share it', () => {
    const dems = rough()
    const grid = (tile: TileId) => sampleGrid(tile, dems)!.grid
    // Side by side inside one terrain tile, and across two; one above the other likewise; at each zoom's own sampling.
    for (const [west, east] of [
      [{ z: 13, x: 1292, y: 2800 }, { z: 13, x: 1293, y: 2800 }], // one terrain tile
      [{ z: 13, x: 1293, y: 2800 }, { z: 13, x: 1294, y: 2800 }], // two
      [{ z: 14, x: 2586, y: 5601 }, { z: 14, x: 2587, y: 5601 }],
      [{ z: 14, x: 2587, y: 5600 }, { z: 14, x: 2588, y: 5600 }], // two
      [{ z: 15, x: 5175, y: 11200 }, { z: 15, x: 5176, y: 11200 }], // two
      [{ z: 11, x: 322, y: 700 }, { z: 11, x: 323, y: 700 }],
      [{ z: 10, x: 161, y: 350 }, { z: 10, x: 162, y: 350 }], // two
    ] as [TileId, TileId][]) {
      expect(column(grid(west), GRID_CELLS), `${tileKey(west)} | ${tileKey(east)}`).toEqual(column(grid(east), 0))
    }
    for (const [north, south] of [
      [{ z: 13, x: 1292, y: 2800 }, { z: 13, x: 1292, y: 2801 }],
      [{ z: 13, x: 1292, y: 2801 }, { z: 13, x: 1292, y: 2802 }], // two
      [{ z: 14, x: 2586, y: 5603 }, { z: 14, x: 2586, y: 5604 }], // two
      [{ z: 15, x: 5170, y: 11203 }, { z: 15, x: 5170, y: 11204 }],
    ] as [TileId, TileId][]) {
      expect(row(grid(north), GRID_CELLS), `${tileKey(north)} / ${tileKey(south)}`).toEqual(row(grid(south), 0))
    }
    // Four tiles meeting at a corner where four terrain tiles meet: one height for it, from all four.
    const corner = [
      grid({ z: 13, x: 1293, y: 2801 })[SIDE * SIDE - 1],
      grid({ z: 13, x: 1294, y: 2801 })[SIDE * (SIDE - 1)],
      grid({ z: 13, x: 1293, y: 2802 })[SIDE - 1],
      grid({ z: 13, x: 1294, y: 2802 })[0],
    ]
    expect(new Set(corner).size).toBe(1)
  })

  it('joins across the antimeridian: the eastmost tile’s east edge is the westmost tile’s west edge', () => {
    const dems = rough()
    const east = sampleGrid({ z: 13, x: 8191, y: 2801 }, dems)!
    const west = sampleGrid({ z: 13, x: 0, y: 2801 }, dems)!
    expect(east.clamped).toBe(false)
    expect(west.clamped).toBe(false)
    expect(column(east.grid, GRID_CELLS)).toEqual(column(west.grid, 0))
    // And it read the far side of the world to do it.
    expect(dems.asked).toContain('12/0/1400')
    expect(dems.asked).toContain('12/4095/1400')
  })

  it('reads only its own terrain tile when no edge of it is near', () => {
    const dems = rough()
    sampleGrid({ z: 14, x: 4 * 646 + 1, y: 4 * 1400 + 2 }, dems)
    expect(new Set(dems.asked)).toEqual(new Set(['12/646/1400']))
  })

  it('has no heights at all without the tile’s own terrain', () => {
    expect(sampleGrid({ z: 13, x: 1292, y: 2800 }, terrain(() => 500, ['12/646/1400']))).toBeNull()
    expect(sampleGrid({ z: 13, x: 1292, y: 2800 }, () => undefined)).toBeNull()
  })

  it('stands in its own edge pixels for a missing neighbour, and says so', () => {
    const dems = terrain((t, px, py) => 200 + 1500 * noise(t.x, t.y, px, py), ['12/645/1400'])
    const tile = { z: 13, x: 1292, y: 2801 } // the south-west quarter of 12/646/1400: its west neighbour is missing
    const { grid, clamped } = sampleGrid(tile, dems)!
    expect(clamped).toBe(true)
    // Along the west edge the height is the tile's own first pixel's, not half a missing one's.
    const own = dems({ z: 12, x: 646, y: 1400 })!
    // Point j sits between pixel rows 128 + j − 1 and 128 + j of the terrain tile (j from 1 to 127).
    for (const j of [1, 40, 127]) expect(grid[j * SIDE]).toBeCloseTo((own[(128 + j - 1) * 256] + own[(128 + j) * 256]) / 2, 3)
    // With every neighbour there, nothing is stood in for.
    expect(sampleGrid(tile, rough())!.clamped).toBe(false)
  })

  it('stands in for what is past the top of the world without calling it missing', () => {
    const { clamped } = sampleGrid({ z: 13, x: 1292, y: 0 }, rough())!
    expect(clamped).toBe(false)
  })

  it('gives feet when asked: the same ground, each height divided by 0.3048', () => {
    const dems = rough()
    const tile = { z: 13, x: 1292, y: 2800 }
    const metres = sampleGrid(tile, dems)!.grid
    const feet = sampleGrid(tile, dems, 1 / 0.3048)!.grid
    for (const p of [0, 500, 8000, SIDE * SIDE - 1]) expect(feet[p]).toBeCloseTo(metres[p] / 0.3048, 2)
  })
})
