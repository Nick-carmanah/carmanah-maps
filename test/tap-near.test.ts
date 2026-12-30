/**
 * MapView's search round the finger (src/map/tap-near.ts, nearTap), run on a
 * stand-in map: which layers it asks the map for and how far round the
 * finger, that hidden layers are not asked, that a pin counts from its drawn
 * edge (the stand-in gives pins their drawn size, as the map's hit boxes
 * do), that with 3D terrain on only heat is looked for (a line hidden behind
 * a ridge beside the finger never opens), that a place behind the camera on
 * a tilted flat map is not measured where the map would draw it (mirrored),
 * that near the top of a steep view only the drawn ground round the finger
 * is measured (counted in the camera's depths asked), that the work is
 * bounded (past REACH_WORK, the tap opens what main opens), and, with
 * pickTap (tap-target.ts), what a tap then opens.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { Geometry, Position } from 'geojson'
import { GROUND_AROUND_PX, nearTap, ownShapeOf } from '../src/map/tap-near'
import { featureGeometry, type UserFeature } from '../src/lib/features'
import { aheadOf, DECODE_WORK, HIT_WORK, LINE_REACH_PX, nearPx, PART_WORK, PIN_REACH_PX, pickTap, PLACE_WORK, REACH_WORK, type TapHit } from '../src/map/tap-target'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from '../src/map/heat-layers'
import { CREW_LAYERS, CREW_MARK_LAYERS } from '../src/map/crew-layer'
import { REFERENCE_LAYERS } from '../src/map/reference-layers'

/** A hit as the map gives it; a pin's `size` is half its drawn width (its hit box), in pixels. */
type Feature = { layer: { id: string }; geometry: Geometry; properties: Record<string, unknown>; name: string; size?: number }
type Box = [[number, number], [number, number]]
type LngLat = { lng: number; lat: number }
type Px = { x: number; y: number }

/** The map's layers that matter, bottom to top, as MapView, the Crew layer, the built-in layers and heat add them. */
const ALL_LAYERS = [
  'background', 'satellite', 'grid-lines', 'live-perim-fill', 'live-perim-line', 'live-pts', 'live-pts-label',
  ...HEAT_TAP_LAYERS, 'heat-sq-label',
  ...CREW_LAYERS, 'uf-fill', 'uf-line', ...CREW_MARK_LAYERS, ...REFERENCE_LAYERS, 'uf-pts', 'uf-sym', 'crew-own-safe', 'uf-label',
]

const lon0 = -120.5
const lat0 = 50.5
/** 1e-5° is a pixel: x east, y down the screen. */
const flat = ({ lng, lat }: LngLat): Px => ({ x: (lng - lon0) * 1e5, y: (lat0 - lat) * 1e5 })
const flatBack = ({ x, y }: Px): LngLat => ({ lng: lon0 + x / 1e5, lat: lat0 - y / 1e5 })
const lngLatAt = (x: number, y: number): Position => [lon0 + x / 1e5, lat0 - y / 1e5]

class StandIn {
  asked: { layers: string[]; box: Box }[] = []
  hidden = new Set<string>()
  terrain: object | null = null
  /** How many times the map was asked where a place is on the screen, and how far it is from the camera. */
  projected = 0
  depths = 0
  /** The camera looks up the screen (north), at the middle of the screen. */
  getCenter() {
    return { lng: lon0, lat: lat0 }
  }
  getBearing() {
    return 0
  }
  constructor(
    public layers: string[],
    public features: Feature[],
    public place: (ll: LngLat) => Px = flat,
    /** Clip-space depth, as MapLibre gives it: within -1 to 1 in front of the camera, over 1 behind it. */
    public depth: ((ll: LngLat, elevation: number) => number) | null = () => 0.97,
  ) {}
  getLayer(id: string) {
    return this.layers.includes(id) ? { id } : undefined
  }
  getLayoutProperty(id: string, name: string) {
    return name === 'visibility' && this.hidden.has(id) ? 'none' : 'visible'
  }
  getLayersOrder() {
    return [...this.layers]
  }
  getTerrain() {
    return this.terrain
  }
  get transform() {
    return this.depth ? { lngLatToCameraDepth: (ll: LngLat, elevation: number) => (this.depths++, this.depth!(ll, elevation)) } : {}
  }
  project(ll: LngLat) {
    this.projected++
    return this.place(ll)
  }
  /** The map's screen-to-ground answer (exact on a flat map). */
  ground: (p: Px) => LngLat = flatBack
  unproject([x, y]: [number, number]) {
    return this.ground({ x, y })
  }
  queryRenderedFeatures(box: Box, { layers }: { layers: string[] }) {
    this.asked.push({ layers, box })
    for (const id of layers) if (!this.getLayer(id)) throw new Error(`no such layer ${id}`)
    const [[x0, y0], [x1, y1]] = box
    return this.features.filter((f) => {
      if (!layers.includes(f.layer.id)) return false
      if (f.geometry.type !== 'Point') return true // lines: the box is wider than any is measured to
      // A pin or heat mark: found when its drawn mark (its hit box) touches the box, as on the map.
      const [lng, lat] = f.geometry.coordinates
      const p = this.place({ lng: lng!, lat: lat! })
      const r = f.size ?? 0
      return p.x + r >= x0 && p.x - r <= x1 && p.y + r >= y0 && p.y - r <= y1
    })
  }
}

const asMap = (m: StandIn) => m as unknown as MlMap

const lineAt = (layerId: string, name: string, points: [number, number][]): Feature => ({
  name,
  layer: { id: layerId },
  geometry: { type: 'LineString', coordinates: points.map(([x, y]) => lngLatAt(x, y)) },
  properties: { id: name, width: 3 },
})
/** A pin drawn `size` px each way from its middle (a symbol about 22, a plain dot 9, a fire's point 7). */
const pinAt = (layerId: string, name: string, x: number, y: number, size: number): Feature => ({
  name,
  layer: { id: layerId },
  geometry: { type: 'Point', coordinates: lngLatAt(x, y) },
  properties: { id: name },
  size,
})
const heatAt = (name: string, x: number, y: number): Feature => ({ ...pinAt('heat-pt', name, x, y, 2), properties: { i: 0 } })

/** What a tap at `finger` opens with nothing a finger aims at right under it, as MapView takes a tap. */
const opens = (map: StandIn, finger: Px, exact: Feature[] = [], heatOnly = false, shapeOf?: (id: string) => Geometry | undefined) =>
  (pickTap<TapHit>(exact, () => nearTap(asMap(map), finger, { heatOnly, shapeOf })) as Feature | undefined)?.name

/** A track across the screen at y = 100. */
const TRACK = lineAt('uf-line', 'track', [[-400, 100], [400, 100]])
/** 5 px below the track (3.5 past its drawn edge). */
const FINGER = { x: 200, y: 105 }

describe('what nearTap asks the map for', () => {
  it('on the flat map: heat in a square 14 px each way, pins in 8 (grown round their drawn marks), the person’s lines and crew tracks in 22; never names', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK])
    nearTap(asMap(map), FINGER)
    const box = (s: number): Box => [[FINGER.x - s, FINGER.y - s], [FINGER.x + s, FINGER.y + s]]
    expect(map.asked).toEqual([
      { layers: [...HEAT_TAP_LAYERS], box: box(HEAT_TAP_SLOP_PX) },
      {
        layers: ['live-pts', 'crew-mark-ring', 'crew-mark-pt', 'crew-mark-sym', 'ref-pts', 'ref-sym', 'uf-pts', 'uf-sym'],
        box: box(PIN_REACH_PX),
      },
      { layers: ['uf-line', 'crew-casing'], box: box(LINE_REACH_PX) },
    ])
    for (const { layers } of map.asked) for (const id of layers) expect(id.endsWith('-label'), id).toBe(false)
  })

  it('not a hidden layer, nor one not on the map (no Crew layer, heat off): it asks for the rest, and nothing at all when none is left', () => {
    const noCrew = new StandIn(ALL_LAYERS.filter((l) => !l.startsWith('crew-')), [])
    noCrew.hidden = new Set(['heat-pt', 'heat-sq-fill', 'ref-sym'])
    nearTap(asMap(noCrew), FINGER)
    expect(noCrew.asked.map((a) => a.layers)).toEqual([['live-pts', 'ref-pts', 'uf-pts', 'uf-sym'], ['uf-line']])
    const bare = new StandIn(['background'], [])
    expect(nearTap(asMap(bare), FINGER)).toEqual([])
    expect(bare.asked).toEqual([])
  })

  it('while a route is being planned, only heat: a fire’s point or a pin beside the finger opens nothing there', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, pinAt('live-pts', 'fire', FINGER.x + 12, FINGER.y, 7)])
    expect(opens(map, FINGER)).toBe('fire')
    map.asked = []
    expect(opens(map, FINGER, [], true)).toBeUndefined()
    expect(map.asked.map((a) => a.layers)).toEqual([[...HEAT_TAP_LAYERS]])
  })
})

describe('with 3D terrain on: only heat beside the finger, as before (a tap opens what it is right on)', () => {
  /**
   * A ridge between the camera and a track: the track, 6 km off behind it,
   * lies on the screen 4 px beside the finger, which is on the bare rock of
   * the ridge, 5 km off. The map draws the ridge over the track there.
   */
  const HIDDEN = lineAt('uf-line', 'hidden track', [[-400, 101], [400, 101]])
  const onTheRidge = { x: 0, y: 105 }

  it('a track hidden behind a ridge beside the finger never opens, and the map is asked nothing about lines or pins', () => {
    const flatMap = new StandIn(ALL_LAYERS, [HIDDEN])
    expect(opens(flatMap, onTheRidge)).toBe('hidden track') // the same lines on the flat map: in reach
    const ridge = new StandIn(ALL_LAYERS, [HIDDEN, pinAt('uf-sym', 'pin', 12, 105, 22)])
    ridge.terrain = { source: 'terrain' }
    expect(opens(ridge, onTheRidge)).toBeUndefined()
    expect(ridge.asked.map((a) => a.layers)).toEqual([[...HEAT_TAP_LAYERS]])
    expect(ridge.projected).toBe(0)
  })

  it('a line or pin right under the finger still opens (the map’s own hit), and heat beside it as before', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, heatAt('heat', 8, 103)])
    map.terrain = { source: 'terrain' }
    expect(opens(map, { x: 0, y: 100 }, [TRACK])).toBe('track')
    expect(opens(map, { x: 0, y: 104 })).toBe('heat')
  })
})

describe('a pin beside a track (flat map): from its drawn edge, 8 px', () => {
  /** On the track, the finger 4 px from its middle (2.5 px past its drawn edge), `dx` px along it from the pin’s middle. */
  const tapBeside = (layerId: string, size: number, dx: number) =>
    opens(new StandIn(ALL_LAYERS, [TRACK, pinAt(layerId, 'pin', 0, 100, size)]), { x: dx, y: 104 })

  it('a symbol pin (a danger tree, a hotspot: about 44 px across): the pin to 29 px from its middle (7 past its edge), the track from 31', () => {
    expect(tapBeside('uf-sym', 22, 25)).toBe('pin')
    expect(tapBeside('uf-sym', 22, 29)).toBe('pin')
    expect(tapBeside('uf-sym', 22, 31)).toBe('track')
    // The finger 38 px along, though the track is 2.5 px away: the track.
    expect(tapBeside('uf-sym', 22, 38)).toBe('track')
  })

  it('a crew-mate’s danger tree (its ring, about 46 px across): the pin to 30, the track from 32', () => {
    expect(tapBeside('crew-mark-ring', 23, 30)).toBe('pin')
    expect(tapBeside('crew-mark-ring', 23, 32)).toBe('track')
  })

  it('a plain dot (own or built-in, 18 px across): the pin to 16, the track from 18; a fire’s point (14 px): to 14, from 16', () => {
    expect(tapBeside('uf-pts', 9, 16)).toBe('pin')
    expect(tapBeside('uf-pts', 9, 18)).toBe('track')
    expect(tapBeside('ref-pts', 9, 18)).toBe('track')
    expect(tapBeside('live-pts', 7, 14)).toBe('pin')
    expect(tapBeside('live-pts', 7, 16)).toBe('track')
  })

  it('a pin on a hidden layer is not looked at: the track', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, pinAt('ref-sym', 'pin', 0, 100, 22)])
    map.hidden.add('ref-sym')
    expect(opens(map, { x: 10, y: 104 })).toBe('track')
  })

  it('a crew-mate’s track nearer than the person’s own: the crew track', () => {
    const crew = lineAt('crew-casing', 'crew', [[-400, 112], [400, 112]])
    expect(opens(new StandIn(ALL_LAYERS, [TRACK, crew]), { x: 200, y: 110 })).toBe('crew')
    expect(opens(new StandIn(ALL_LAYERS, [TRACK, crew]), { x: 200, y: 102 })).toBe('track')
  })
})

describe('everything near is measured, nearest wins', () => {
  it('a dense heat front: of 160 marks beside the finger, the nearest, listed last; on the flat map and in 3D', () => {
    // Each at its own place, 9 to 15 px away, all within the 14 px square.
    const marks = Array.from({ length: 160 }, (_, i) => heatAt(`mark ${i}`, 5 + (i % 16) * 0.5, -12 + Math.floor(i / 16) * 0.5))
    const front = [...marks, heatAt('nearest', 3, 4)]
    expect(opens(new StandIn(ALL_LAYERS, front), { x: 0, y: 0 })).toBe('nearest')
    const draped = new StandIn(ALL_LAYERS, front)
    draped.terrain = { source: 'terrain' }
    expect(opens(draped, { x: 0, y: 0 })).toBe('nearest')
  })

  it('a long day’s track (5,000 fixes): only the corners on the ground round the finger are put on the screen, and it opens', () => {
    const longDay = lineAt(
      'uf-line',
      'long day',
      Array.from({ length: 5000 }, (_, i) => [i * 2.6 - 6500, 100 + 30 * Math.sin(i / 50)] as [number, number]),
    )
    const map = new StandIn(ALL_LAYERS, [longDay])
    const i = 2500
    expect(opens(map, { x: i * 2.6 - 6500, y: 100 + 30 * Math.sin(i / 50) + 15 })).toBe('long day')
    // The ground box is ±30 px: about 25 corners 2.6 px apart (one shared by two pieces put on the screen once), and
    // the box's own four corners checked.
    expect(map.projected).toBeLessThan(60)
    // None of the square round the finger drawn (here the map never puts its ground back on the same pixel): nothing
    // there is within reach, and nothing is measured.
    const noGround = new StandIn(ALL_LAYERS, [longDay])
    noGround.ground = ({ x, y }) => flatBack({ x: x * 3, y })
    expect(opens(noGround, { x: i * 2.6 - 6500, y: 100 + 30 * Math.sin(i / 50) + 15 })).toBeUndefined()
    expect(noGround.projected).toBe(4) // the square's four corners, checked
  })

  it('a track zoomed out, its fixes a fiftieth of a pixel apart: measured with a few places a pixel, to within a quarter pixel, never passing over a corner that stands out', () => {
    // 5,000 fixes along y = 100 with a gentle wiggle, and one fix 5 px towards the finger.
    const corners = Array.from({ length: 5000 }, (_, i) => [i * 0.02 - 50, 100 + 0.5 * Math.sin(i / 40) + (i === 2500 ? 5 : 0)] as [number, number])
    const dense = lineAt('uf-line', 'dense', corners)
    const map = new StandIn(ALL_LAYERS, [dense])
    const finger = { x: 0, y: 115 }
    const near = nearTap(asMap(map), finger)
    expect(near.map((n) => (n.hit as unknown as Feature).name)).toEqual(['dense'])
    // Every corner on the screen, to compare: the spike, about 10 px from the finger, less half the line's width.
    const exact = nearPx(dense, finger, (p) => flat({ lng: p[0]!, lat: p[1]! }))
    expect(exact).toBeCloseTo(finger.y - corners[2500]![1] - 1.5, 6)
    expect(Math.abs(near[0]!.px - exact)).toBeLessThan(0.25)
    // About 3,000 of the fixes lie on the ground round the finger; a few hundred are put on the screen.
    expect(map.projected).toBeLessThan(600)
  })

  it('a smooth curve of fixes a twentieth of a pixel apart, bulging towards the finger: measured to its bulge (each passed over by its distance from the last put on the screen, never from the last looked at, which would drift)', () => {
    // y = 100 less a 20 px bulge, x from -50 to 50 in steps of 0.05 px; the finger 15 px from the top of the bulge.
    const corners = Array.from({ length: 2001 }, (_, i) => {
      const x = -50 + i * 0.05
      return [x, 100 - 20 * Math.exp(-((x / 10) ** 2))] as [number, number]
    })
    const curve = lineAt('uf-line', 'curve', corners)
    const finger = { x: 0, y: 65 }
    const near = nearTap(asMap(new StandIn(ALL_LAYERS, [curve])), finger)
    expect(near).toHaveLength(1)
    expect(Math.abs(near[0]!.px - (15 - 1.5))).toBeLessThan(0.25)
  })

  it('a corner is passed over only within a quarter pixel of the last one put on the screen by distance, on a slant too (not by each way on its own)', () => {
    // A run along y = 10, with one corner 0.2 px along and 0.1 px down from the one before (a quarter pixel here is
    // 0.22 px across the screen, 0.14 px up it, as degrees of latitude are drawn): beyond it as a distance, so it is
    // measured, and it is nearest the finger, 9.9 px below it.
    const dip = lineAt('uf-line', 'dip', [[-25, 10], [-20, 10], [-19.8, 10.1], [10, 10]])
    const near = nearTap(asMap(new StandIn(ALL_LAYERS, [dip])), { x: -19.8, y: 20 })
    expect(near[0]!.px).toBeCloseTo(9.9 - 1.5, 6)
  })

  it('a track that leaves the ground round the finger and comes back elsewhere: measured as two runs, never joined across the gap', () => {
    // In on the left 20 px below the finger, out, round far away, and back in on the right: the real track stays 25 px
    // or more from the finger (23.5 past its edge); a piece joining its two runs would pass 20 px from it.
    const away = lineAt('uf-line', 'away', [[-25, 20], [-25.05, 20], [-25.05, 100], [25, 100], [25, 20], [25.05, 20], [25.1, 20]])
    expect(opens(new StandIn(ALL_LAYERS, [away]), { x: 0, y: 0 })).toBeUndefined()
    // The same shape nearer, its runs 10 px below the finger and 15 px to each side: in reach where it is.
    const nearer = lineAt('uf-line', 'nearer', [[-15, 10], [-15.05, 10], [-15.05, 100], [15, 100], [15, 10], [15.05, 10], [15.1, 10]])
    expect(opens(new StandIn(ALL_LAYERS, [nearer]), { x: 0, y: 0 })).toBe('nearer')
  })

  it('a tangled track and a short line beside it: the nearer, the tangle', () => {
    const tangle = lineAt(
      'uf-line',
      'tangle',
      Array.from({ length: 3000 }, (_, i) => [((i * 37) % 80) - 40, 100 + ((i * 13) % 9) * 4] as [number, number]),
    )
    const short = lineAt('uf-line', 'short', [[-30, 89], [30, 89]])
    expect(opens(new StandIn(ALL_LAYERS, [short, tangle]), { x: 0, y: 97 })).toBe('tangle')
  })
})

describe('one of the person’s areas, as the map gives it, cut to its tiles', () => {
  const ring = (points: [number, number][]): Position[] => points.map(([x, y]) => lngLatAt(x, y))
  /** A horseshoe: arms x 0–100 and 200–300, joined at y 0–100, the gap open towards y = 300. */
  const U: Geometry = { type: 'Polygon', coordinates: [ring([[0, 0], [300, 0], [300, 300], [200, 300], [200, 100], [100, 100], [100, 300], [0, 300], [0, 0]])] }
  /** Its piece in a tile cut along y = 200: the arm tips joined across the gap by an edge never drawn. */
  const piece = (id: string): Feature => ({
    name: id,
    layer: { id: 'uf-line' },
    geometry: { type: 'Polygon', coordinates: [ring([[0, 200], [0, 300], [100, 300], [100, 200], [200, 200], [200, 300], [300, 300], [300, 200], [0, 200]])] },
    properties: { id, width: 3 },
  })
  const shapes = (id: string) => (id === 'horseshoe' ? U : undefined)

  it('a tap in the gap, beside the edge the map added but never drew, opens nothing (8f04c47 opened the area)', () => {
    const map = new StandIn(ALL_LAYERS, [piece('horseshoe')])
    expect(opens(map, { x: 150, y: 215 }, [], false, shapes)).toBeUndefined()
    // Without its own outline to go by, an area has no reach either: never the tile piece's edges.
    expect(opens(new StandIn(ALL_LAYERS, [piece('horseshoe')]), { x: 150, y: 215 })).toBeUndefined()
  })

  it('beside one of its real sides, it opens, as any area just outside its edge', () => {
    const map = new StandIn(ALL_LAYERS, [piece('horseshoe')])
    expect(opens(map, { x: 115, y: 250 }, [], false, shapes)).toBe('horseshoe')
  })

  it('a long outline (50,000 corners) costs only its sides on the ground round the finger, at any zoom the map gives the whole area in one piece', () => {
    // A ring of radius 3,000 px round (0, 0): 50,000 corners; the map gives it whole (one big tile).
    const corners: [number, number][] = Array.from({ length: 50001 }, (_, i) => [3000 * Math.cos((2 * Math.PI * i) / 50000), 3000 * Math.sin((2 * Math.PI * i) / 50000)])
    const big: Geometry = { type: 'Polygon', coordinates: [ring(corners)] }
    const found: Feature = { name: 'big', layer: { id: 'uf-line' }, geometry: big, properties: { id: 'big', width: 3 } }
    const map = new StandIn(ALL_LAYERS, [found])
    expect(opens(map, { x: 3010, y: 0 }, [], false, (id) => (id === 'big' ? big : undefined))).toBe('big')
    expect(map.projected).toBeLessThan(1000) // about 190 corners near the finger, each side on its own: not 50,000
  })

  it('an area with a hole: beside the hole’s edge it opens; in the middle of the hole, nothing', () => {
    const ring2 = (points: [number, number][]): Position[] => points.map(([x, y]) => lngLatAt(x, y))
    const holed: Geometry = {
      type: 'Polygon',
      coordinates: [ring2([[-300, -300], [300, -300], [300, 300], [-300, 300], [-300, -300]]), ring2([[-100, -100], [100, -100], [100, 100], [-100, 100], [-100, -100]])],
    }
    const found: Feature = { name: 'holed', layer: { id: 'uf-line' }, geometry: holed, properties: { id: 'holed', width: 3 } }
    const shapes = (id: string) => (id === 'holed' ? holed : undefined)
    expect(opens(new StandIn(ALL_LAYERS, [found]), { x: 90, y: 0 }, [], false, shapes)).toBe('holed') // 10 px inside the hole's edge
    expect(opens(new StandIn(ALL_LAYERS, [found]), { x: 0, y: 0 }, [], false, shapes)).toBeUndefined() // 100 px from it
  })

  it('inside it, a track nearer than its real sides opens, though an edge the map added is nearer still', () => {
    /** A big square, 0–400, cut by a tile along x = 200; a track inside it at x = 215. */
    const square: Geometry = { type: 'Polygon', coordinates: [ring([[0, 0], [400, 0], [400, 400], [0, 400], [0, 0]])] }
    const cut: Feature = {
      name: 'square',
      layer: { id: 'uf-line' },
      geometry: { type: 'Polygon', coordinates: [ring([[0, 0], [200, 0], [200, 400], [0, 400], [0, 0]])] },
      properties: { id: 'square', width: 3 },
    }
    const inside: Feature = { ...cut, layer: { id: 'uf-fill' } }
    const track = lineAt('uf-line', 'track', [[215, 0], [215, 400]])
    const map = new StandIn(ALL_LAYERS, [cut, track])
    const finger = { x: 205, y: 200 } // 5 px from the cut, 10 from the track, 195 from the square's real sides
    expect(opens(map, finger, [inside], false, (id) => (id === 'square' ? square : undefined))).toBe('track')
  })
})

describe('the ground box round the finger', () => {
  it('holds every place within reach: 22 px past the edge of a line 8 px wide (26 from its middle)', () => {
    expect(GROUND_AROUND_PX).toBeGreaterThanOrEqual(LINE_REACH_PX + 4)
    const wide: Feature = { ...lineAt('uf-line', 'wide', [[-400, 100], [400, 100]]), properties: { id: 'wide', width: 8 } }
    // Straight across from the finger, diagonally, and at the far end of a short line.
    expect(opens(new StandIn(ALL_LAYERS, [wide]), { x: 0, y: 100 + 4 + 21.5 })).toBe('wide')
    const slant: Feature = { ...lineAt('uf-line', 'slant', [[-400, -400], [400, 400]]), properties: { id: 'slant', width: 8 } }
    expect(opens(new StandIn(ALL_LAYERS, [slant]), { x: 18, y: -18 })).toBe('slant') // 25.5 px from its middle
    expect(opens(new StandIn(ALL_LAYERS, [wide]), { x: 0, y: 100 + 4 + 23 })).toBeUndefined()
  })
})

describe('the person’s own lines, measured to their own shapes', () => {
  it('2,000 lines of 100 corners beside the finger: the map’s tile coordinates are never asked for, and only the corners near the finger are put on the screen', () => {
    let asked = 0
    const shapes = new Map<string, Geometry>()
    const lines: Feature[] = Array.from({ length: 2000 }, (_, i) => {
      const t = (-80 + (160 * i) / 1999) * (Math.PI / 180)
      // A zigzag fanning east from (20, 0); the finger 15 px west of where they meet.
      const shape: Geometry = {
        type: 'LineString',
        coordinates: Array.from({ length: 100 }, (_, k) => {
          const r = 3 * k
          const w = k % 2 ? 2 : -2
          return lngLatAt(20 + r * Math.cos(t) - w * Math.sin(t), r * Math.sin(t) + w * Math.cos(t))
        }),
      }
      shapes.set(`L${i}`, shape)
      const hit = { name: `L${i}`, layer: { id: 'uf-line' }, properties: { id: `L${i}`, width: 3 } } as unknown as Feature
      Object.defineProperty(hit, 'geometry', { get: () => (asked++, shape) })
      return hit
    })
    const map = new StandIn(ALL_LAYERS, lines)
    // With no bound (past it, nothing is measured and nothing asked for at all).
    const near = nearTap(asMap(map), { x: 5, y: 0 }, { shapeOf: (id) => shapes.get(id), work: { left: Infinity } })
    const opened = (pickTap<TapHit>([], () => near) as Feature | undefined)?.name
    expect(opened).toMatch(/^L\d+$/)
    // The stand-in itself reads each line's geometry once to find it (the map works that out in tile coordinates);
    // nearTap asks for none.
    expect(asked).toBe(2000)
    expect(map.projected).toBeLessThan(2000 * 10)
  })

  it('ownShapeOf: each of the person’s lines and areas by its id, as the app draws it, worked out once; nothing for a pin', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    const features = [
      { id: 'a', kind: 'line', coordinates: [at(0, 0), at(10, 0), at(20, 5)], segmentStarts: [2] },
      { id: 'b', kind: 'area', coordinates: [at(0, 0), at(10, 0), at(10, 10)] },
      { id: 'c', kind: 'pin', coordinates: at(0, 0) },
    ] as unknown as UserFeature[]
    const shapeOf = ownShapeOf(features)
    expect(shapeOf('a')).toEqual(featureGeometry(features[0]!))
    expect(shapeOf('b')).toEqual(featureGeometry(features[1]!))
    expect(shapeOf('c')).toBeUndefined()
    expect(shapeOf('nope')).toBeUndefined()
    expect(shapeOf('a')).toBe(shapeOf('a'))
    expect(ownShapeOf(features)('b')).toBe(shapeOf('b'))
    // Of two with the same id, the last (ids are unique today).
    const twice = [features[0]!, { ...features[0]!, coordinates: [at(0, 9), at(10, 9)] }] as UserFeature[]
    expect(ownShapeOf(twice)('a')).toEqual(featureGeometry(twice[1]!))
  })

  it('ownShapeOf keeps an area’s holes: from inside a hole, beside its edge, the area opens', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    const island = {
      id: 'island',
      kind: 'area',
      coordinates: [at(-300, -300), at(300, -300), at(300, 300), at(-300, 300)],
      holes: [[at(-100, -100), at(100, -100), at(100, 100), at(-100, 100)]],
    } as unknown as UserFeature
    const shapeOf = ownShapeOf([island])
    expect((shapeOf('island') as { coordinates: unknown[] }).coordinates).toHaveLength(2)
    const found: Feature = { name: 'island', layer: { id: 'uf-line' }, geometry: shapeOf('island')!, properties: { id: 'island', width: 3 } }
    expect(opens(new StandIn(ALL_LAYERS, [found]), { x: 90, y: 0 }, [], false, shapeOf)).toBe('island') // 10 px from the hole's edge
  })

  it('ownShapeOf after a change: the new shape, never the one before (the list and the feature are new objects whenever one changes)', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    const before = [{ id: 'moved', kind: 'line', coordinates: [at(-100, 0), at(100, 0)] }] as unknown as UserFeature[]
    expect(ownShapeOf(before)('moved')).toEqual(featureGeometry(before[0]!))
    const after = [{ ...before[0]!, coordinates: [at(-100, 60), at(100, 60)] }] as UserFeature[]
    const shapeOf = ownShapeOf(after)
    expect(shapeOf('moved')).toEqual(featureGeometry(after[0]!))
    // On the map: beside where it is now, it opens; beside where it was, nothing.
    const drawn = lineAt('uf-line', 'moved', [[-100, 60], [100, 60]])
    expect(opens(new StandIn(ALL_LAYERS, [drawn]), { x: 0, y: 70 }, [], false, shapeOf)).toBe('moved')
    expect(opens(new StandIn(ALL_LAYERS, [drawn]), { x: 0, y: 10 }, [], false, shapeOf)).toBeUndefined()
  })
})

describe('a tilted flat map: measured where the map draws it', () => {
  it('a corner behind the camera inside the ground box, which the map would draw mirrored under the finger, is not measured there', () => {
    // Camera looking north-west: past the line x + y = 400 (south-east of it) is behind it. The map would put those
    // places mirrored across that line, back on the screen.
    const behind = (ll: LngLat) => flat(ll).x + flat(ll).y > 400
    const mirrored = (ll: LngLat) => {
      const p = flat(ll)
      return behind(ll) ? { x: 400 - p.y, y: 400 - p.x } : p
    }
    const depth = (ll: LngLat) => (behind(ll) ? 1.004 : 0.97)
    // The finger near that line: the drawn part of the square round it is all but its south-east corner, and the box
    // round that part holds the corner too. A short line in that corner, wholly behind the camera: mirrored, it lies
    // under the finger.
    const finger = { x: 190, y: 190 }
    const hidden = lineAt('uf-line', 'behind', [[200, 205], [215, 215]])
    const facingNorthWest = (m: StandIn) => Object.assign(m, { getBearing: () => -45 })
    // Measured where the map would put it, with nothing known to be behind the camera: it would open.
    expect(opens(facingNorthWest(new StandIn(ALL_LAYERS, [hidden], mirrored, () => 0.97)), finger)).toBe('behind')
    // The camera's depth: not measured there.
    expect(opens(facingNorthWest(new StandIn(ALL_LAYERS, [hidden], mirrored, depth)), finger)).toBeUndefined()
    // A line from in front of the camera to behind it: measured up to where it stops being drawn, and in reach.
    const across = lineAt('uf-line', 'across', [[170, 200], [215, 215]])
    expect(opens(facingNorthWest(new StandIn(ALL_LAYERS, [across], mirrored, depth)), { x: 175, y: 190 })).toBe('across')
  })

  /**
   * A tilted map: below the screen's foot (y > 300) is behind the camera, above
   * its top (y < -300) is past the map's far limit. A long straight side or
   * line runs through the view with neither end drawn.
   */
  const tilted = (ll: LngLat) => {
    const y = flat(ll).y
    return y > 300 || y < -300 ? 1.004 : 0.97
  }
  const ring = (points: [number, number][]): Position[] => points.map(([x, y]) => lngLatAt(x, y))

  it('inside an area beside its long side (neither end drawn), a road outside further off never opens: the area, as on main', () => {
    // A long area, its right side at x = 150 from y = -2,000 to 2,000; a short road outside it at x = 163.5.
    const shape: Geometry = { type: 'Polygon', coordinates: [ring([[-50, -2000], [150, -2000], [150, 2000], [-50, 2000], [-50, -2000]])] }
    const edge: Feature = { name: 'long area', layer: { id: 'uf-line' }, geometry: shape, properties: { id: 'long area', width: 3 } }
    const inside: Feature = { ...edge, layer: { id: 'uf-fill' } }
    const road = lineAt('uf-line', 'road', [[163.5, -50], [163.5, 50]])
    const finger = { x: 145, y: 0 } // inside, 5 px from the side; the road 18.5 px away
    const shapes = (id: string) => (id === 'long area' ? shape : undefined)
    const map = new StandIn(ALL_LAYERS, [edge, road], flat, tilted)
    expect(opens(map, finger, [inside], false, shapes)).toBe('long area')
  })

  it('a long straight line through the view (a road, a bearing line: neither end drawn) opens from beside it, measured by its part round the finger', () => {
    const through = lineAt('uf-line', 'bearing line', [[100, -2000], [100, 2000]])
    const map = new StandIn(ALL_LAYERS, [through], flat, tilted)
    expect(opens(map, { x: 110, y: 0 })).toBe('bearing line')
    // The square's four corners, then the two ends of the line's part on the ground round the finger: nothing found by
    // halving the piece to where it stops being drawn (which the cut to that ground makes needless).
    expect(map.depths).toBe(4 + 2)
    // Wholly past the far limit: nothing.
    expect(opens(new StandIn(ALL_LAYERS, [lineAt('uf-line', 'far', [[0, -900], [200, -800]])], flat, tilted), { x: 110, y: -850 })).toBeUndefined()
  })

  it('with no ground box to cut to, a piece with one end behind the camera and the other past the far limit is measured where it is drawn; both on one side, not at all', () => {
    // Measured as tap-target.ts does it for a piece (nearPx), with the camera looking north: the drawn part lies
    // level with the map's middle (y = 0), found in one try.
    const map = new StandIn(ALL_LAYERS, [])
    const project = (p: Position) => (map.projected++, tilted({ lng: p[0]!, lat: p[1]! }) > 1 ? null : flat({ lng: p[0]!, lat: p[1]! }))
    const ahead = aheadOf({ lng: lon0, lat: lat0 }, 0)
    const through = lineAt('uf-line', 'through', [[100, 2000], [100, -2000]])
    expect(nearPx(through, { x: 110, y: 0 }, project, { ahead })).toBeCloseTo(10 - 1.5, 3)
    // Behind the camera to past the far limit: its two ends, one place in the middle, then 24 halvings each way.
    expect(map.projected).toBe(2 + 1 + 24 + 24)
    // Both ends past the far limit, or both behind the camera: none of it drawn, and nothing more put on the screen.
    map.projected = 0
    expect(nearPx(lineAt('uf-line', 'far', [[100, -2000], [100, -400]]), { x: 110, y: -350 }, project, { ahead })).toBe(Infinity)
    expect(nearPx(lineAt('uf-line', 'behind', [[100, 400], [100, 2000]]), { x: 110, y: 350 }, project, { ahead })).toBe(Infinity)
    expect(map.projected).toBe(2 + 2)
  })

  /**
   * Near the top of a view tilted 70°: up the screen past y = -300 is past
   * the map's far limit, the ground squeezed ever thinner towards the horizon
   * (200 px of ground to a pixel there), as a steep camera sees it.
   */
  const steep = (m: StandIn) => {
    m.place = (ll) => {
      const p = flat(ll)
      return p.y < -300 ? { x: p.x, y: -300 - (-300 - p.y) / 200 } : p
    }
    m.ground = ({ x, y }) => flatBack(y < -300 ? { x, y: -300 - 200 * (-300 - y) } : { x, y })
    return m
  }

  it('near the top of a view tilted 70°: a tap beside a long track still opens it, measured in a few hundred depths, not hundreds of thousands (da2169f: a freeze)', () => {
    // A track of 5,000 corners running up the screen from y = 250 to far past the far limit, the finger 12 px beside it
    // near the top: the square round the finger reaches 20 px past the far limit, where the map's ground lies 4,000 px
    // of ground further on.
    const long = lineAt('uf-line', 'long track', Array.from({ length: 5000 }, (_, i) => [12 + (i % 2 ? 1 : -1), 250 - i] as [number, number]))
    const map = steep(new StandIn(ALL_LAYERS, [long], undefined, tilted))
    expect(opens(map, { x: 0, y: -290 })).toBe('long track')
    // The square: four corners, and its two sides that run out of what is drawn halved 20 times each. Then the ten or
    // so corners of the track on the drawn ground round the finger.
    expect(map.depths).toBeLessThan(120)
  })

  it('aheadOf goes by the way the camera faces: facing east, east is ahead and north level with the middle', () => {
    const middle = { lng: lon0, lat: lat0 }
    const east = aheadOf(middle, 90)
    expect(east([lon0 + 0.1, lat0])).toBeGreaterThan(0)
    expect(east([lon0 - 0.1, lat0])).toBeLessThan(0)
    expect(Math.abs(east([lon0, lat0 + 0.1]))).toBeLessThan(1e-9)
    const north = aheadOf(middle, 0)
    expect(north([lon0, lat0 + 0.1])).toBeGreaterThan(0)
    expect(Math.abs(north([lon0 + 0.1, lat0]))).toBeLessThan(1e-9)
  })

  it('the ground box stops where the drawn ground does, to well under a pixel: a line just short of the far limit, in reach, opens', () => {
    // The finger 17 px below the far limit (y = -300); the square's top corners lie past it. A line 0.5 px short of
    // the far limit, 16.5 px from the finger: inside the box only if its edges are halved finely enough.
    const map = new StandIn(ALL_LAYERS, [lineAt('uf-line', 'just short', [[-50, -299.5], [50, -299.5]])], flat, tilted)
    expect(opens(map, { x: 0, y: -283 })).toBe('just short')
  })

  it('no quarter-pixel pass-over when a bottom corner of the square isn’t drawn: every corner on the ground round the finger is put on the screen', () => {
    // The finger 15 px above the screen's foot (y = 300, behind the camera below it): the square's bottom corners lie
    // behind the camera. A track of fixes a fiftieth of a pixel apart beside the finger.
    const dense = lineAt('uf-line', 'dense', Array.from({ length: 5000 }, (_, i) => [i * 0.02 - 50, 280] as [number, number]))
    const map = new StandIn(ALL_LAYERS, [dense], flat, tilted)
    expect(opens(map, { x: 0, y: 285 })).toBe('dense')
    // About 3,000 of its fixes lie on the ground round the finger, each put on the screen.
    expect(map.projected).toBeGreaterThan(2900)
  })

  it('should the installed MapLibre lose the camera depth: only heat, nothing measured where it may land mirrored', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, heatAt('heat', 200, 112)], flat, null)
    expect(opens(map, FINGER)).toBe('heat')
    const noHeat = new StandIn(ALL_LAYERS, [TRACK], flat, null)
    expect(opens(noHeat, FINGER)).toBeUndefined()
    expect(noHeat.asked.map((a) => a.layers)).toEqual([[...HEAT_TAP_LAYERS]])
  })
})

describe('a hard bound on the work round one tap (REACH_WORK): past it, as main', () => {
  /**
   * A track knotted tight round the finger, as the map gives it (no shape of the person's own to go by): `n`
   * corners, in rows of 120 a third of a pixel apart (so none is passed over as within a quarter pixel of the last),
   * all within 20 px of the finger, each put on the screen once.
   */
  const knot = (n: number) => {
    const rows = Math.ceil(n / 120)
    return lineAt('uf-line', 'knot', Array.from({ length: n }, (_, i) => [-20 + (i % 120) / 3, -20 + (Math.floor(i / 120) * 40) / rows] as [number, number]))
  }
  /** A pin's work, and a knot's of `n` corners: the hit, its corners worked out from tiles, looked at, put on the screen. */
  const PIN = HIT_WORK + DECODE_WORK + PLACE_WORK
  const KNOT = (n: number) => HIT_WORK + PART_WORK + n * (DECODE_WORK + 1 + PLACE_WORK)
  const most = Math.floor((REACH_WORK - PIN - HIT_WORK - PART_WORK) / (DECODE_WORK + 1 + PLACE_WORK))
  const mostAlone = Math.floor((REACH_WORK - HIT_WORK - PART_WORK) / (DECODE_WORK + 1 + PLACE_WORK))
  const pin = pinAt('uf-pts', 'pin', 0, 12, 9) // 3 px past its drawn edge, nearer than any line beside it
  const finger = { x: 0, y: 0 }

  it('what each thing costs, counted to the unit in a small scene: a pin, one of the person’s lines (its shape), a crew track cut to the box', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    // The person's line: 4 corners on the ground round the finger, 10 px apart. A crew-mate's: one corner on it, then off.
    const line = { id: 'own', kind: 'line', coordinates: [at(-10, 5), at(0, 5), at(10, 5), at(20, 5)] } as unknown as UserFeature
    const own = lineAt('uf-line', 'own', [[-10, 5], [0, 5], [10, 5], [20, 5]])
    const crew = lineAt('crew-casing', 'crew', [[5, -10], [5, -50], [60, -50]])
    const work = { left: REACH_WORK }
    nearTap(asMap(new StandIn(ALL_LAYERS, [pin, own, crew])), finger, { shapeOf: ownShapeOf([line]), work })
    // The pin: its hit 25, its one corner worked out 45, put on the screen 75 (145). The line: its hit 25, one feature
    // looked up by id 16, its one part made into its shape 27 and its 4 corners 2, the part set up 10, its corners
    // looked at 4, put on the screen 300 (384). The crew track: its hit 25, its 3 corners worked out 135, its one part
    // set up 10, its corners looked at 3, its first piece cut to the box 30, both ends of what is left put on the
    // screen 150, its second piece wholly off the box nothing more (353).
    expect(REACH_WORK - work.left).toBe(145 + 384 + 353)
  })

  it('an area counted to the unit: its outline and its hole, each made into its shape, each ring looked through, the side near the finger cut and measured', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    const feature = {
      id: 'area',
      kind: 'area',
      coordinates: [at(15, -50), at(200, -50), at(200, 50), at(15, 50)],
      holes: [[at(100, 0), at(101, 0), at(100, 1)]],
    } as unknown as UserFeature
    const hit = lineAt('uf-line', 'area', [[15, -50], [15, 50]])
    const work = { left: REACH_WORK }
    nearTap(asMap(new StandIn(ALL_LAYERS, [hit])), finger, { shapeOf: ownShapeOf([feature]), work })
    // Its hit 25; the look-up among 1 feature 16; 2 parts made 54 and their 9 corners (closed) 4.5; each ring set up
    // 10 and its 5 and 4 corners looked at (29); of them one run, its west side, set up 10, its 2 corners looked at 2,
    // the side cut to the box 30, both ends of what is left put on the screen 150 (192).
    expect(REACH_WORK - work.left).toBe(25 + 16 + 54 + 4.5 + 29 + 192)
  })

  it('the look-up by id is counted once a tap, however many of the person’s lines are measured', () => {
    const at = (x: number, y: number) => lngLatAt(x, y)
    const features = [
      { id: 'one', kind: 'line', coordinates: [at(-10, 5), at(0, 5)] },
      { id: 'two', kind: 'line', coordinates: [at(-10, -5), at(0, -5)] },
    ] as unknown as UserFeature[]
    const hits = [lineAt('uf-line', 'one', [[-10, 5], [0, 5]]), lineAt('uf-line', 'two', [[-10, -5], [0, -5]])]
    const work = { left: REACH_WORK }
    nearTap(asMap(new StandIn(ALL_LAYERS, hits)), finger, { shapeOf: ownShapeOf(features), work })
    // Each line: its hit 25, its part made 27 and 2 corners 1, set up 10, looked at 2, put on the screen 150 (215).
    // The look-up among the 2 features, 32, once.
    expect(REACH_WORK - work.left).toBe(2 * 215 + 32)
  })

  it('just under it, the reach: the pin beside the finger, or with no pin the knot', () => {
    const work = { left: REACH_WORK }
    const near = nearTap(asMap(new StandIn(ALL_LAYERS, [knot(most), pin])), finger, { work })
    expect((pickTap<TapHit>([], () => near) as Feature | undefined)?.name).toBe('pin')
    expect(REACH_WORK - work.left).toBe(PIN + KNOT(most))
    expect(opens(new StandIn(ALL_LAYERS, [knot(mostAlone)]), finger)).toBe('knot')
  })

  it('just over it, the tap opens what main opens: what is under the finger, or a heat mark beside it; nothing found so far, not the pin', () => {
    // One corner more than fits, with the pin and without it.
    expect(opens(new StandIn(ALL_LAYERS, [knot(most + 1), pin]), finger)).toBeUndefined()
    const over = knot(mostAlone + 1)
    expect(opens(new StandIn(ALL_LAYERS, [over, pin]), finger)).toBeUndefined()
    expect(opens(new StandIn(ALL_LAYERS, [over]), finger)).toBeUndefined()
    expect(opens(new StandIn(ALL_LAYERS, [over, pin, heatAt('heat', 9, 0)]), finger)).toBe('heat')
    const inside: Feature = { ...lineAt('uf-fill', 'area', [[-50, -50], [50, 50]]) }
    expect(opens(new StandIn(ALL_LAYERS, [over, pin]), finger, [inside])).toBe('area')
    // Right on the knot, its own hit opens it, as always.
    expect(opens(new StandIn(ALL_LAYERS, [over, pin]), finger, [over])).toBe('knot')
  })

  it('crew-mates’ tracks are worked out from the map’s tiles one piece at a time, each counted as it comes: the bound stops it before the rest are', () => {
    // 50 tracks of 20,000 corners, each starting 15 px right of the finger, the rest of each 45 px off or further.
    let read = 0
    const tracks = Array.from({ length: 50 }, (_, k) => {
      const track = lineAt('crew-casing', `crew ${k}`, Array.from({ length: 20000 }, (_, i) => (i ? [45 + (i % 100), -40 + (i % 80)] : [15, 0]) as [number, number]))
      const geometry = track.geometry
      Object.defineProperty(track, 'geometry', { get: () => (read++, geometry) })
      return track
    })
    const map = new StandIn(ALL_LAYERS, tracks)
    read = 0 // the stand-in reads each once to find it, as the map works that out in tile coordinates
    expect(opens(map, finger)).toBeUndefined()
    // Each piece: its hit, 20,000 corners worked out (900,000), looked at, its first piece cut and put on the screen.
    // The third piece worked out passes the bound, and the rest are never worked out.
    expect(read - 50).toBe(3)
    // One alone is measured, and opens.
    expect(opens(new StandIn(ALL_LAYERS, [tracks[0]!]), finger)).toBe('crew 0')
  })

  it('a piece cut to the box is counted even when it misses it: a zigzag running past the box’s corner', () => {
    // Its first corner 15 px right of the finger, then back and forth past the box's south-east corner (30, 30): each
    // piece's own box overlaps the ground box, but the piece passes outside it.
    const zigzag = (n: number) => {
      const corners = Array.from({ length: n }, (_, i) => (i === 0 ? [15, 0] : i % 2 ? [41 + i * 1e-6, 21] : [21, 41 + i * 1e-6]) as [number, number])
      const feature = { id: 'zig', kind: 'line', coordinates: corners.map(([x, y]) => lngLatAt(x, y)) } as unknown as UserFeature
      return { hit: lineAt('uf-line', 'zig', corners), shapeOf: ownShapeOf([feature]) }
    }
    // 50,000 corners: each made into its shape 0.5, looked at 1, cut 30: under the bound, and it opens.
    const fifty = zigzag(50_000)
    expect(opens(new StandIn(ALL_LAYERS, [fifty.hit]), finger, [], false, fifty.shapeOf)).toBe('zig')
    // 100,000: past it.
    const hundred = zigzag(100_000)
    expect(opens(new StandIn(ALL_LAYERS, [hundred.hit]), finger, [], false, hundred.shapeOf)).toBeUndefined()
  })

  it('each part of a line counts, made into its shape and measured, though far from the finger: a line in 300,000 parts gives the reach up, one in 30,000 is measured', () => {
    // One stretch beside the finger (15 px right), then parts of two corners each, all 3,000 px off.
    const inParts = (n: number) => {
      const corners: Position[] = [lngLatAt(15, -10), lngLatAt(15, 10)]
      for (let i = 0; i < n; i++) corners.push(lngLatAt(3000 + i * 1e-3, 0), lngLatAt(3000 + i * 1e-3, 1))
      const feature = { id: 'parts', kind: 'line', coordinates: corners, segmentStarts: Array.from({ length: n }, (_, i) => 2 * (i + 1)) } as unknown as UserFeature
      const hit: Feature = { name: 'parts', layer: { id: 'uf-line' }, geometry: { type: 'LineString', coordinates: corners.slice(0, 2) }, properties: { id: 'parts', width: 3 } }
      return { hit, shapeOf: ownShapeOf([feature]) }
    }
    // Each part: made 27, its 2 corners 1, set up 10, looked at 2 (40): 30,000 parts 1.2 million, 300,000 12 million.
    const some = inParts(30_000)
    expect(opens(new StandIn(ALL_LAYERS, [some.hit]), finger, [], false, some.shapeOf)).toBe('parts')
    const many = inParts(300_000)
    expect(opens(new StandIn(ALL_LAYERS, [many.hit]), finger, [], false, many.shapeOf)).toBeUndefined()
  })

  it('a line in 1,200,000 parts gives the reach up before its shape is made: its parts are counted from the feature first', () => {
    const corners: Position[] = []
    for (let i = 0; i <= 1_200_000; i++) corners.push(lngLatAt(15 + (i % 2), i * 1e-4))
    const feature = { id: 'parts', kind: 'line', coordinates: corners, segmentStarts: Array.from({ length: 1_199_999 }, (_, i) => i + 1) } as unknown as UserFeature
    const own = ownShapeOf([feature])
    let made = 0
    let cornersCounted = 0
    const counting = Object.assign((id: string) => (made++, own(id)), {
      size: own.size,
      parts: own.parts,
      corners: (id: string) => (cornersCounted++, own.corners!(id)),
    })
    const hit = lineAt('uf-line', 'parts', [[15, -10], [15, 10]])
    expect(opens(new StandIn(ALL_LAYERS, [hit]), finger, [], false, counting)).toBeUndefined()
    // Its parts alone pass the bound: its corners are never counted (an area's, a step a hole), nor its shape made.
    expect(cornersCounted).toBe(0)
    expect(made).toBe(0)
  })

  it('each hole of an area counts, made into its shape and measured: an area with 300,000 small holes far from the finger gives the reach up', () => {
    const ring = (x: number, y: number, r: number, n: number) => Array.from({ length: n }, (_, i) => lngLatAt(x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)))
    const holes = (n: number) => Array.from({ length: n }, (_, i) => ring(2000 + (i % 1000) * 2, -500 + Math.floor(i / 1000) * 2, 0.5, 3))
    const outline = [lngLatAt(15, -3000), lngLatAt(6000, -3000), lngLatAt(6000, 3000), lngLatAt(15, 3000)]
    const area = (n: number) => {
      const feature = { id: 'holed', kind: 'area', coordinates: outline, holes: holes(n) } as unknown as UserFeature
      const hit: Feature = { name: 'holed', layer: { id: 'uf-line' }, geometry: { type: 'LineString', coordinates: [lngLatAt(15, -50), lngLatAt(15, 50)] }, properties: { id: 'holed', width: 3 } }
      return { hit, shapeOf: ownShapeOf([feature]) }
    }
    // Each hole: made 27, its 4 corners (closed) 2, its sides set up 10 and looked at 4 (43).
    const some = area(30_000)
    expect(opens(new StandIn(ALL_LAYERS, [some.hit]), finger, [], false, some.shapeOf)).toBe('holed')
    const many = area(300_000)
    expect(opens(new StandIn(ALL_LAYERS, [many.hit]), finger, [], false, many.shapeOf)).toBeUndefined()
  })

  it('an outline counts its every corner made into its shape and every side looked at: a 50,000-corner area beside the finger is measured; 1.6 million corners give the reach up', () => {
    const ring = (n: number, r: number): Geometry => ({
      type: 'Polygon',
      coordinates: [Array.from({ length: n + 1 }, (_, i) => lngLatAt(r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)))],
    })
    const found = (shape: Geometry): Feature => ({ name: 'big', layer: { id: 'uf-line' }, geometry: shape, properties: { id: 'big', width: 3 } })
    const fifty = ring(50_000, 3000)
    expect(opens(new StandIn(ALL_LAYERS, [found(fifty)]), { x: 3010, y: 0 }, [], false, () => fifty)).toBe('big')
    // 1.6 million corners made into its shape (800,000), 1.6 million sides looked at: past the bound only with both.
    const huge = ring(1_600_000, 3000)
    expect(opens(new StandIn(ALL_LAYERS, [found(huge)]), { x: 3010, y: 0 }, [], false, () => huge)).toBeUndefined()
  })
})

describe('the installed MapLibre: what nearTap reads beyond its documented API (as test/maplibre-internals.test.ts does for the rest)', () => {
  const DIST = join(import.meta.dirname, '..', 'node_modules', 'maplibre-gl', 'dist')
  const js = readFileSync(join(DIST, 'maplibre-gl-dev.js'), 'utf8')
  const types = readFileSync(join(DIST, 'maplibre-gl.d.ts'), 'utf8')

  it('map.transform.lngLatToCameraDepth(lngLat, elevation) is z over w in clip space: within -1 to 1 in view, over 1 behind the camera', () => {
    expect(types).toMatch(/\n\ttransform: ITransform;/)
    expect(types).toMatch(/lngLatToCameraDepth\(lngLat: LngLat, elevation: number\): number;/)
    expect(js).toMatch(
      /lngLatToCameraDepth\(lngLat, elevation\) \{\s*const coord = [\w.]*MercatorCoordinate\.fromLngLat\(lngLat\);\s*const p = \[coord\.x \* this\.worldSize, coord\.y \* this\.worldSize, elevation, 1\];\s*[\w.]*transformMat4\(p, p, this\._viewProjMatrix\);\s*return \(p\[2\] \/ p\[3\]\);/,
    )
  })

  it('map.project divides by w with no check, so a place behind the camera lands mirrored (why the depth is checked first)', () => {
    expect(js).toMatch(/coordinatePoint\(coord, elevation = 0, pixelMatrix = this\._pixelMatrix\) \{[\s\S]{0,200}return new [\w.]*Point\(p\[0\] \/ p\[3\], p\[1\] \/ p\[3\]\);/)
  })
})
