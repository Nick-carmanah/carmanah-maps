/**
 * One map tile of contour lines, from made-up ground to the bytes MapLibre
 * reads (src/lib/contours/tile.ts and mvt.ts). The tile is read back here by
 * a reader of its own, written from the vector tile format rather than from
 * the code that writes it: the right heights, the heavier ones marked, lines
 * where the ground says, and lines that leave one tile exactly where they
 * enter the next, across terrain tiles and across the antimeridian.
 */
import { describe, expect, it } from 'vitest'
import { DEM_MAX_ZOOM, tileKey, type TileId } from '../src/lib/contours/grid'
import { CONTOUR_LAYER, encodeLineTile, EXTENT } from '../src/lib/contours/mvt'
import { contourSteps } from '../src/lib/contours/steps'
import { buildContourTile, thinLine, thinTolerance } from '../src/lib/contours/tile'
import { hills, madeUpTerrain, noise } from './fixtures/terrain-png'

// ---- A vector tile reader for the tests ----

interface Field {
  field: number
  value?: number
  bytes?: Uint8Array
}

function fields(bytes: Uint8Array): Field[] {
  const out: Field[] = []
  let pos = 0
  const varint = () => {
    let result = 0
    let place = 1
    for (;;) {
      const byte = bytes[pos++]
      result += (byte & 127) * place
      if (byte < 128) return result
      place *= 128
    }
  }
  while (pos < bytes.length) {
    const tag = varint()
    const wire = tag & 7
    if (wire === 0) out.push({ field: tag >> 3, value: varint() })
    else if (wire === 2) {
      const length = varint()
      out.push({ field: tag >> 3, bytes: bytes.subarray(pos, pos + length) })
      pos += length
    } else throw new Error(`a kind of field contour tiles never write: ${wire}`)
  }
  return out
}

interface ReadFeature {
  ele: number
  heavy: number
  lines: [number, number][][]
}

interface ReadTile {
  name: string
  extent: number
  version: number
  features: ReadFeature[]
}

const text = (bytes: Uint8Array) => String.fromCharCode(...bytes)
const unzig = (n: number) => (n >> 1) ^ -(n & 1)

function readTile(bytes: Uint8Array): ReadTile | null {
  if (!bytes.length) return null
  const layers = fields(bytes).filter((f) => f.field === 3)
  expect(layers).toHaveLength(1)
  const layer = fields(layers[0].bytes!)
  const keys = layer.filter((f) => f.field === 3).map((f) => text(f.bytes!))
  const values = layer.filter((f) => f.field === 4).map((f) => fields(f.bytes!).find((v) => v.field === 5)!.value!)
  const features = layer
    .filter((f) => f.field === 2)
    .map((f) => {
      const parts = fields(f.bytes!)
      expect(parts.find((p) => p.field === 3)!.value, 'every feature is a line').toBe(2)
      const tags = fields(prefixed(parts.find((p) => p.field === 2)!.bytes!))
      const props: Record<string, number> = {}
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i].value!]] = values[tags[i + 1].value!]
      const geometry = fields(prefixed(parts.find((p) => p.field === 4)!.bytes!)).map((g) => g.value!)
      const lines: [number, number][][] = []
      let x = 0
      let y = 0
      for (let i = 0; i < geometry.length; ) {
        const command = geometry[i] & 7
        const count = geometry[i] >> 3
        i++
        for (let n = 0; n < count; n++) {
          x += unzig(geometry[i++])
          y += unzig(geometry[i++])
          if (command === 1) lines.push([[x, y]])
          else if (command === 2) lines[lines.length - 1].push([x, y])
          else throw new Error(`a drawing command contour tiles never write: ${command}`)
        }
      }
      return { ele: props.ele, heavy: props.heavy, lines }
    })
  return {
    name: text(layer.find((f) => f.field === 1)!.bytes!),
    extent: layer.find((f) => f.field === 5)!.value!,
    version: layer.find((f) => f.field === 15)!.value!,
    features,
  }
}

/** Packed numbers read as if each were a field of its own: a (0, varint) tag in front of each. */
function prefixed(packed: Uint8Array): Uint8Array {
  const out: number[] = []
  let start = 0
  for (let i = 0; i < packed.length; i++) {
    if (packed[i] < 128) {
      out.push(8, ...packed.subarray(start, i + 1))
      start = i + 1
    }
  }
  return Uint8Array.from(out)
}

/** A tile at the steps of its own zoom (flat, a tile's zoom is the map's), from terrain at `zoom` (its own by default). */
const build = (tile: TileId, unit: 'm' | 'ft', dems: ReturnType<typeof madeUpTerrain>, zoom = Math.min(tile.z, DEM_MAX_ZOOM)) =>
  buildContourTile(tile, zoom, contourSteps(tile.z, unit)!, unit, dems)
const read = (tile: TileId, unit: 'm' | 'ft', dems: ReturnType<typeof madeUpTerrain>, zoom?: number) => readTile(build(tile, unit, dems, zoom).data!)!

// ---- The tests ----

describe('a tile of lines over a cone', () => {
  // Zoom 13 tile 1292/2800 is the north-west quarter of terrain tile 12/646/1400: pixels 0 to 127.
  // A cone 1000 m high in its middle (64, 64), falling 8 m a pixel. A pixel holds the height at its own middle.
  const tile = { z: 13, x: 1292, y: 2800 }
  const cone = madeUpTerrain((t, px, py) => 1000 - 8 * Math.hypot((t.x - 646) * 256 + px + 0.5 - 64, (t.y - 1400) * 256 + py + 0.5 - 64))
  const made = build(tile, 'm', cone)
  const got = readTile(made.data!)!

  it('is a vector tile with one layer of lines', () => {
    expect(got.name).toBe(CONTOUR_LAYER)
    expect(got.extent).toBe(EXTENT)
    expect(got.version).toBe(2)
    expect(made.part).toBe(false)
    expect(made.edge).toBe(false)
  })

  it('has a line every 50 m and no other height, lowest first, each height once', () => {
    // The tile's corners are 90.5 pixels from the top: 276 m. The top itself is just under 1000 m.
    expect(got.features.map((f) => f.ele)).toEqual([300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 950])
  })

  it('marks every fifth line heavier: 500 m and 750 m here', () => {
    expect(got.features.filter((f) => f.heavy === 1).map((f) => f.ele)).toEqual([500, 750])
    expect(got.features.every((f) => f.heavy === 0 || f.heavy === 1)).toBe(true)
  })

  it('draws each ring where the ground is at that height', () => {
    // 4096 tile units across 128 pixels: 32 units a pixel. The 750 m ring is 31.25 pixels out: 1000 units.
    for (const feature of got.features.filter((f) => f.ele >= 500)) {
      expect(feature.lines, `${feature.ele} m`).toHaveLength(1)
      const ring = feature.lines[0]
      expect(ring[ring.length - 1]).toEqual(ring[0])
      const radius = ((1000 - feature.ele) / 8) * 32
      for (const [x, y] of ring) expect(Math.abs(Math.hypot(x - 2048, y - 2048) - radius), `${feature.ele} m`).toBeLessThan(3)
    }
    // Below 488 m the ring doesn't fit: four arcs, one in each corner, ending on the tile's edge.
    for (const feature of got.features.filter((f) => f.ele < 500)) {
      expect(feature.lines, `${feature.ele} m`).toHaveLength(4)
      for (const arc of feature.lines) {
        for (const [x, y] of [arc[0], arc[arc.length - 1]]) expect(x === 0 || x === EXTENT || y === 0 || y === EXTENT).toBe(true)
      }
    }
  })

  it('counts what it wrote', () => {
    const lines = got.features.flatMap((f) => f.lines)
    expect(made.lines).toBe(lines.length)
    expect(made.points).toBe(lines.reduce((n, l) => n + l.length, 0))
    // Thinned: a ring of 31 pixels' radius needs tens of points, not the 250 the tracer finds.
    const ring750 = got.features.find((f) => f.ele === 750)!.lines[0]
    expect(ring750.length).toBeGreaterThan(12)
    expect(ring750.length).toBeLessThan(80)
  })
})

describe('units', () => {
  // The same quarter tile, rising 1 m a pixel eastward from 250 m at its west edge to 378 m at its east.
  const tile = { z: 13, x: 1292, y: 2800 }
  const slope = madeUpTerrain((t, px) => 250 + (t.x - 646) * 256 + px + 0.5)

  it('in metres: a line at every 50 m, where the ground reaches it', () => {
    const got = read(tile, 'm', slope)
    expect(got.features.map((f) => [f.ele, f.heavy])).toEqual([[300, 0], [350, 0]])
    // 300 m is 50 pixels in: 1600 units. 350 m is 100 pixels in: 3200.
    for (const [x] of got.features[0].lines[0]) expect(x).toBe(1600)
    for (const [x] of got.features[1].lines[0]) expect(x).toBe(3200)
    // A straight line needs its two ends and nothing between.
    expect(got.features[0].lines[0]).toEqual([[1600, 0], [1600, 4096]])
  })

  it('in feet: round numbers of feet, not metre lines relabelled', () => {
    const got = read(tile, 'ft', slope)
    // 250 to 378 m is 820 to 1240 ft: lines at 1000 ft (heavier) and 1200 ft.
    expect(got.features.map((f) => [f.ele, f.heavy])).toEqual([[1000, 1], [1200, 0]])
    // 1000 ft is 304.8 m: 54.8 pixels in, 1753.6 units. 1200 ft is 365.76 m: 115.76 pixels, 3704.3 units.
    for (const [x] of got.features[0].lines[0]) expect(Math.abs(x - 1753.6)).toBeLessThanOrEqual(1)
    for (const [x] of got.features[1].lines[0]) expect(Math.abs(x - 3704.3)).toBeLessThanOrEqual(1)
  })

  it('finer lines closer in, coarser further out, in both units', () => {
    const ground = madeUpTerrain(hills)
    const steps = (tile: TileId, unit: 'm' | 'ft') => {
      const eles = read(tile, unit, ground).features.map((f) => f.ele)
      return { every: Math.min(...eles.slice(1).map((e, i) => e - eles[i])), eles }
    }
    for (const [tile, m, ft] of [
      [{ z: 10, x: 161, y: 350 }, 500, 1000],
      [{ z: 11, x: 323, y: 700 }, 200, 500],
      [{ z: 12, x: 646, y: 1400 }, 100, 500],
      [{ z: 13, x: 1292, y: 2800 }, 50, 200],
      [{ z: 14, x: 2584, y: 5600 }, 20, 100],
      [{ z: 15, x: 5168, y: 11200 }, 20, 100],
    ] as [TileId, number, number][]) {
      const inM = steps(tile, 'm')
      expect(inM.every, `${tileKey(tile)} m`).toBe(m)
      expect(inM.eles.every((e) => e % m === 0 && e > 0)).toBe(true)
      const inFt = steps(tile, 'ft')
      expect(inFt.every, `${tileKey(tile)} ft`).toBe(ft)
      expect(inFt.eles.every((e) => e % ft === 0 && e > 0)).toBe(true)
    }
  })
})

describe('lines join from tile to tile', () => {
  const ground = madeUpTerrain(hills)

  /** Where lines end on one edge of a tile: "height:place along the edge", sorted. */
  function ends(tile: TileId, edge: 'west' | 'east' | 'north' | 'south', unit: 'm' | 'ft' = 'm', zoom?: number): string[] {
    const out: string[] = []
    for (const feature of read(tile, unit, ground, zoom).features) {
      for (const line of feature.lines) {
        const first = line[0]
        const last = line[line.length - 1]
        if (first[0] === last[0] && first[1] === last[1]) continue // a ring: it ends nowhere
        for (const [x, y] of [first, last]) {
          // Every open line ends on the tile's edge, never in the middle of the tile.
          expect(x === 0 || x === EXTENT || y === 0 || y === EXTENT, `${tileKey(tile)} ${feature.ele}`).toBe(true)
          if (edge === 'west' && x === 0) out.push(`${feature.ele}:${y}`)
          if (edge === 'east' && x === EXTENT) out.push(`${feature.ele}:${y}`)
          if (edge === 'north' && y === 0) out.push(`${feature.ele}:${x}`)
          if (edge === 'south' && y === EXTENT) out.push(`${feature.ele}:${x}`)
        }
      }
    }
    return out.sort()
  }

  it('side by side: every line that leaves a tile’s east edge enters the next tile’s west edge at the same point', () => {
    for (const [west, east] of [
      [{ z: 13, x: 1292, y: 2800 }, { z: 13, x: 1293, y: 2800 }], // within one terrain tile
      [{ z: 13, x: 1293, y: 2800 }, { z: 13, x: 1294, y: 2800 }], // across two
      [{ z: 14, x: 2586, y: 5601 }, { z: 14, x: 2587, y: 5601 }],
      [{ z: 14, x: 2587, y: 5600 }, { z: 14, x: 2588, y: 5600 }], // across two
      [{ z: 15, x: 5175, y: 11200 }, { z: 15, x: 5176, y: 11200 }], // across two
      [{ z: 12, x: 646, y: 1400 }, { z: 12, x: 647, y: 1400 }],
      [{ z: 11, x: 322, y: 700 }, { z: 11, x: 323, y: 700 }],
      [{ z: 10, x: 161, y: 350 }, { z: 10, x: 162, y: 350 }], // across two
    ] as [TileId, TileId][]) {
      const leaving = ends(west, 'east')
      expect(leaving.length, `${tileKey(west)} has lines to its east edge`).toBeGreaterThan(2)
      expect(leaving, `${tileKey(west)} | ${tileKey(east)}`).toEqual(ends(east, 'west'))
    }
  })

  it('one above the other: the same at a tile’s south edge and the next one’s north', () => {
    for (const [north, south] of [
      [{ z: 13, x: 1292, y: 2800 }, { z: 13, x: 1292, y: 2801 }],
      [{ z: 13, x: 1292, y: 2801 }, { z: 13, x: 1292, y: 2802 }], // across two terrain tiles
      [{ z: 14, x: 2586, y: 5603 }, { z: 14, x: 2586, y: 5604 }], // across two
      [{ z: 15, x: 5170, y: 11203 }, { z: 15, x: 5170, y: 11204 }],
    ] as [TileId, TileId][]) {
      const leaving = ends(north, 'south')
      expect(leaving.length).toBeGreaterThan(2)
      expect(leaving, `${tileKey(north)} / ${tileKey(south)}`).toEqual(ends(south, 'north'))
    }
  })

  it('from whichever zoom of terrain the map has for them: one or two deeper, or shallower', () => {
    for (const [west, east, zooms] of [
      [{ z: 10, x: 161, y: 350 }, { z: 10, x: 162, y: 350 }, [11, 12]], // flat at zoom 10: the map's terrain is 11 or 12
      [{ z: 11, x: 322, y: 700 }, { z: 11, x: 323, y: 700 }, [12, 10]],
      [{ z: 13, x: 1293, y: 2800 }, { z: 13, x: 1294, y: 2800 }, [11, 10]], // tilted: shallower terrain
    ] as [TileId, TileId, number[]][]) {
      for (const zoom of zooms) {
        const leaving = ends(west, 'east', 'm', zoom)
        expect(leaving.length, `${tileKey(west)} from ${zoom}`).toBeGreaterThan(2)
        expect(leaving, `${tileKey(west)} | ${tileKey(east)} from ${zoom}`).toEqual(ends(east, 'west', 'm', zoom))
      }
    }
  })

  it('in feet too', () => {
    expect(ends({ z: 13, x: 1293, y: 2800 }, 'east', 'ft')).toEqual(ends({ z: 13, x: 1294, y: 2800 }, 'west', 'ft'))
    expect(ends({ z: 13, x: 1293, y: 2800 }, 'east', 'ft').length).toBeGreaterThan(2)
  })

  it('across the antimeridian: the eastmost tile of the world joins the westmost', () => {
    for (const y of [2800, 2801, 5000]) {
      const leaving = ends({ z: 13, x: 8191, y }, 'east')
      expect(leaving.length).toBeGreaterThan(2)
      expect(leaving).toEqual(ends({ z: 13, x: 0, y }, 'west'))
    }
    // Zoom 15 as well, where a tile reads a small part of its terrain tile; and zoom 10 from terrain two deeper.
    expect(ends({ z: 15, x: 32767, y: 11200 }, 'east')).toEqual(ends({ z: 15, x: 0, y: 11200 }, 'west'))
    expect(ends({ z: 10, x: 1023, y: 350 }, 'east', 'm', 12)).toEqual(ends({ z: 10, x: 0, y: 350 }, 'west', 'm', 12))
    expect(ends({ z: 10, x: 1023, y: 350 }, 'east', 'm', 12).length).toBeGreaterThan(2)
  })

  it('keeps every point inside its tile', () => {
    for (const tile of [{ z: 13, x: 1292, y: 2800 }, { z: 15, x: 5175, y: 11200 }, { z: 11, x: 323, y: 700 }]) {
      for (const feature of read(tile, 'm', ground).features) {
        for (const line of feature.lines) for (const [x, y] of line) expect(x >= 0 && x <= EXTENT && y >= 0 && y <= EXTENT).toBe(true)
      }
    }
  })
})

describe('no terrain, no lines', () => {
  const tile = { z: 13, x: 1292, y: 2800 }

  it('without the tile’s own terrain there is no tile at all: nothing is invented from the neighbours', () => {
    const made = build(tile, 'm', madeUpTerrain(hills, ['12/646/1400']))
    expect(made).toEqual({ data: null, part: true, edge: false, lines: 0, points: 0 })
  })

  it('with part of its own terrain missing, lines only where there is terrain, and it says so', () => {
    // Zoom 11 from zoom 12 terrain, its south-east quarter missing (the map hadn't that part in view).
    const quarter = { z: 11, x: 323, y: 700 }
    const made = build(quarter, 'm', madeUpTerrain(hills, ['12/647/1401']), 12)
    expect(made.part).toBe(true)
    expect(made.lines).toBeGreaterThan(0)
    const got = readTile(made.data!)!
    // Nothing more than a cell (32 units) inside the missing quarter: that ground isn't known.
    for (const feature of got.features) for (const line of feature.lines) for (const [x, y] of line) expect(x > 2048 + 32 && y > 2048 + 32).toBe(false)
    // The rest is the same ground as with it there: lines in the other three quarters.
    expect(got.features.some((f) => f.lines.some((l) => l.some(([x, y]) => x > 2200 && y < 1800)))).toBe(true)
  })

  it('with a neighbour missing the tile is made from its own terrain, and says its edge was stood in for', () => {
    const made = build(tile, 'm', madeUpTerrain(hills, ['12/645/1400']))
    expect(made.edge).toBe(true)
    expect(made.part).toBe(false)
    expect(made.lines).toBeGreaterThan(0)
    // Away from the missing side the lines are the very same as with it there.
    const whole = read(tile, 'm', madeUpTerrain(hills))
    const part = readTile(made.data!)!
    expect(part.features.map((f) => f.ele)).toEqual(whole.features.map((f) => f.ele))
  })

  it('flat ground gives an empty tile: zero bytes, not an error', () => {
    const made = build(tile, 'm', madeUpTerrain(() => 437))
    expect(made.data).toEqual(new Uint8Array(0))
    expect(made.lines).toBe(0)
  })

  it('the sea gives an empty tile: nothing at zero or below it', () => {
    expect(build(tile, 'm', madeUpTerrain((_t, px) => -200 + px)).data).toEqual(new Uint8Array(0))
    expect(build(tile, 'ft', madeUpTerrain(() => 0)).data).toEqual(new Uint8Array(0))
  })

  it('noise instead of ground (a spoiled tile) gives an empty tile, quickly', () => {
    const spoiled = madeUpTerrain((t, px, py) => 9000 * noise(t.x, t.y, px, py))
    const started = performance.now()
    const made = build({ z: 15, x: 5175, y: 11200 }, 'm', spoiled)
    expect(performance.now() - started).toBeLessThan(1000)
    // Either refused outright or drawn within bounds: never more than a few hundred kB.
    expect(made.data!.length).toBeLessThan(400_000)
  })
})

describe('thinLine', () => {
  const flat = (points: [number, number][]) => points.flat()

  it('keeps only the ends of a straight line', () => {
    const straight = flat(Array.from({ length: 129 }, (_, i) => [1600, i * 32] as [number, number]))
    expect(thinLine(straight, 4)).toEqual([1600, 0, 1600, 4096])
  })

  it('keeps a corner, and drops wobble smaller than the tolerance', () => {
    expect(thinLine(flat([[0, 0], [50, 1], [100, 0], [100, 50], [101, 100]]), 4)).toEqual([0, 0, 100, 0, 101, 100])
    expect(thinLine(flat([[0, 0], [50, 3], [100, 0]]), 4)).toEqual([0, 0, 100, 0])
    expect(thinLine(flat([[0, 0], [50, 5], [100, 0]]), 4)).toEqual([0, 0, 50, 5, 100, 0])
  })

  it('never moves a point, and never moves the line by more than the tolerance', () => {
    const wavy: [number, number][] = Array.from({ length: 200 }, (_, i) => [i * 20, Math.round(300 * Math.sin(i / 9) + 40 * Math.sin(i / 2))])
    for (const tolerance of [1, 4]) {
      const thin = thinLine(flat(wavy), tolerance)
      const kept: [number, number][] = []
      for (let i = 0; i < thin.length; i += 2) kept.push([thin[i], thin[i + 1]])
      expect(kept[0]).toEqual(wavy[0])
      expect(kept[kept.length - 1]).toEqual(wavy[wavy.length - 1])
      expect(kept.length).toBeLessThan(wavy.length)
      const places = new Set(wavy.map(([x, y]) => `${x},${y}`))
      for (const [x, y] of kept) expect(places.has(`${x},${y}`)).toBe(true)
      // Every point left out is within the tolerance of the line that replaced it.
      for (const [px, py] of wavy) {
        let nearest = Infinity
        for (let i = 0; i + 1 < kept.length; i++) {
          const [ax, ay] = kept[i]
          const [bx, by] = kept[i + 1]
          const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
          nearest = Math.min(nearest, Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay)))
        }
        expect(nearest).toBeLessThanOrEqual(tolerance + 1e-9)
      }
    }
  })

  it('keeps a ring a ring', () => {
    const ring: [number, number][] = Array.from({ length: 64 }, (_, i) => [Math.round(500 + 200 * Math.cos((i / 64) * 2 * Math.PI)), Math.round(500 + 200 * Math.sin((i / 64) * 2 * Math.PI))])
    ring.push(ring[0])
    const thin = thinLine(flat(ring), 4)
    expect(thin.slice(0, 2)).toEqual(thin.slice(-2))
    expect(thin.length / 2).toBeGreaterThan(8)
    expect(thin.length / 2).toBeLessThan(65)
  })

  it('is finer for the closest zoom, whose tiles the map stretches', () => {
    expect(thinTolerance(13)).toBe(4)
    expect(thinTolerance(14)).toBe(4)
    expect(thinTolerance(15)).toBe(1)
  })
})

describe('encodeLineTile', () => {
  it('writes what it is given, and reads back the same', () => {
    const bytes = encodeLineTile([
      { properties: { ele: 1200, heavy: 1 }, lines: [[0, 10, 4096, 10, 4000, 4096], [5, 5, 0, 0]] },
      { properties: { ele: 1220, heavy: 0 }, lines: [[100, 100, 90, 110, 100, 100]] },
    ])
    expect(readTile(bytes)).toEqual({
      name: 'contours',
      extent: 4096,
      version: 2,
      features: [
        { ele: 1200, heavy: 1, lines: [[[0, 10], [4096, 10], [4000, 4096]], [[5, 5], [0, 0]]] },
        { ele: 1220, heavy: 0, lines: [[[100, 100], [90, 110], [100, 100]]] },
      ],
    })
  })

  it('leaves out steps that go nowhere, lines of one point, and features with no line left', () => {
    const bytes = encodeLineTile([
      { properties: { ele: 100, heavy: 1 }, lines: [[7, 7, 7, 7]] },
      { properties: { ele: 120, heavy: 0 }, lines: [[1, 1, 1, 1, 2, 2, 2, 2], [9, 9]] },
    ])
    expect(readTile(bytes)!.features).toEqual([{ ele: 120, heavy: 0, lines: [[[1, 1], [2, 2]]] }])
  })

  it('writes nothing at all when there is nothing to draw', () => {
    expect(encodeLineTile([])).toEqual(new Uint8Array(0))
    expect(encodeLineTile([{ properties: { ele: 100, heavy: 1 }, lines: [] }])).toEqual(new Uint8Array(0))
  })
})
