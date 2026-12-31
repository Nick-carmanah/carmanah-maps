import { DEM_SIZE } from './png'

/**
 * From terrain tiles to the heights one map tile of contour lines is traced
 * over (docs/contour-lines.md).
 *
 * A tile of lines (512 px) covers the same square of ground as the 256 px
 * terrain tile of its zoom. It is read from the terrain the map itself
 * loaded for that place (client.ts), at whichever zoom the map loaded it: the
 * tile's own zoom (never deeper than 12, the deepest terrain there is), one
 * or two deeper (flat, below zoom 12, the map's terrain is that much finer
 * than its tiles of lines), or one or two shallower (3D). demZooms lists
 * them. At its own zoom a tile is one terrain tile, or a part of one; one
 * zoom deeper it is four, two deeper sixteen.
 *
 * The heights are sampled on a grid of 129 × 129 points from edge to edge
 * of the tile, one every 4 px of screen at the tile's own zoom. A sample stands
 * for the ground around it: where there are two or more terrain pixels to a
 * cell, it is the mean of the cell's worth of pixels centred on it; where
 * there are fewer, the mean of the four pixel middles around it, weighted by
 * nearness (bilinear). Positions are worked out on the whole world's pixels
 * at that zoom, so two tiles that share an edge and read terrain of the same
 * zoom work its points out from the same pixels with the same sums, and a
 * line leaves one exactly where it enters the next. Tiles that read
 * different zooms (neighbours at different distances in 3D) can disagree,
 * and a line can step there (docs/contour-lines.md). The pixels just past
 * the tile's edge come from the neighbouring terrain tiles (the margin).
 *
 * A pixel that can't be had (its terrain tile isn't there, it is past the top
 * or bottom of the world, or Terrarium marks it as no height) is left out of
 * every mean, never made up: near a missing neighbour a sample is the mean
 * of what is there, and where nothing is there it is NaN, and no line is
 * drawn through it (isolines.ts).
 */

/** Deepest terrain zoom (src/map/basemap.ts: the style's and the offline packs'). */
export const DEM_MAX_ZOOM = 12
/** Cells across a tile of lines: 128, so a sample every 4 px at the tile's own zoom. */
export const GRID_CELLS = 128

export interface TileId {
  z: number
  x: number
  y: number
}

export const tileKey = (t: TileId) => `${t.z}/${t.x}/${t.y}`

/** The terrain zooms a tile of lines can be read from: its own, one and two deeper, one and two shallower. */
export function demZooms(tile: TileId): number[] {
  const own = Math.min(tile.z, DEM_MAX_ZOOM)
  const out = [own]
  for (const d of [tile.z + 1, tile.z + 2]) if (d <= DEM_MAX_ZOOM) out.push(d)
  for (const d of [own - 1, own - 2]) if (d >= 0) out.push(d)
  return out
}

/** Where a tile of lines lies in the terrain pixels of zoom `zoom`, and how far apart its samples are. */
interface Footprint {
  /** The tile's first pixel column and row, on the whole world's pixels at that zoom. */
  x0: number
  y0: number
  /** Its width in those pixels. */
  span: number
  /** Pixels from one sample to the next. */
  every: number
  /** Pixels needed past each edge. */
  margin: number
}

function footprint(tile: TileId, zoom: number): Footprint {
  const span = DEM_SIZE * 2 ** (zoom - tile.z)
  const every = span / GRID_CELLS
  return { x0: tile.x * span, y0: tile.y * span, span, every, margin: every >= 2 ? every / 2 : 1 }
}

/** The terrain tiles a tile of lines is read from at one zoom. */
export interface DemPlan {
  zoom: number
  /** The tiles under the tile of lines itself. */
  cover: TileId[]
  /** Its neighbours, for the pixels just past its edge. */
  margin: TileId[]
}

/**
 * The terrain tiles a tile of lines reads at `zoom`: those under it, then
 * the neighbours its edge samples reach into. East and west wrap round the
 * world; there is nothing north of the top row or south of the bottom one.
 */
export function demPlan(tile: TileId, zoom: number): DemPlan {
  const { x0, y0, span, margin } = footprint(tile, zoom)
  const n = 2 ** zoom
  const first = (p: number) => Math.floor(p / DEM_SIZE)
  const last = (p: number) => Math.ceil(p / DEM_SIZE) - 1
  const cover: TileId[] = []
  const around: TileId[] = []
  const coverX = [first(x0), last(x0 + span)]
  const coverY = [first(y0), last(y0 + span)]
  for (let ty = first(y0 - margin); ty <= last(y0 + span + margin); ty++) {
    if (ty < 0 || ty >= n) continue
    for (let tx = first(x0 - margin); tx <= last(x0 + span + margin); tx++) {
      const t = { z: zoom, x: ((tx % n) + n) % n, y: ty }
      const under = tx >= coverX[0] && tx <= coverX[1] && ty >= coverY[0] && ty <= coverY[1]
      ;(under ? cover : around).push(t)
    }
  }
  return { zoom, cover, margin: around }
}

/** A terrain tile's heights (metres, 256 × 256, NaN where it has none), or nothing where it can't be had. */
export type DemLookup = (tile: TileId) => Float32Array | null | undefined

export interface SampledGrid {
  /** (GRID_CELLS + 1)² heights, row by row from the north-west corner; NaN where there is no terrain. */
  grid: Float32Array
  /** Some of the tile's own terrain is missing: part of it has no heights. */
  part: boolean
  /** A neighbour is missing: samples on that edge are the mean of this side's pixels alone. */
  edge: boolean
}

/**
 * The heights a tile of lines is traced over, read from terrain at `zoom`,
 * each multiplied by `scale` (1 for metres, feet per metre for feet). Null
 * when none of the tile's own terrain is there: no heights, no lines.
 */
export function sampleGrid(tile: TileId, zoom: number, dems: DemLookup, scale = 1): SampledGrid | null {
  const plan = demPlan(tile, zoom)
  const { x0, y0, span, every, margin } = footprint(tile, zoom)
  const n = 2 ** zoom
  const held = new Map<string, Float32Array | null>()
  let part = false
  let edge = false
  for (const t of plan.cover) {
    const data = dems(t) ?? null
    held.set(tileKey(t), data)
    if (!data) part = true
  }
  if (plan.cover.every((t) => !held.get(tileKey(t)))) return null
  for (const t of plan.margin) {
    const data = dems(t) ?? null
    held.set(tileKey(t), data)
    if (!data) edge = true
  }

  // The pixels in reach, copied once into one window: the tile's own and `margin` more all round.
  const px0 = Math.floor(x0 - margin)
  const py0 = Math.floor(y0 - margin)
  const w = Math.ceil(x0 + span + margin) - px0 + 1
  const h = Math.ceil(y0 + span + margin) - py0 + 1
  const pixels = new Float32Array(w * h).fill(NaN)
  for (let j = 0; j < h; j++) {
    const gy = py0 + j
    if (gy < 0 || gy >= n * DEM_SIZE) continue
    const ty = Math.floor(gy / DEM_SIZE)
    const ry = gy - ty * DEM_SIZE
    for (let i = 0; i < w; ) {
      const gx = px0 + i
      const tx = Math.floor(gx / DEM_SIZE)
      const run = Math.min(w - i, (tx + 1) * DEM_SIZE - gx)
      const data = held.get(`${zoom}/${((tx % n) + n) % n}/${ty}`)
      if (data) {
        const from = ry * DEM_SIZE + (gx - tx * DEM_SIZE)
        pixels.set(data.subarray(from, from + run), j * w + i)
      }
      i += run
    }
  }

  const side = GRID_CELLS + 1
  const grid = new Float32Array(side * side)
  if (every >= 2) {
    // The mean of the `every` × `every` pixels centred on each sample: those whose middles are within half a cell.
    const half = every / 2
    for (let j = 0; j < side; j++) {
      const top = y0 + j * every - half - py0
      for (let i = 0; i < side; i++) {
        const left = x0 + i * every - half - px0
        let sum = 0
        let count = 0
        for (let b = 0; b < every; b++) {
          const row = (top + b) * w + left
          for (let a = 0; a < every; a++) {
            const v = pixels[row + a]
            if (v === v) {
              sum += v
              count++
            }
          }
        }
        grid[j * side + i] = count ? (sum / count) * scale : NaN
      }
    }
  } else {
    // Between the four pixel middles around each sample (a pixel's middle is half a pixel in), weighted by nearness.
    for (let j = 0; j < side; j++) {
      const v = y0 + j * every - 0.5 - py0
      const j0 = Math.floor(v)
      const fy = v - j0
      for (let i = 0; i < side; i++) {
        const u = x0 + i * every - 0.5 - px0
        const i0 = Math.floor(u)
        const fx = u - i0
        const at = j0 * w + i0
        let sum = 0
        let weight = 0
        const add = (value: number, wt: number) => {
          if (wt > 0 && value === value) {
            sum += value * wt
            weight += wt
          }
        }
        add(pixels[at], (1 - fx) * (1 - fy))
        add(pixels[at + 1], fx * (1 - fy))
        add(pixels[at + w], (1 - fx) * fy)
        add(pixels[at + w + 1], fx * fy)
        grid[j * side + i] = weight ? (sum / weight) * scale : NaN
      }
    }
  }
  return { grid, part, edge }
}
