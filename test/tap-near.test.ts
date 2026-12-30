/**
 * MapView's search round the finger (src/map/tap-near.ts, nearTap), run on a
 * stand-in map: which layers it asks the map for and how far round the
 * finger, that hidden layers are not asked, that a pin counts from its drawn
 * edge (the stand-in gives pins their drawn size, as the map's hit boxes
 * do), that only the ground near the finger is put on the screen (a long
 * track in 3D costs no more than a short one, and never more than a set
 * number of places), that a place behind the camera is not measured where
 * the map would draw it (mirrored), that with 3D terrain lines are measured
 * where they are draped, at their height, and, with pickTap (tap-target.ts),
 * what a tap then opens.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { Geometry, Position } from 'geojson'
import { GROUND_AROUND_PX, MOST_PLACES_PER_TAP, nearTap } from '../src/map/tap-near'
import { LINE_REACH_PX, PIN_REACH_PX, pickTap, type TapHit } from '../src/map/tap-target'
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
  /** The map's own screen-to-ground answer; none (above the horizon, or a stand-in without one) gives NaN. */
  ground: ((p: Px) => LngLat) | null = flatBack
  /** How many times the map was asked where a place is, and how high. */
  calls = { project: 0, elevation: 0 }
  constructor(
    public layers: string[],
    public features: Feature[],
    public place: (ll: LngLat) => Px = flat,
    /** Clip-space depth, as MapLibre gives it: within -1 to 1 in front of the camera, over 1 behind it. */
    public depth: (ll: LngLat, elevation: number) => number = () => 0.97,
    public height: (ll: LngLat) => number = () => 0,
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
  queryTerrainElevation(ll: LngLat) {
    this.calls.elevation++
    return this.terrain ? this.height(ll) : null
  }
  transform = { lngLatToCameraDepth: (ll: LngLat, elevation: number) => this.depth(ll, elevation) }
  project(ll: LngLat) {
    this.calls.project++
    return this.place(ll)
  }
  unproject([x, y]: [number, number]) {
    return this.ground ? this.ground({ x, y }) : { lng: NaN, lat: NaN }
  }
  queryRenderedFeatures(box: Box, { layers }: { layers: string[] }) {
    this.asked.push({ layers, box })
    for (const id of layers) if (!this.getLayer(id)) throw new Error(`no such layer ${id}`)
    const [[x0, y0], [x1, y1]] = box
    return this.features.filter((f) => {
      if (!layers.includes(f.layer.id)) return false
      if (f.geometry.type !== 'Point') return true // lines: the box is wider than any is measured to
      // A pin: found when its drawn mark (its hit box) touches the box, as on the map.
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

/** What a tap at `finger` opens with nothing a finger aims at right under it, as MapView takes a tap. */
const opens = (map: StandIn, finger: Px, exact: Feature[] = [], heatOnly = false) =>
  (pickTap<TapHit>(exact, () => nearTap(asMap(map), finger, { heatOnly })) as Feature | undefined)?.name

/** A track across the screen at y = 100. */
const TRACK = lineAt('uf-line', 'track', [[-400, 100], [400, 100]])
/** 5 px below the track (3.5 past its drawn edge). */
const FINGER = { x: 200, y: 105 }

describe('what nearTap asks the map for', () => {
  it('heat in a square 14 px each way, pins in 8 (grown round their drawn marks), the person’s lines and crew tracks in 22; never names', () => {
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

describe('a pin beside a track: from its drawn edge, 8 px', () => {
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

describe('only what is near is put on the screen', () => {
  /** A long day's track: 5,000 fixes, 8 m apart, 40 km: at zoom 14 (3 m a pixel), 2.6 px apart over 13,000 px, wandering. */
  const LONG_DAY = lineAt(
    'uf-line',
    'long day',
    Array.from({ length: 5000 }, (_, i) => [i * 2.6 - 6500, 100 + 30 * Math.sin(i / 50) + ((i * 7919) % 5) - 2] as [number, number]),
  )
  /** About 13 px off the track. */
  const along = (x: number) => {
    const i = Math.round((x + 6500) / 2.6)
    return { x, y: 100 + 30 * Math.sin(i / 50) + 15 }
  }

  it('in 3D, a tap 13 px off a 5,000-fix track asks the map about a few dozen places, not thousands, and opens it', () => {
    const map = new StandIn(ALL_LAYERS, [LONG_DAY])
    map.terrain = { source: 'terrain' }
    expect(opens(map, along(0))).toBe('long day')
    expect(map.calls.project).toBeLessThan(60)
    expect(map.calls.elevation).toBeLessThan(60)
    // The same flat.
    const flatMap = new StandIn(ALL_LAYERS, [LONG_DAY])
    expect(opens(flatMap, along(1000))).toBe('long day')
    expect(flatMap.calls.project).toBeLessThan(60)
  })

  it('a tangled track (more corners near the finger than the limit allows) and a short line beside it: the nearer, the tangle', () => {
    // A jittery track 1.5 px past the finger's drawn edge… : 3,000 corners within 40 px, back and forth.
    const tangle = lineAt(
      'uf-line',
      'tangle',
      Array.from({ length: 3000 }, (_, i) => [((i * 37) % 80) - 40, 100 + ((i * 13) % 9) * 4] as [number, number]),
    )
    const short = lineAt('uf-line', 'short', [[-30, 89], [30, 89]])
    const finger = { x: 0, y: 97 }
    const map = new StandIn(ALL_LAYERS, [short, tangle])
    map.terrain = { source: 'terrain' }
    expect(opens(map, finger)).toBe('tangle')
    // The limit may run out here, but only after the nearest pieces are measured.
    expect(map.calls.project).toBeLessThanOrEqual(MOST_PLACES_PER_TAP)
  })

  it('looks at the ground GROUND_AROUND_PX round the finger, an eighth wider again', () => {
    expect(GROUND_AROUND_PX).toBeGreaterThanOrEqual(LINE_REACH_PX + 4 + 11) // reach, half a wide line, the map’s 3D error seen
    // A line within reach of the finger but whose ground the map puts 12 px off where it is drawn (3D) still opens.
    const map = new StandIn(ALL_LAYERS, [TRACK])
    map.ground = ({ x, y }) => flatBack({ x, y: y - 12 })
    expect(opens(map, { x: 0, y: 120 })).toBe('track')
  })

  it('never more than MOST_PLACES_PER_TAP places a tap, even with no ground to go by (above the horizon)', () => {
    const map = new StandIn(ALL_LAYERS, [LONG_DAY])
    map.terrain = { source: 'terrain' }
    map.ground = null
    nearTap(asMap(map), along(0))
    expect(MOST_PLACES_PER_TAP).toBeLessThanOrEqual(150)
    expect(map.calls.project).toBeLessThanOrEqual(MOST_PLACES_PER_TAP)
    expect(map.calls.elevation).toBeLessThanOrEqual(MOST_PLACES_PER_TAP)
  })
})

describe('measured where the map draws it', () => {
  it('a corner behind the camera, which the map would draw mirrored under the finger, is not measured there', () => {
    // Camera looking north: south of the screen's foot (y > 300) is behind it. The map would put those places mirrored, up the screen.
    const behind = (ll: LngLat) => flat(ll).y > 300
    const mirrored = (ll: LngLat) => {
      const p = flat(ll)
      return behind(ll) ? { x: p.x, y: 600 - p.y } : p
    }
    // From far to the side, in view, to well behind the camera: mirrored, its far end lands on the finger.
    const long = lineAt('uf-line', 'long', [[-300, 0], [200, 705]])
    const finger = { x: 200, y: -105 }
    // With no ground to go by and nothing known to be behind the camera, it would open: measured mirrored.
    const wrong = new StandIn(ALL_LAYERS, [long], mirrored)
    wrong.ground = null
    expect(opens(wrong, finger)).toBe('long')
    const guarded = new StandIn(ALL_LAYERS, [long], mirrored, (ll) => (behind(ll) ? 1.004 : 0.97))
    guarded.ground = null
    expect(opens(guarded, finger)).toBeUndefined()
    // Beside the part in front of the camera, it still opens.
    expect(opens(guarded, { x: -300 + 10, y: 0 })).toBe('long')
  })

  it('in 3D, whether a place is behind the camera is worked out at its height on the terrain', () => {
    // A ridge in front of a low camera: at its height, 600 m, it is in front; at sea level, it would count as behind.
    const ridge = new StandIn(ALL_LAYERS, [TRACK], flat, (_ll, elevation) => (elevation >= 500 ? 0.97 : 1.004), () => 600)
    ridge.terrain = { source: 'terrain' }
    expect(opens(ridge, FINGER)).toBe('track')
    expect(ridge.calls.elevation).toBeGreaterThan(0)
  })

  it('with 3D terrain on, a line across a valley opens beside where it is draped, not beside the straight chord', () => {
    // The two rims at y = 0; the valley floor, where the map drapes the line's middle, 100 px lower.
    const bump = (x: number) => 400 * (x / 400) * (1 - x / 400)
    const valley = (ll: LngLat) => {
      const p = flat(ll)
      return { x: p.x, y: p.y + (p.x >= 0 && p.x <= 400 ? bump(p.x) : 0) }
    }
    const valleyGround = ({ x, y }: Px) => flatBack({ x, y: y - (x >= 0 && x <= 400 ? bump(x) : 0) })
    const crossing = lineAt('uf-line', 'crossing', [[0, 0], [400, 0]])
    const onTheFloor = { x: 200, y: 100 }
    const draped = new StandIn(ALL_LAYERS, [crossing], valley)
    draped.ground = valleyGround
    draped.terrain = { source: 'terrain' }
    expect(opens(draped, onTheFloor)).toBe('crossing')
    // The whole piece at once (no ground to cut it to): in DRAPE_STEP_PX pieces, the floor is on it…
    const whole = new StandIn(ALL_LAYERS, [crossing], valley)
    whole.ground = null
    whole.terrain = { source: 'terrain' }
    expect(opens(whole, onTheFloor)).toBe('crossing')
    // …measured as one straight chord (as without terrain), the floor is 100 px off it.
    const chord = new StandIn(ALL_LAYERS, [crossing], valley)
    chord.ground = null
    expect(opens(chord, onTheFloor)).toBeUndefined()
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

  it('with terrain, each elevation (and so each map.project) works out the view’s whole tile list again: why few places are asked about', () => {
    expect(js).toMatch(/getElevationForLngLat\(lnglat, transform\) \{\s*const terrainCoveringTiles = coveringTiles\(transform/)
  })
})
