/**
 * Contour lines through a grid of heights: marching squares.
 *
 * The grid is `side` × `side` heights, row by row. For each square of four
 * neighbouring heights and each level between its lowest and highest, the
 * line crosses two of the square's sides (four on a saddle), at the point
 * along each side where a straight slope between its two heights reaches the
 * level. The pieces are then joined side to side into whole lines: open ones
 * that run from one edge of the grid to another, and closed rings.
 *
 * A point counts as above a level when its height is the level or more, so
 * flat ground exactly at a level (a lake, the sea at 0) is all "above" and
 * gets no line through it. Only levels above zero are drawn: the terrain
 * tiles carry the sea floor's depths, which are no part of a fire map.
 *
 * The work is bounded: a square only looks at the levels that cross it, and
 * no more than `maxLevels` levels are drawn for one grid (the step given by
 * src/lib/contours/steps.ts keeps real ground far below that).
 *
 * Where a level passes exactly through a grid point, every side that meets
 * there is crossed at that point: a line keeps it once, and a single point
 * exactly at a level (the very top of a hill) is no line at all.
 *
 * A height that is NaN is ground with no terrain (grid.ts): no square that
 * touches it is drawn, so a line stops at the edge of what is known rather
 * than running on through made-up ground.
 *
 * Positions come out in grid units: x and y from 0 to side − 1.
 */

export interface Isoline {
  /** The height of the line. */
  level: number
  /** x, y, x, y… in grid units. A ring ends where it began. */
  points: number[]
  closed: boolean
}

/** A grid drawn with more levels than this is not real ground at these steps: nothing is drawn. */
export const MAX_LEVELS = 400
/** Nor is one with more pieces of line than this (real ground at these steps: a few tens of thousands at most). */
export const MAX_PIECES = 200_000

// The sides of a square: top, right, bottom, left.
const T = 0
const R = 1
const B = 2
const L = 3

/**
 * For each of the 16 ways four corners can be above or below a level, the
 * sides the line joins. Bits: 8 top-left, 4 top-right, 2 bottom-right, 1
 * bottom-left. 5 and 10 are saddles, decided by the middle of the square.
 */
const PIECES: readonly (readonly number[])[] = [
  [],
  [L, B],
  [B, R],
  [L, R],
  [T, R],
  [], // 5: saddle
  [T, B],
  [T, L],
  [T, L],
  [T, B],
  [], // 10: saddle
  [T, R],
  [L, R],
  [B, R],
  [L, B],
  [],
]

/**
 * The lines at every multiple of `every` above zero. `side` is the grid's
 * width and height in points.
 */
export function isolines(grid: Float32Array, side: number, every: number, maxLevels = MAX_LEVELS): Isoline[] {
  if (!(every > 0) || side < 2 || grid.length < side * side) return []
  let low = Infinity
  let high = -Infinity
  for (let i = 0; i < side * side; i++) {
    const h = grid[i]
    if (h < low) low = h // NaN is neither: ground with no terrain is left out
    if (h > high) high = h
  }
  // Levels k × every with low < level <= high, from 1 up.
  const firstK = Math.max(1, Math.floor(low / every) + 1)
  const lastK = Math.floor(high / every)
  if (lastK < firstK || lastK - firstK + 1 > maxLevels) return []

  // Pieces of line per level, each a pair of side ids. A side's id is the
  // same from both squares that share it: 2 × (its top or left point) for a
  // horizontal side, + 1 for a vertical one.
  const perLevel: number[][] = []
  for (let k = firstK; k <= lastK; k++) perLevel.push([])
  const cells = side - 1
  let count = 0
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const p = j * side + i
      const tl = grid[p]
      const tr = grid[p + 1]
      const bl = grid[p + side]
      const br = grid[p + side + 1]
      const lo = Math.min(tl, tr, bl, br)
      const hi = Math.max(tl, tr, bl, br)
      if (!(lo === lo)) continue // a corner with no terrain (Math.min of a NaN is NaN): not drawn
      const k0 = Math.max(firstK, Math.floor(lo / every) + 1)
      const k1 = Math.min(lastK, Math.floor(hi / every))
      if (k1 < k0) continue
      count += k1 - k0 + 1
      if (count > MAX_PIECES) return []
      const ids = [2 * p, 2 * (p + 1) + 1, 2 * (p + side), 2 * p + 1] // T, R, B, L
      for (let k = k0; k <= k1; k++) {
        const level = k * every
        const kind = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0)
        const out = perLevel[k - firstK]
        if (kind === 5 || kind === 10) {
          // Two opposite corners above. If the middle is above too they are
          // one piece of high ground, and the lines cut off the low corners.
          const joined = (tl + tr + bl + br) / 4 >= level
          if ((kind === 5) === joined) out.push(ids[T], ids[L], ids[B], ids[R])
          else out.push(ids[T], ids[R], ids[L], ids[B])
        } else {
          const piece = PIECES[kind]
          if (piece.length) out.push(ids[piece[0]], ids[piece[1]])
        }
      }
    }
  }

  // Join the pieces. Each side is crossed once by a level, and belongs to at
  // most two squares, so at most two pieces meet at it.
  const lines: Isoline[] = []
  const first = new Int32Array(2 * side * side).fill(-1)
  const second = new Int32Array(2 * side * side).fill(-1)
  for (let n = 0; n < perLevel.length; n++) {
    const pieces = perLevel[n]
    if (!pieces.length) continue
    const level = (firstK + n) * every
    for (let s = 0; s < pieces.length; s += 2) {
      const a = pieces[s]
      const b = pieces[s + 1]
      if (first[a] < 0) first[a] = b
      else second[a] = b
      if (first[b] < 0) first[b] = a
      else second[b] = a
    }
    const walk = (start: number, closed: boolean) => {
      const points: number[] = []
      let from = -1
      let at = start
      while (at >= 0) {
        const n = points.length
        point(grid, side, at, level, points)
        // The same place as the last point (the level passes exactly through a grid point): kept once.
        if (n >= 2 && points[n] === points[n - 2] && points[n + 1] === points[n - 1]) points.length = n
        const a = first[at]
        const b = second[at]
        first[at] = -2 // walked
        second[at] = -2
        const next = a >= 0 && a !== from ? a : b >= 0 && b !== from ? b : -1
        from = at
        // The next side, unless it has been walked already (a ring coming back to its start).
        at = next >= 0 && first[next] !== -2 ? next : -1
      }
      let n = points.length
      if (closed) {
        if (n >= 4 && points[n - 2] === points[0] && points[n - 1] === points[1]) points.length = n -= 2
        // A ring needs three places to go round: fewer is a top exactly at the level, not a line.
        if (n < 6) return
        points.push(points[0], points[1])
      } else if (n < 4) return
      lines.push({ level, points, closed })
    }
    // Open lines first: they start at a side only one piece reaches (the grid's edge).
    for (let s = 0; s < pieces.length; s++) {
      const id = pieces[s]
      if (first[id] >= 0 && second[id] === -1) walk(id, false)
    }
    // What is left are rings.
    for (let s = 0; s < pieces.length; s++) {
      const id = pieces[s]
      if (first[id] >= 0) walk(id, true)
    }
    // Ready for the next level.
    for (let s = 0; s < pieces.length; s++) {
      first[pieces[s]] = -1
      second[pieces[s]] = -1
    }
  }
  return lines
}

/** Where a level crosses a side: along the straight slope between its two heights. */
function point(grid: Float32Array, side: number, id: number, level: number, out: number[]): void {
  const p = id >> 1
  const x = p % side
  const y = (p - x) / side
  const a = grid[p]
  if (id & 1) {
    const b = grid[p + side]
    out.push(x, y + (level - a) / (b - a))
  } else {
    const b = grid[p + 1]
    out.push(x + (level - a) / (b - a), y)
  }
}
