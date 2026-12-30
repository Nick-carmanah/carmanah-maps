import { DEM_SIZE } from './png'

/**
 * From terrain tiles to the heights one map tile of contour lines is traced
 * over (docs/contour-lines.md).
 *
 * A tile of lines at zoom z is made from the terrain tile one zoom out that
 * covers it (z − 1, and never past zoom 12, the deepest terrain there is):
 * a quarter of that tile at most, so four tiles of lines share one terrain
 * tile. Its heights are sampled on a grid of 129 × 129 points that runs from
 * edge to edge of the tile of lines, one every 4 px of screen.
 *
 * A terrain pixel's height belongs to the middle of the pixel. A sample
 * between middles is the weighted mean of the four pixels around it
 * (bilinear), so the points on a tile's edge need the first row of pixels
 * beyond it: from the same terrain tile, or from its neighbour. Both tiles
 * that share an edge work its points out from the same pixels with the same
 * sums, so a line leaves one tile exactly where it enters the next.
 *
 * A neighbour that can't be had (the edge of a saved area with no signal)
 * is stood in for by the tile's own edge pixels, half a pixel away. The
 * tile's OWN terrain is never stood in for: without it there are no heights
 * and no lines.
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

/** Where a tile of lines sits in its terrain tile. */
export interface DemWindow {
  /** The terrain tile that covers it. */
  dem: TileId
  /** Its part of that tile: a square of `size` pixels from (`ox`, `oy`). */
  ox: number
  oy: number
  size: number
}

export function demWindow({ z, x, y }: TileId): DemWindow {
  const demZ = Math.max(0, Math.min(z - 1, DEM_MAX_ZOOM))
  const shift = z - demZ
  // Deeper than 2⁸ parts of a tile there is less than a pixel each: not asked for (CONTOUR_MAX_ZOOM).
  const size = DEM_SIZE / 2 ** shift
  const parts = 2 ** shift
  return { dem: { z: demZ, x: Math.floor(x / parts), y: Math.floor(y / parts) }, ox: (x % parts) * size, oy: (y % parts) * size, size }
}

/**
 * The terrain tiles a tile of lines reads: its own first, then the
 * neighbours whose first row or column of pixels its edge points need (none
 * for a tile in the middle of its terrain tile, three for one in a corner).
 * East and west wrap round the world; there is nothing north of the top row
 * or south of the bottom one.
 */
export function demTilesFor(tile: TileId): { own: TileId; neighbours: { dx: number; dy: number; tile: TileId }[] } {
  const { dem, ox, oy, size } = demWindow(tile)
  const n = 2 ** dem.z
  const dxs = [...(ox === 0 ? [-1] : []), ...(ox + size === DEM_SIZE ? [1] : [])]
  const dys = [...(oy === 0 ? [-1] : []), ...(oy + size === DEM_SIZE ? [1] : [])]
  const neighbours: { dx: number; dy: number; tile: TileId }[] = []
  for (const dy of [0, ...dys]) {
    for (const dx of [0, ...dxs]) {
      if (!dx && !dy) continue
      const y = dem.y + dy
      if (y < 0 || y >= n) continue
      neighbours.push({ dx, dy, tile: { z: dem.z, x: (dem.x + dx + n) % n, y } })
    }
  }
  return { own: dem, neighbours }
}

/** A terrain tile's heights (metres, 256 × 256), or nothing where it can't be had. */
export type DemLookup = (tile: TileId) => Float32Array | null | undefined

/**
 * The heights a tile of lines is traced over: (GRID_CELLS + 1)² samples, row
 * by row from the north-west corner, each multiplied by `scale` (1 for
 * metres, feet per metre for feet). Null without the tile's own terrain.
 * `clamped` says a neighbour was missing, so some edge points were worked out
 * from this tile's pixels alone.
 */
export function sampleGrid(tile: TileId, dems: DemLookup, scale = 1): { grid: Float32Array; clamped: boolean } | null {
  const { own, neighbours } = demTilesFor(tile)
  const centre = dems(own)
  if (!centre) return null
  const { ox, oy, size } = demWindow(tile)

  // The pixels in reach: the tile's part of its terrain tile and one more all round.
  const w = size + 2
  const pixels = new Float32Array(w * w)
  const around = new Map<string, Float32Array | null>()
  let clamped = false
  for (const nb of neighbours) {
    const data = dems(nb.tile) ?? null
    if (!data) clamped = true
    around.set(`${nb.dx},${nb.dy}`, data)
  }
  for (let j = 0; j < w; j++) {
    let py = oy + j - 1
    let dy = 0
    if (py < 0) dy = -1
    else if (py >= DEM_SIZE) dy = 1
    for (let i = 0; i < w; i++) {
      let px = ox + i - 1
      let dx = 0
      if (px < 0) dx = -1
      else if (px >= DEM_SIZE) dx = 1
      let from: Float32Array | null | undefined = centre
      let sx = px
      let sy = py
      if (dx || dy) {
        from = around.get(`${dx},${dy}`)
        sx = px - dx * DEM_SIZE
        sy = py - dy * DEM_SIZE
        if (!from) {
          // No neighbour there (not saved, or past the top or bottom of the world): this tile's nearest pixel.
          from = centre
          sx = Math.min(DEM_SIZE - 1, Math.max(0, px))
          sy = Math.min(DEM_SIZE - 1, Math.max(0, py))
        }
      }
      pixels[j * w + i] = from[sy * DEM_SIZE + sx]
    }
  }

  // Each sample from the four pixel middles around it. In `pixels`, pixel p's
  // middle is at p + 0.5 and the window starts one pixel before the tile's part.
  const side = GRID_CELLS + 1
  const grid = new Float32Array(side * side)
  const step = size / GRID_CELLS
  for (let j = 0; j < side; j++) {
    const v = j * step + 0.5
    const j0 = Math.min(w - 2, Math.floor(v))
    const fy = v - j0
    for (let i = 0; i < side; i++) {
      const u = i * step + 0.5
      const i0 = Math.min(w - 2, Math.floor(u))
      const fx = u - i0
      const at = j0 * w + i0
      const top = pixels[at] + (pixels[at + 1] - pixels[at]) * fx
      const bottom = pixels[at + w] + (pixels[at + w + 1] - pixels[at + w]) * fx
      grid[j * side + i] = (top + (bottom - top) * fy) * scale
    }
  }
  return { grid, clamped }
}
