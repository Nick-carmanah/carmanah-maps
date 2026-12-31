/**
 * Contour lines through made-up ground with known answers
 * (src/lib/contours/isolines.ts): a cone, a ridge, a slope, flat ground, a
 * saddle. Every height here is invented; no real terrain is read.
 */
import { describe, expect, it } from 'vitest'
import { isolines, MAX_LEVELS, MAX_PIECES, type Isoline } from '../src/lib/contours/isolines'

const SIDE = 129

/** A grid from a height for each point. */
function ground(height: (x: number, y: number) => number, side = SIDE): Float32Array {
  const grid = new Float32Array(side * side)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) grid[y * side + x] = height(x, y)
  return grid
}

const pairs = (line: Isoline) => {
  const out: [number, number][] = []
  for (let i = 0; i < line.points.length; i += 2) out.push([line.points[i], line.points[i + 1]])
  return out
}

describe('a cone', () => {
  // 1000 at the middle, falling 10 for every grid step away from it.
  const cone = ground((x, y) => 1000 - 10 * Math.hypot(x - 64, y - 64))
  const lines = isolines(cone, SIDE, 100)

  it('gives one ring for each level that fits inside the grid, and arcs in the corners for the rest', () => {
    // The edge of the grid is 64 steps from the middle (height 360); the corners are 90.5 steps (95).
    const rings = lines.filter((l) => l.closed)
    expect(rings.map((l) => l.level)).toEqual([400, 500, 600, 700, 800, 900])
    const arcs = lines.filter((l) => !l.closed)
    // 100, 200 and 300 are cut by the grid's edge into four arcs each, one per corner.
    expect(arcs.map((l) => l.level)).toEqual([100, 100, 100, 100, 200, 200, 200, 200, 300, 300, 300, 300])
    expect(lines.filter((l) => l.level >= 1000)).toEqual([])
  })

  it('puts every point of a ring at the right distance from the middle', () => {
    for (const ring of lines.filter((l) => l.closed)) {
      const radius = (1000 - ring.level) / 10
      for (const [x, y] of pairs(ring)) {
        // Straight slopes between grid points sit just inside a true circle: by under a quarter of a step.
        expect(Math.hypot(x - 64, y - 64)).toBeGreaterThan(radius - 0.25)
        expect(Math.hypot(x - 64, y - 64)).toBeLessThan(radius + 0.01)
      }
    }
  })

  it('closes each ring on its first point, and visits every point once', () => {
    for (const ring of lines.filter((l) => l.closed)) {
      const p = pairs(ring)
      expect(p[p.length - 1]).toEqual(p[0])
      expect(new Set(p.slice(1).map(([x, y]) => `${x},${y}`)).size).toBe(p.length - 1)
    }
  })

  it('ends each arc on the edge of the grid', () => {
    for (const arc of lines.filter((l) => !l.closed)) {
      const p = pairs(arc)
      for (const [x, y] of [p[0], p[p.length - 1]]) {
        expect(x === 0 || x === 128 || y === 0 || y === 128).toBe(true)
      }
    }
  })
})

describe('a ridge', () => {
  // A roof: the crest runs north to south at x = 64, 640 high, falling 10 a step to each side.
  const ridge = ground((x) => 640 - 10 * Math.abs(x - 64))
  const lines = isolines(ridge, SIDE, 100)

  it('gives two straight lines for each level, one on each side of the crest', () => {
    expect(lines.map((l) => l.level)).toEqual([100, 100, 200, 200, 300, 300, 400, 400, 500, 500, 600, 600])
    for (const line of lines) {
      expect(line.closed).toBe(false)
      const offset = (640 - line.level) / 10
      const xs = new Set(pairs(line).map(([x]) => +x.toFixed(4)))
      expect(xs.size).toBe(1)
      expect([64 - offset, 64 + offset]).toContain([...xs][0])
      // From the top edge to the bottom edge, a point on every row.
      const ys = pairs(line).map(([, y]) => y).sort((a, b) => a - b)
      expect(ys[0]).toBe(0)
      expect(ys[ys.length - 1]).toBe(128)
      expect(ys).toHaveLength(129)
    }
  })
})

describe('a slope', () => {
  it('crosses between grid points where a straight slope reaches the level', () => {
    // Rising 8 a step eastward from 3: 100 is reached at x = (100 − 3) / 8 = 12.125.
    const lines = isolines(ground((x) => 3 + 8 * x), SIDE, 100)
    expect(lines.map((l) => l.level)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000])
    for (const [x] of pairs(lines[0])) expect(x).toBeCloseTo(12.125, 5)
    for (const [x] of pairs(lines[9])) expect(x).toBeCloseTo(124.625, 5)
  })
})

describe('flat ground', () => {
  it('has no lines', () => {
    expect(isolines(ground(() => 437.5), SIDE, 20)).toEqual([])
  })

  it('has none even exactly at a level: a lake at 500 m is not a line', () => {
    expect(isolines(ground(() => 500), SIDE, 100)).toEqual([])
  })

  it('a lake at a level, with higher ground beside it, gets no line through the water', () => {
    // Flat at 500 west of x = 60, rising east of it.
    const lines = isolines(ground((x) => (x <= 60 ? 500 : 500 + 5 * (x - 60))), SIDE, 100)
    // 600 at x = 80, 700 at x = 100, 800 at x = 120; nothing at 500.
    expect(lines.map((l) => l.level)).toEqual([600, 700, 800])
  })
})

describe('sea level and below', () => {
  it('draws nothing at zero or under it: the sea floor is no part of the map', () => {
    // From 250 below the sea to 250 above it.
    const lines = isolines(ground((x) => -250 + (500 * x) / 128), SIDE, 100)
    expect(lines.map((l) => l.level)).toEqual([100, 200])
  })
})

describe('a saddle', () => {
  it('keeps two hills apart when the pass between them is below the level', () => {
    // Two cones, 40 steps apart: the pass between them is at 800, their tops at 1000.
    const hills = ground((x, y) => Math.max(1000 - 10 * Math.hypot(x - 44, y - 64), 1000 - 10 * Math.hypot(x - 84, y - 64)))
    const lines = isolines(hills, SIDE, 100)
    // Above the pass, a ring round each top; at and below it, one line round both.
    expect(lines.filter((l) => l.level === 900 && l.closed)).toHaveLength(2)
    expect(lines.filter((l) => l.level === 700 && l.closed)).toHaveLength(1)
  })

  it('a square with two opposite corners high gives two pieces, never a cross', () => {
    // 3 × 3 points; the middle square's corners alternate. Its middle (the mean of four) decides how they join.
    for (const centre of [40, 60]) {
      const grid = ground((x, y) => ((x + y) % 2 === 0 ? 100 : 0) + (x === 1 && y === 1 ? centre : 0), 3)
      const lines = isolines(grid, 3, 50)
      for (const line of lines) expect(line.points.length).toBeGreaterThanOrEqual(4)
      // Every crossing point is used by exactly one line.
      const used = lines.flatMap((l) => pairs(l).slice(l.closed ? 1 : 0).map(([x, y]) => `${x},${y}`))
      expect(new Set(used).size).toBe(used.length)
    }
  })
})

describe('bounds', () => {
  it('ground with no terrain (NaN) gets no line through it: lines stop at its edge, and go on beyond', () => {
    // A slope rising to the east, every 10 a line from top to bottom; a block in the middle has no terrain.
    const grid = ground((x, y) => (x >= 40 && x <= 80 && y >= 50 && y <= 70 ? NaN : x * 1.5))
    const lines = isolines(grid, SIDE, 30)
    // No point of any line inside the block (its edges are the last known ground).
    for (const line of lines) for (const [x, y] of pairs(line)) expect(x > 40 && x < 80 && y > 50 && y < 70, `${x},${y}`).toBe(false)
    // A level that crosses the block (60 at x = 40, 90 at x = 60) is two pieces, one each side of it; one that misses it is whole.
    expect(lines.filter((l) => l.level === 90)).toHaveLength(2)
    expect(lines.filter((l) => l.level === 30)).toHaveLength(1)
    expect(lines.every((l) => !l.closed)).toBe(true)
  })

  it('ground with no terrain anywhere gets no lines, not lines at 0', () => {
    expect(isolines(ground(() => NaN), SIDE, 10)).toEqual([])
    const holes = ground((x, y) => ((x + y) % 2 ? NaN : 500))
    expect(isolines(holes, SIDE, 10)).toEqual([])
  })

  it('more levels than real ground can have at these steps means no lines', () => {
    // 6400 of height across the grid: 320 levels at 20, which the default bound allows and a bound of 100 does not.
    const steep = ground((x) => x * 50)
    expect(isolines(steep, SIDE, 20)).toHaveLength(320)
    expect(isolines(steep, SIDE, 20, 100)).toEqual([])
    // 12,800 of height: 640 levels, past the default bound.
    expect(MAX_LEVELS).toBe(400)
    expect(isolines(ground((x) => x * 100), SIDE, 20)).toEqual([])
  })

  it('noise is refused rather than traced: the work is bounded', () => {
    // Every other point 8000 higher: every square is crossed by 400 levels.
    const noise = ground((x, y) => ((x + y) % 2 ? 8000 : 0))
    const started = performance.now()
    expect(isolines(noise, SIDE, 20)).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
    expect(MAX_PIECES).toBeLessThanOrEqual(200_000)
  })

  it('noise with ground of no terrain in it is refused all the same: a hole doesn’t stop the count', () => {
    const noise = ground((x, y) => (x === 0 && y === 0 ? NaN : (x + y) % 2 ? 8000 : 0))
    expect(isolines(noise, SIDE, 20)).toEqual([])
  })

  it('nothing for a step of zero, or a grid too small to have a square', () => {
    expect(isolines(ground((x) => x), SIDE, 0)).toEqual([])
    expect(isolines(new Float32Array([1]), 1, 10)).toEqual([])
  })
})
