import { GRID_CELLS, sampleGrid, type DemLookup, type TileId } from './grid'
import { isolines } from './isolines'
import { ELE, encodeLineTile, EXTENT, HEAVY, type LineFeature } from './mvt'
import { CONTOUR_TILE_MAX, METRES_PER, type ContourSteps, type HeightUnit } from './steps'

/**
 * One map tile of contour lines, from terrain heights to the bytes MapLibre
 * draws: sample the heights (grid.ts), trace the lines (isolines.ts), thin
 * them, and write the tile (mvt.ts). No page, no network: it runs in the
 * worker (contour-worker.ts), or on the page where a worker can't start.
 */

export interface ContourTile {
  /**
   * The tile's bytes: empty where no line crosses (flat ground). Null when
   * none of the tile's own terrain can be had: no heights, no lines.
   */
  data: Uint8Array | null
  /** Some of the tile's own terrain was missing: no lines on that part. */
  part: boolean
  /** A neighbouring terrain tile was missing: this tile's edge points were worked out from its own pixels. */
  edge: boolean
  /** How many lines, and how many points they have in all, as written. */
  lines: number
  points: number
}

/**
 * How far a point may sit from the line that replaces it, in tile units
 * (8 to a pixel at the tile's own zoom): half a pixel, and an eighth for the
 * deepest tiles, which the map stretches up to zoom 22.
 */
export const thinTolerance = (z: number) => (z >= CONTOUR_TILE_MAX ? 1 : 4)

/**
 * Fewer points along a line, none moved (Douglas and Peucker's way): a point
 * stays if leaving it out would shift the line by more than `tolerance`. The
 * ends always stay, so lines still meet at a tile's edge.
 */
export function thinLine(points: number[], tolerance: number): number[] {
  const n = points.length / 2
  if (n <= 2) return points
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const limit = tolerance * tolerance
  const spans: number[] = [0, n - 1]
  while (spans.length) {
    const b = spans.pop()!
    const a = spans.pop()!
    if (b - a < 2) continue
    const ax = points[2 * a]
    const ay = points[2 * a + 1]
    const dx = points[2 * b] - ax
    const dy = points[2 * b + 1] - ay
    const length2 = dx * dx + dy * dy
    let worst = -1
    let far = -1
    for (let i = a + 1; i < b; i++) {
      const px = points[2 * i] - ax
      const py = points[2 * i + 1] - ay
      // Distance from the straight line a–b; from a itself when a and b are one point (a ring).
      let d2: number
      if (length2 === 0) d2 = px * px + py * py
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / length2))
        const ex = px - t * dx
        const ey = py - t * dy
        d2 = ex * ex + ey * ey
      }
      if (d2 > worst) {
        worst = d2
        far = i
      }
    }
    if (worst > limit) {
      keep[far] = 1
      spans.push(a, far, far, b)
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[2 * i], points[2 * i + 1])
  return out
}

/**
 * The lines of one tile at `steps`, in the unit asked for, from terrain at
 * `zoom` (grid.ts). `dems` gives each terrain tile's heights in metres.
 */
export function buildContourTile(tile: TileId, zoom: number, steps: ContourSteps, unit: HeightUnit, dems: DemLookup): ContourTile {
  const sampled = sampleGrid(tile, zoom, dems, 1 / METRES_PER[unit])
  if (!sampled) return { data: null, part: true, edge: false, lines: 0, points: 0 }
  const traced = isolines(sampled.grid, GRID_CELLS + 1, steps.every)

  const scale = EXTENT / GRID_CELLS
  const tolerance = thinTolerance(tile.z)
  // One feature per height, lowest first, with every line at that height.
  const byLevel = new Map<number, LineFeature>()
  let lines = 0
  let points = 0
  for (const line of traced) {
    const units = new Array<number>(line.points.length)
    for (let i = 0; i < units.length; i++) units[i] = Math.round(line.points[i] * scale)
    const thinned = thinLine(units, tolerance)
    // A ring too small to be more than its starting point on screen is no line.
    if (thinned.length < 4 || (thinned.length === 4 && thinned[0] === thinned[2] && thinned[1] === thinned[3])) continue
    let feature = byLevel.get(line.level)
    if (!feature) {
      feature = { properties: { [ELE]: line.level, [HEAVY]: line.level % steps.heavy === 0 ? 1 : 0 }, lines: [] }
      byLevel.set(line.level, feature)
    }
    feature.lines.push(thinned)
    lines++
    points += thinned.length / 2
  }
  return { data: encodeLineTile([...byLevel.values()]), part: sampled.part, edge: sampled.edge, lines, points }
}
