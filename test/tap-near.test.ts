/**
 * MapView's search round the finger (src/map/tap-near.ts, nearTap), run on a
 * stand-in map: which layers it asks the map for and how far round the
 * finger, that hidden layers are not asked, that a place behind the camera
 * is not measured where the map would draw it (mirrored), that with 3D
 * terrain lines are measured where they are draped, and, with pickTap
 * (tap-target.ts), what a tap then opens. So a pin beside the finger can't
 * quietly stop being looked for.
 */
import { describe, expect, it } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { Geometry, Position } from 'geojson'
import { nearTap } from '../src/map/tap-near'
import { LINE_REACH_PX, PIN_REACH_PX, pickTap, type TapHit } from '../src/map/tap-target'
import { HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX } from '../src/map/heat-layers'
import { CREW_LAYERS, CREW_MARK_LAYERS } from '../src/map/crew-layer'
import { REFERENCE_LAYERS } from '../src/map/reference-layers'

type Feature = { layer: { id: string }; geometry: Geometry; properties: Record<string, unknown>; name: string }
type Box = [[number, number], [number, number]]
type LngLat = { lng: number; lat: number }

/** The map's layers that matter, bottom to top, as MapView, the Crew layer, the built-in layers and heat add them. */
const ALL_LAYERS = [
  'background', 'satellite', 'grid-lines', 'live-perim-fill', 'live-perim-line', 'live-pts', 'live-pts-label',
  ...HEAT_TAP_LAYERS, 'heat-sq-label',
  ...CREW_LAYERS, 'uf-fill', 'uf-line', ...CREW_MARK_LAYERS, ...REFERENCE_LAYERS, 'uf-pts', 'uf-sym', 'crew-own-safe', 'uf-label',
]

const lon0 = -120.5
const lat0 = 50.5
/** 1e-5° is a pixel: x east, y down the screen. */
const flat = ({ lng, lat }: LngLat) => ({ x: (lng - lon0) * 1e5, y: (lat0 - lat) * 1e5 })
const lngLatAt = (x: number, y: number): Position => [lon0 + x / 1e5, lat0 - y / 1e5]

class StandIn {
  asked: { layers: string[]; box: Box }[] = []
  hidden = new Set<string>()
  terrain: object | null = null
  constructor(
    public layers: string[],
    public features: Feature[],
    public place: (ll: LngLat) => { x: number; y: number } = flat,
    public behindCamera: (ll: LngLat) => boolean = () => false,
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
  queryTerrainElevation() {
    return this.terrain ? 0 : null
  }
  transform = {
    // Clip-space depth, as MapLibre gives it: within -1 to 1 in front of the camera, over 1 behind it.
    lngLatToCameraDepth: (ll: LngLat) => (this.behindCamera(ll) ? 1.004 : 0.97),
  }
  project(ll: LngLat) {
    return this.place(ll)
  }
  queryRenderedFeatures(box: Box, { layers }: { layers: string[] }) {
    this.asked.push({ layers, box })
    for (const id of layers) if (!this.getLayer(id)) throw new Error(`no such layer ${id}`)
    const [[x0, y0], [x1, y1]] = box
    return this.features.filter((f) => {
      if (!layers.includes(f.layer.id)) return false
      if (f.geometry.type !== 'Point') return true // lines: the box is wider than any is measured to
      const [lng, lat] = f.geometry.coordinates
      const p = this.place({ lng: lng!, lat: lat! })
      return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1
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
const pointAt = (layerId: string, name: string, x: number, y: number): Feature => ({
  name,
  layer: { id: layerId },
  geometry: { type: 'Point', coordinates: lngLatAt(x, y) },
  properties: { id: name },
})

/** What a tap at `finger` opens with nothing a finger aims at right under it, as MapView takes a tap. */
const opens = (map: StandIn, finger: { x: number; y: number }, exact: Feature[] = []) =>
  (pickTap<TapHit>(exact, () => nearTap(asMap(map), finger)) as Feature | undefined)?.name

/** A track across the screen at y = 100. */
const TRACK = lineAt('uf-line', 'track', [[0, 100], [400, 100]])
/** 5 px below the track (3.5 past its drawn edge). */
const FINGER = { x: 200, y: 105 }

describe('what nearTap asks the map for', () => {
  it('heat in a square 14 px each way, pins (and the safe tree) in 20, the person’s lines and crew tracks in 22; never names', () => {
    const map = new StandIn(ALL_LAYERS, [])
    nearTap(asMap(map), FINGER)
    const box = (s: number): Box => [[FINGER.x - s, FINGER.y - s], [FINGER.x + s, FINGER.y + s]]
    expect(map.asked).toEqual([
      { layers: [...HEAT_TAP_LAYERS], box: box(HEAT_TAP_SLOP_PX) },
      {
        layers: ['live-pts', 'crew-mark-ring', 'crew-mark-pt', 'crew-mark-sym', 'ref-pts', 'ref-sym', 'uf-pts', 'uf-sym', 'crew-own-safe'],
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
})

describe('what a tap beside a track then opens', () => {
  it('the track 5 px away, when nothing else is near', () => {
    expect(opens(new StandIn(ALL_LAYERS, [TRACK]), FINGER)).toBe('track')
  })

  it('a pin 12 px away before the track 5 px away: the person’s danger tree, a crew-mate’s, a built-in pin, a fire', () => {
    for (const layerId of ['uf-sym', 'uf-pts', 'crew-mark-sym', 'crew-mark-ring', 'ref-sym', 'live-pts']) {
      const map = new StandIn(ALL_LAYERS, [TRACK, pointAt(layerId, 'pin', FINGER.x + 12, FINGER.y)])
      expect(opens(map, FINGER), layerId).toBe('pin')
    }
  })

  it('a pin beyond the 20 px square is not looked at: the track', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, pointAt('uf-sym', 'pin', FINGER.x + 25, FINGER.y)])
    expect(opens(map, FINGER)).toBe('track')
  })

  it('a pin on a hidden layer is not looked at: the track', () => {
    const map = new StandIn(ALL_LAYERS, [TRACK, pointAt('ref-sym', 'pin', FINGER.x + 12, FINGER.y)])
    map.hidden.add('ref-sym')
    expect(opens(map, FINGER)).toBe('track')
  })

  it('a crew-mate’s track nearer than the person’s own: the crew track', () => {
    const crew = lineAt('crew-casing', 'crew', [[0, 112], [400, 112]])
    expect(opens(new StandIn(ALL_LAYERS, [TRACK, crew]), { x: 200, y: 110 })).toBe('crew')
    expect(opens(new StandIn(ALL_LAYERS, [TRACK, crew]), { x: 200, y: 102 })).toBe('track')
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
    const wrong = new StandIn(ALL_LAYERS, [long], mirrored) // without the guard: nothing is behind the camera
    expect(opens(wrong, finger)).toBe('long')
    const guarded = new StandIn(ALL_LAYERS, [long], mirrored, behind)
    expect(opens(guarded, finger)).toBeUndefined()
    // Beside the part in front of the camera, it still opens.
    expect(opens(guarded, { x: -300 + 10, y: 0 })).toBe('long')
  })

  it('with 3D terrain on, a line across a valley opens beside where it is draped, not beside the straight chord', () => {
    // The two rims at y = 0; the valley floor, where the map drapes the line's middle, 100 px lower.
    const valley = (ll: LngLat) => {
      const p = flat(ll)
      const across = p.x / 400
      return { x: p.x, y: p.y + 400 * across * (1 - across) }
    }
    const crossing = lineAt('uf-line', 'crossing', [[0, 0], [400, 0]])
    const onTheFloor = { x: 200, y: 100 }
    const draped = new StandIn(ALL_LAYERS, [crossing], valley)
    draped.terrain = { source: 'terrain' }
    expect(opens(draped, onTheFloor)).toBe('crossing')
    // Measured as a straight chord (as without terrain), the floor is 100 px off it.
    const chord = new StandIn(ALL_LAYERS, [crossing], valley)
    expect(opens(chord, onTheFloor)).toBeUndefined()
  })
})
